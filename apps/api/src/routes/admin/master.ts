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
  /** A category, including everything nested under it. */
  categoryId: z.string().uuid().optional(),
});

/** The most products one category can list, and one "add several" can take. */
const MASTER_BULK_MAX = 1000;

/**
 * The picker for "Add Product from Master List". `inMyShop` / `myProductId` say whether the
 * caller's shop already holds a copy (it can hold only one). `?search=` matches the name, the
 * subtitle, or a barcode of any copy or variation (client changes, Oct 2026 #1). `?barcode=` finds the masters a
 * scanned box already belongs to, so a duplicate is linked rather than created. `?categoryId=`
 * lists a whole category (any depth under it), so all of it can be ticked at once.
 */
router.get('/master', requireStaff, requirePermission('inventory.manage'), async (req, res) => {
  const parsed = listQuery.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const { search, barcode, categoryId } = parsed.data;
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
      with recursive branch as (
        select id from categories where id = ${categoryId ?? null}::uuid
        union
        select c.id from categories c join branch b on c.parent_id = b.id
      )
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
         and (${categoryId ?? null}::uuid is null or rep.category_id in (select id from branch))
       -- A category can be added whole, so what the shop lacks must never fall past the limit.
       order by (${categoryId ?? null}::uuid is not null and mine.id is not null), rep.name
       limit ${categoryId ? MASTER_BULK_MAX : 100}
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
 * Copy the master product into the shop, then fill in what the database function leaves blank, in
 * the same transaction: cost from the FIRST shop to stock it, the supplier from the first shop that
 * has one, and the extra barcodes (0122) every other shop holds for it. All of it is a starting
 * point staff can change in the edit pop-up. Stock stays 0, and an IMEI or a signed buy-in form is
 * never copied: those belong to one physical item.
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
  await sql`
    update products n set supplier_id = src.supplier_id
      from (select supplier_id from products
             where master_product_id = ${masterId}::uuid and id <> ${productId}::uuid
               and supplier_id is not null
             order by created_at limit 1) src
     where n.id = ${productId}::uuid and n.supplier_id is null
  `.execute(trx);
  // The function copies a variation's supplier from one shop only; fall back to any other's.
  await sql`
    update product_variants nv set supplier_id = src.supplier_id
      from (select distinct on (sv.options) sv.options, sv.supplier_id
              from product_variants sv join products p on p.id = sv.product_id
             where p.master_product_id = ${masterId}::uuid and p.id <> ${productId}::uuid
               and sv.removed_at is null and sv.supplier_id is not null
             order by sv.options, p.created_at) src
     where nv.product_id = ${productId}::uuid and nv.removed_at is null
       and nv.supplier_id is null and nv.options = src.options
  `.execute(trx);
  // A barcode this shop already uses for anything is left out: one barcode, one thing, per shop.
  await sql`
    insert into product_barcodes (shop_id, product_id, variant_id, barcode)
    select distinct on (x.barcode) ${shopId}::uuid, ${productId}::uuid, nv.id, x.barcode
      from product_barcodes x
      join products p on p.id = x.product_id
      left join product_variants sv on sv.id = x.variant_id
      left join product_variants nv
             on nv.product_id = ${productId}::uuid and nv.removed_at is null
            and nv.options = sv.options
     where p.master_product_id = ${masterId}::uuid and p.id <> ${productId}::uuid
       and (x.variant_id is null or nv.id is not null)
       and not exists (select 1 from products b
                        where b.shop_id = ${shopId}::uuid and b.barcode = x.barcode)
       and not exists (select 1 from product_variants b
                        where b.shop_id = ${shopId}::uuid and b.barcode = x.barcode
                          and b.removed_at is null)
     order by x.barcode, p.created_at
    on conflict (shop_id, barcode) do nothing
  `.execute(trx);
  return productId;
}

/**
 * "Add Product from Master List": copy a master product into the caller's shop.
 *
 * The edit pop-up opens on the copy, and the product only counts as added once that is saved
 * (client changes, Dec 2026). So it starts flagged needs_review: saving clears the flag, closing
 * without saving removes the copy (`DELETE /products/:id/unsaved-copy`), and a browser that dies
 * in between leaves it in Unreviewed, where staff can see it.
 */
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
      withActor(req.user!.id, async (trx) => {
        const id = await copyMasterWithCost(trx, masterId, shopId, req.user!.id);
        await sql`update products set needs_review = true where id = ${id}::uuid`.execute(trx);
        return id;
      }),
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

const copyManyBody = z.object({
  masterIds: z.array(z.string().uuid()).min(1).max(MASTER_BULK_MAX),
});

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

const reviewedManyBody = z.object({ productIds: z.array(z.string().uuid()).min(1).max(5000) });

/**
 * "Move to Inventory": tick off many Unreviewed products at once. Only this shop's own products
 * that are still waiting are touched; the answer says how many moved.
 */
router.post(
  '/products/reviewed-many',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const parsed = reviewedManyBody.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    const shopId = await writeShop(req, res);
    if (!shopId) return;
    const { data, error } = await attempt(() =>
      withActor(req.user!.id, (trx) =>
        trx
          .updateTable('products')
          .set({ needs_review: false })
          .where('id', 'in', parsed.data.productIds)
          .where('shop_id', '=', shopId)
          .where('needs_review', '=', true)
          .returning('id')
          .execute(),
      ),
    );
    if (error) return res.status(500).json({ error: 'Could not move those products.' });
    return res.json({ moved: data.length });
  },
);

