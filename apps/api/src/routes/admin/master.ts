import { z } from 'zod';
import { attempt, db, rpc, sql, withActor } from '../../lib/db.js';
import { isUuid } from '../../lib/uuid.js';
import { requireStaff, requirePermission } from '../../middleware/auth.js';
import { createRouter } from '../../lib/router.js';
import { readShop, writeShop } from '../../lib/shopScope.js';
import { productForRequest, toAdminProduct } from './products.js';

export const adminMasterRouter = createRouter();
const router = adminMasterRouter;

/* ---------------------------------------------------------------------- */
/* The master list (0099)                                                   */
/* ---------------------------------------------------------------------- */
// A master product links the copies of one product that different shops stock. Any member of
// staff with inventory.manage may put a product on it, pull one into their shop, and set their
// own shop's price; what they see of OTHER shops is only the product itself — name, photo,
// barcode — never another shop's price, cost or stock.

const listQuery = z.object({
  search: z.string().trim().max(100).optional(),
  barcode: z.string().trim().max(64).optional(),
});

/**
 * The picker for "Add Product from Master List". `inMyShop` / `myProductId` say whether the
 * caller's shop already holds a copy (it can hold only one). `?search=` matches the name, the
 * subtitle, or a barcode of any copy or variation (client changes, Oct 2026 #1). `?barcode=` finds the masters a
 * scanned box already belongs to, so a duplicate is linked rather than created.
 */
router.get('/master', requireStaff, requirePermission('inventory.manage'), async (req, res) => {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const { search, barcode } = parsed.data;
  const shopId = readShop(req) ?? req.user!.shopId ?? null;
  const like = search ? `%${search.replace(/[%_]/g, '')}%` : null;

  const { data, error } = await attempt(async () => {
    const result = await sql<{
      id: string;
      slug: string;
      name: string;
      sub: string | null;
      barcode: string | null;
      image: string | null;
      my_product_id: string | null;
      shop_count: number;
    }>`
      select m.id, m.slug, rep.name, rep.sub, rep.barcode,
             (select url from product_images where product_id = rep.id order by position limit 1) as image,
             mine.id as my_product_id,
             (select count(*)::int from products c where c.master_product_id = m.id) as shop_count
        from master_products m
        join lateral (
          select p.* from products p join shops s on s.id = p.shop_id
           where p.master_product_id = m.id
           order by p.is_active desc, s.sort_order, p.created_at
           limit 1
        ) rep on true
        left join products mine
               on mine.master_product_id = m.id and mine.shop_id = ${shopId}::uuid
       where (${like}::text is null or rep.name ilike ${like} or coalesce(rep.sub, '') ilike ${like}
              -- Typed or scanned into the same box: any shop's copy, or any of its variations.
              or exists (select 1 from products b
                          where b.master_product_id = m.id and b.barcode ilike ${like})
              or exists (select 1 from product_variants v
                           join products b on b.id = v.product_id
                          where b.master_product_id = m.id and v.removed_at is null
                            and v.barcode ilike ${like})
              or exists (select 1 from product_barcodes x
                           join products b on b.id = x.product_id
                          where b.master_product_id = m.id and x.barcode ilike ${like}))
         and (${barcode ?? null}::text is null
              or exists (select 1 from products b
                          where b.master_product_id = m.id and b.barcode = ${barcode ?? null}))
       order by rep.name
       limit 100
    `.execute(db);
    return result.rows;
  });
  if (error) return res.status(500).json({ error: 'Could not load the master list.' });

  return res.json(
    data.map((r) => ({
      id: r.id,
      slug: r.slug,
      name: r.name,
      sub: r.sub ?? '',
      barcode: r.barcode,
      image: r.image,
      shopCount: r.shop_count,
      inMyShop: r.my_product_id !== null,
      myProductId: r.my_product_id,
    })),
  );
});

/**
 * Copy the master product into the shop, then start its cost (and each variation's cost) at what
 * the FIRST shop to stock it paid, so the edit pop-up opens with a real figure instead of 0.
 * It is only a starting point the staff member can change; the database function leaves cost at
 * zero on purpose, so this sets it afterwards inside the same transaction. Stock stays 0.
 */
async function copyMasterWithCost(
  trx: Parameters<Parameters<typeof withActor>[1]>[0],
  masterId: string,
  shopId: string,
  staffId: string,
): Promise<string> {
  const productId = await rpc<string>(
    'copy_master_to_shop',
    { p_master_id: masterId, p_shop_id: shopId, p_staff_id: staffId },
    { executor: trx },
  );
  await sql`
    update products n set cost_price = src.cost_price
      from (select cost_price from products
             where master_product_id = ${masterId}::uuid and id <> ${productId}::uuid
             order by created_at limit 1) src
     where n.id = ${productId}::uuid
  `.execute(trx);
  await sql`
    update product_variants nv set cost_price = sv.cost_price
      from product_variants sv
     where nv.product_id = ${productId}::uuid and nv.removed_at is null
       and sv.removed_at is null and sv.options = nv.options
       and sv.product_id = (select id from products
                             where master_product_id = ${masterId}::uuid and id <> ${productId}::uuid
                             order by created_at limit 1)
  `.execute(trx);
  return productId;
}