/**
 * The edit pop-up was closed without saving a product just copied from the master list: take the
 * copy away again. Only ever removes a copy that is still waiting for review and has never held
 * stock, been sold, or been used anywhere; anything else is kept, and stays in Unreviewed.
 */
router.delete(
  '/products/:id/unsaved-copy',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const product = await productForRequest(req, req.params.id, true);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    const { data: removed, error } = await attempt(() =>
      withActor(req.user!.id, async (trx) => {
        const result = await sql<{ id: string }>`
        delete from products p
         where p.id = ${product.id}::uuid and p.needs_review and p.master_product_id is not null
           and p.stock_qty = 0
           and not exists (select 1 from product_variants v where v.product_id = p.id and v.stock_qty <> 0)
           and not exists (select 1 from stock_movements x where x.product_id = p.id)
           and not exists (select 1 from sale_lines x where x.product_id = p.id)
           and not exists (select 1 from order_lines x where x.product_id = p.id)
        returning p.id
      `.execute(trx);
        return result.rows.length > 0;
      }),
    );
    // An error here is a table that still points at the product: it has been used, so it stays.
    return res.json({ removed: !error && removed });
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

/* ---------------------------------------------------------------------- */
/* Same barcode in different shops (Chunk 3, Dec 2026)                      */
/* ---------------------------------------------------------------------- */
// Two shops that stock the same manufacturer barcode are the same product, so the website should
// show one listing. This finds them (read-only) and joins them on request. Shop-made barcodes
// (13 digits starting 29, the in-store range) never count: they only mean something inside one shop.

type MatchMember = {
  productId: string;
  shopId: string;
  shopName: string;
  name: string;
  masterId: string | null;
};
type MatchGroup = { barcode: string; members: MatchMember[]; joined: boolean };

async function findBarcodeMatches(onlyBarcode?: string): Promise<MatchGroup[]> {
  return findBarcodeMatchesIn(db, onlyBarcode);
}

async function findBarcodeMatchesIn(
  executor: Parameters<ReturnType<typeof sql>['execute']>[0],
  onlyBarcode?: string,
): Promise<MatchGroup[]> {
  const result = await sql<{
    barcode: string;
    product_id: string;
    shop_id: string;
    shop_name: string;
    name: string;
    master_id: string | null;
  }>`
    with codes as (
      select p.id as product_id, btrim(p.barcode) as barcode
        from products p where p.barcode is not null and btrim(p.barcode) <> ''
      union
      select b.product_id, btrim(b.barcode)
        from product_barcodes b where b.variant_id is null
    ),
    real_codes as (
      select c.* from codes c
       where c.barcode !~ '^29[0-9]{11}$'
         and (${onlyBarcode ?? null}::text is null or c.barcode = ${onlyBarcode ?? null}::text)
    ),
    multi as (
      select c.barcode from real_codes c join products p on p.id = c.product_id
       group by c.barcode having count(distinct p.shop_id) > 1
    )
    select c.barcode, p.id as product_id, p.shop_id, s.name as shop_name, p.name,
           p.master_product_id as master_id
      from real_codes c
      join multi m on m.barcode = c.barcode
      join products p on p.id = c.product_id
      join shops s on s.id = p.shop_id
     order by c.barcode, s.sort_order, p.created_at
  `.execute(executor);
  const groups = new Map<string, MatchMember[]>();
  for (const r of result.rows) {
    const list = groups.get(r.barcode) ?? [];
    if (!list.some((m) => m.productId === r.product_id)) {
      list.push({
        productId: r.product_id,
        shopId: r.shop_id,
        shopName: r.shop_name,
        name: r.name,
        masterId: r.master_id,
      });
    }
    groups.set(r.barcode, list);
  }
  return [...groups.entries()].map(([barcode, members]) => ({
    barcode,
    members,
    joined: members.every((m) => m.masterId && m.masterId === members[0]?.masterId),
  }));
}

/** Read-only: every manufacturer barcode that two or more shops hold, and whether it is already one listing. */
router.get(
  '/master/barcode-matches',
  requireStaff,
  requirePermission('inventory.manage'),
  async (_req, res) => {
    const { data, error } = await attempt(() => findBarcodeMatches());
    if (error) return res.status(500).json({ error: 'Could not look for matching barcodes.' });
    return res.json({ groups: data });
  },
);

const joinBody = z.object({ barcodes: z.array(z.string().trim().min(1).max(64)).min(1).max(500) });

/**
 * Join the listed barcodes' products into one master each (the oldest master wins; products with
 * none get one). A shop never ends up with two copies of one master: if a shop holds two products
 * with the barcode, that group is skipped and reported.
 */
router.post(
  '/master/barcode-matches/join',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const parsed = joinBody.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    let joined = 0;
    const skipped: { barcode: string; reason: string }[] = [];
    for (const barcode of parsed.data.barcodes) {
      const { data: outcome, error } = await attempt(() =>
        withActor(req.user!.id, async (trx) => {
          const found = await findBarcodeMatchesIn(trx, barcode);
          const group = found[0];
          if (!group || group.joined) return 'nothing' as const;
          const shops = new Set(group.members.map((m) => m.shopId));
          if (shops.size !== group.members.length) return 'two-in-one-shop' as const;
          const masters = group.members.map((m) => m.masterId).filter((m): m is string => !!m);
          let target = masters[0];
          if (!target) {
            const first = group.members[0]!;
            const made = await sql<{ id: string }>`
              insert into master_products (slug)
              select slug from products where id = ${first.productId}::uuid returning id`.execute(
              trx,
            );
            target = made.rows[0]!.id;
          }
          const oldMasters = [...new Set(masters)].filter((m) => m !== target);
          // Moving a whole master across would collide if both masters have a copy in one shop.
          for (const old of oldMasters) {
            const clash = await sql`
              select 1 from products a join products b on a.shop_id = b.shop_id
               where a.master_product_id = ${old}::uuid and b.master_product_id = ${target}::uuid
                 and a.id <> b.id limit 1`.execute(trx);
            if (clash.rows.length > 0) return 'master-clash' as const;
          }
          for (const old of oldMasters) {
            await sql`update products set master_product_id = ${target}::uuid
                       where master_product_id = ${old}::uuid`.execute(trx);
            await sql`delete from master_products where id = ${old}::uuid
                       and not exists (select 1 from products where master_product_id = ${old}::uuid)`.execute(
              trx,
            );
          }
          for (const m of group.members) {
            await sql`update products set master_product_id = ${target}::uuid
                       where id = ${m.productId}::uuid`.execute(trx);
          }
          return 'joined' as const;
        }),
      );
      if (error) skipped.push({ barcode, reason: 'The database refused it.' });
      else if (outcome === 'joined') joined += 1;
      else if (outcome === 'two-in-one-shop')
        skipped.push({ barcode, reason: 'One shop holds two products with this barcode.' });
      else if (outcome === 'master-clash')
        skipped.push({
          barcode,
          reason:
            'These are already on the master list as different products, with a copy in the same shop.',
        });
    }
    return res.json({ joined, skipped });
  },
);