/** "Add Product from Master List": copy a master product into the caller's shop. */
router.post(
  '/master/:id/copy',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const masterId = req.params.id ?? '';
    if (!isUuid(masterId)) return res.status(404).json({ error: 'Master product not found.' });
    const shopId = await writeShop(req, res);
    if (!shopId) return;

    // withActor: the new product's 'created' rows in the change log (0104) carry who copied it.
    const { data: productId, error } = await attempt(() =>
      withActor(req.user!.id, (trx) => copyMasterWithCost(trx, masterId, shopId, req.user!.id)),
    );
    if (error) {
      const taken = /already has a copy/.test(error.message);
      return res.status(taken ? 409 : 404).json({ error: error.message });
    }
    const row = await db
      .selectFrom('products')
      .selectAll()
      .where('id', '=', productId)
      .executeTakeFirstOrThrow();
    return res.status(201).json(await toAdminProduct(row));
  },
);

const copyManyBody = z.object({ masterIds: z.array(z.string().uuid()).min(2).max(100) });

/**
 * Add several master products at once (client changes, Dec 2026). Each is copied exactly as a
 * single add is, then flagged needs_review so it sits in Inventory > Unreviewed (live for sale)
 * until staff tick it. One product failing (e.g. this shop already has it) does not stop the
 * rest: the answer lists what was added and what was not.
 */
router.post(
  '/master/copy-many',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const parsed = copyManyBody.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    const shopId = await writeShop(req, res);
    if (!shopId) return;

    const added: string[] = [];
    const failed: { masterId: string; error: string }[] = [];
    for (const masterId of [...new Set(parsed.data.masterIds)]) {
      const { data: productId, error } = await attempt(() =>
        withActor(req.user!.id, async (trx) => {
          const id = await copyMasterWithCost(trx, masterId, shopId, req.user!.id);
          await sql`update products set needs_review = true where id = ${id}::uuid`.execute(trx);
          return id;
        }),
      );
      if (error) failed.push({ masterId, error: error.message });
      else added.push(productId);
    }
    return res.status(added.length > 0 ? 201 : 409).json({ added: added.length, failed });
  },
);

/** The tick on an Unreviewed product: it joins the normal inventory list. */
router.patch(
  '/products/:id/reviewed',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const product = await productForRequest(req, req.params.id, true);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    const { error } = await attempt(() =>
      withActor(req.user!.id, (trx) =>
        sql`update products set needs_review = false where id = ${product.id}::uuid`.execute(trx),
      ),
    );
    if (error) return res.status(500).json({ error: 'Could not mark that product reviewed.' });
    const fresh = await db
      .selectFrom('products')
      .selectAll()
      .where('id', '=', product.id)
      .executeTakeFirstOrThrow();
    return res.json(await toAdminProduct(fresh));
  },
);

const linkBody = z.object({ masterProductId: z.string().uuid().optional() });

/**
 * Put an existing product on the master list: as a new master of its own (no body), or linked
 * to a master it duplicates (`masterProductId`) — which merges the two shops' copies into one
 * website listing.
 */
router.post(
  '/products/:id/master',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const parsed = linkBody.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    const product = await productForRequest(req, req.params.id, true);
    if (!product) return res.status(404).json({ error: 'Product not found.' });

    const { error } = await attempt(() =>
      parsed.data.masterProductId
        ? rpc('link_product_to_master', {
            p_product_id: product.id,
            p_master_id: parsed.data.masterProductId,
          })
        : rpc('create_master_for_product', { p_product_id: product.id }),
    );
    if (error) return res.status(409).json({ error: error.message });

    const fresh = await db
      .selectFrom('products')
      .selectAll()
      .where('id', '=', product.id)
      .executeTakeFirstOrThrow();
    return res.json(await toAdminProduct(fresh));
  },
);

/** Take a product off the master list: it stays on the till and leaves the website. */
router.delete(
  '/products/:id/master',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const product = await productForRequest(req, req.params.id, true);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    const { error } = await attempt(() =>
      rpc('unlink_product_from_master', { p_product_id: product.id }),
    );
    if (error) return res.status(409).json({ error: error.message });
    const fresh = await db
      .selectFrom('products')
      .selectAll()
      .where('id', '=', product.id)
      .executeTakeFirstOrThrow();
    return res.json(await toAdminProduct(fresh));
  },
);
