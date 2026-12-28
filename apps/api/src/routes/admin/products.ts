import { sanitizeHtml } from '../../lib/sanitizeHtml.js';
import { costWasTyped, planStockEdit, StockChangedError } from '../../lib/stockEdits.js';
import { matchesDeclaredType } from '../../lib/fileSignature.js';
import type { Request } from 'express';
import {
  attempt,
  db,
  isDbError,
  rpc,
  sql,
  toDbError,
  type DbError,
  withActor,
} from '../../lib/db.js';
import { isUuid } from '../../lib/uuid.js';
import { requireStaff, requirePermission } from '../../middleware/auth.js';
import { artForCategory, DEFAULT_TILE, filterValidImageUrls } from '../../lib/productMapping.js';
import {
  uploadProductImageMiddleware,
  uploadProductImage,
  deleteProductImage,
  ImageTooLargeError,
  InvalidImageError,
} from '../../lib/productImages.js';
import {
  uploadBuyInFormMiddleware,
  uploadBuyInForm,
  signBuyInFormUrl,
  buyInFormDisplayName,
} from '../../lib/buyInForms.js';
import { productInputBodySchema } from '../../schemas.js';
import { createRouter } from '../../lib/router.js';
import { sendStockTake } from '../../lib/pdf/stockTake.js';
import { shopToday } from '../../lib/shopDay.js';
import { loadStockTake, type SupplierChoice } from '../../lib/stockTake.js';
import { canRead, canWrite, readShop, writeShop } from '../../lib/shopScope.js';
import { canSeeCosts } from '../../lib/costs.js';
import { repairsPricedBy } from '../../lib/repairPriceLinks.js';
import {
  resolveSupplierId,
  addVariationRows,
  saveStructure,
  VariationError,
} from '../../lib/variations.js';

export const adminProductsRouter = createRouter();
const router = adminProductsRouter;

/* ---------------------------------------------------------------------- */
/* Products — full admin shape, including stock_qty and cost_price          */
/* ---------------------------------------------------------------------- */

/** The full product row, or undefined — including for an id that is not a uuid. */
export async function productById(id: string | undefined) {
  if (!isUuid(id)) return undefined;
  return db.selectFrom('products').selectAll().where('id', '=', id).executeTakeFirst();
}

/** A product the caller may see (or, with write, change); undefined otherwise — reads as not found. */
export async function productForRequest(req: Request, id: string | undefined, write = false) {
  const product = await productById(id);
  if (!product) return undefined;
  return (write ? canWrite(req, product.shop_id) : canRead(req, product.shop_id))
    ? product
    : undefined;
}

/** Images, supplier names and categories for a set of products, three queries however many rows. */
async function loadProductLookups(rows: Record<string, unknown>[]) {
  const ids = rows.map((r) => r.id as string);
  const supplierIds = [
    ...new Set(rows.map((r) => r.supplier_id as string | null).filter(Boolean)),
  ] as string[];
  const categoryIds = [
    ...new Set(rows.map((r) => r.category_id as string | null).filter(Boolean)),
  ] as string[];
  const variationIds = rows.filter((r) => r.has_variants).map((r) => r.id as string);
  const [images, suppliers, categories, variationTotals, extras, variationSuppliers] =
    await Promise.all([
      ids.length
        ? db
            .selectFrom('product_images')
            .select(['product_id', 'url'])
            .where('product_id', 'in', ids)
            .orderBy('position')
            .execute()
        : [],
      supplierIds.length
        ? db.selectFrom('suppliers').select(['id', 'name']).where('id', 'in', supplierIds).execute()
        : [],
      // category_id (FEATURE-05, migration 0045) is the source of truth now —
      // products.category is frozen and no longer read here.
      categoryIds.length
        ? db
            .selectFrom('categories')
            .select(['id', 'slug', 'label'])
            .where('id', 'in', categoryIds)
            .execute()
        : [],
      // A variation product's own stock is unused (0107): what it holds is its variations' stock.
      variationIds.length
        ? db
            .selectFrom('product_variants')
            .select((eb) => [
              'product_id',
              eb.fn.sum<number>('stock_qty').as('stock'),
              eb.fn.countAll<number>().as('count'),
              // Each variation is its own item at the till: the list flags any still without one.
              eb.fn.count<number>('id').filterWhere('barcode', 'is', null).as('missing_barcodes'),
              // So typing or scanning a variation's barcode into an admin search finds its product.
              sql<
                string[]
              >`coalesce(array_agg(barcode) filter (where barcode is not null), '{}')`.as(
                'barcodes',
              ),
            ])
            .where('product_id', 'in', variationIds)
            .where('removed_at', 'is', null)
            .groupBy('product_id')
            .execute()
        : [],
      // Extra barcodes (0122): the product's own, and its variations' for the searches.
      ids.length
        ? db
            .selectFrom('product_barcodes')
            .select(['id', 'product_id', 'variant_id', 'barcode'])
            .where('product_id', 'in', ids)
            .orderBy('created_at')
            .execute()
        : [],
      // A variation may name its own supplier (none = the product's): the Inventory supplier filter
      // has to find the product by either.
      variationIds.length
        ? db
            .selectFrom('product_variants as v')
            .innerJoin('suppliers as s', 's.id', 'v.supplier_id')
            .select(['v.product_id', 's.name'])
            .distinct()
            .where('v.product_id', 'in', variationIds)
            .where('v.removed_at', 'is', null)
            .orderBy('s.name')
            .execute()
        : [],
    ]);
  const suppliersOfVariations = new Map<string, string[]>();
  for (const x of variationSuppliers) {
    suppliersOfVariations.set(x.product_id, [
      ...(suppliersOfVariations.get(x.product_id) ?? []),
      x.name,
    ]);
  }
  const extraBarcodes = new Map<string, { id: string; barcode: string }[]>();
  const extraVariationBarcodes = new Map<string, string[]>();
  for (const x of extras) {
    if (x.variant_id) {
      extraVariationBarcodes.set(x.product_id, [
        ...(extraVariationBarcodes.get(x.product_id) ?? []),
        x.barcode,
      ]);
    } else {
      extraBarcodes.set(x.product_id, [
        ...(extraBarcodes.get(x.product_id) ?? []),
        { id: x.id, barcode: x.barcode },
      ]);
    }
  }
  const imagesByProduct = new Map<string, string[]>();
  for (const img of images) {
    const list = imagesByProduct.get(img.product_id) ?? [];
    list.push(img.url);
    imagesByProduct.set(img.product_id, list);
  }
  return {
    imagesByProduct,
    extraBarcodes,
    extraVariationBarcodes,
    suppliersOfVariations,
    supplierNames: new Map(suppliers.map((x) => [x.id, x.name])),
    categorySlugs: new Map(categories.map((x) => [x.id, x.slug])),
    variationTotals: new Map(
      variationTotals.map((x) => [
        x.product_id,
        {
          stock: Number(x.stock),
          count: Number(x.count),
          missingBarcodes: Number(x.missing_barcodes),
          barcodes: x.barcodes,
        },
      ]),
    ),
  };
}

type ProductLookups = Awaited<ReturnType<typeof loadProductLookups>>;

/** A product list in the full admin shape — the lookups are batched, not per row. */
export async function toAdminProducts(rows: Record<string, unknown>[]) {
  const lookups = await loadProductLookups(rows);
  return rows.map((row) => shapeAdminProduct(row, lookups));
}

export async function toAdminProduct(row: Record<string, unknown>) {
  return (await toAdminProducts([row]))[0]!;
}

function shapeAdminProduct(row: Record<string, unknown>, lookups: ProductLookups) {
  const images = lookups.imagesByProduct.get(row.id as string) ?? [];
  const supplierName = row.supplier_id
    ? lookups.supplierNames.get(row.supplier_id as string)
    : undefined;
  const categorySlug =
    (row.category_id ? lookups.categorySlugs.get(row.category_id as string) : undefined) ?? '';
  const variations = row.has_variants
    ? (lookups.variationTotals.get(row.id as string) ?? {
        stock: 0,
        count: 0,
        missingBarcodes: 0,
        barcodes: [] as string[],
      })
    : null;
  const stockQty = variations ? variations.stock : (row.stock_qty as number);

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    sub: row.sub ?? '',
    category: categorySlug,
    categoryId: row.category_id,
    /** The master product this is a copy of (null = till-only, never sold online). */
    masterProductId: row.master_product_id ?? null,
    kind: row.kind,
    price: row.price,
    // Admin sees the three-state status too (derived, same rule as the
    // storefront) plus the real numbers below — never the reverse.
    stockStatus: stockQty > 0 ? 'in-stock' : 'out-of-stock',
    // Round 5 #17: real columns now (0054_product_badge_compat_buyin.sql) —
    // these used to be hardcoded null regardless of what the form submitted.
    tag: (row.tag as string | null) ?? null,
    compatibility: (row.compatibility as string | null) ?? null,
    description: row.description ?? '',
    highlights: [] as string[],
    specs: [] as { label: string; value: string }[],
    // BUG-01: filtered, not trusted raw — see filterValidImageUrls's own comment.
    images: filterValidImageUrls(images),
    art: artForCategory(categorySlug),
    tile: DEFAULT_TILE,
    // ---- StockMeta (admin-only) ----
    costPrice: row.cost_price,
    // A variation product: the total across its variations (each has its own, see /variations).
    stockQty,
    supplier: supplierName ?? null,
    localBuying: row.supplier_id === null,
    // Round 5 #12: real column now — see buyInForms.ts. This is the raw
    // STORAGE PATH, not a display name — deliberately: the form round-trips
    // this value back on every save regardless of whether the file itself
    // changed (react-hook-form's defaultValue), so returning anything other
    // than the exact value that should be persisted unchanged would corrupt
    // it on the very next unrelated edit. The frontend derives a friendly
    // filename from it for display. The actual signed download URL is
    // minted on demand by GET /admin/products/:id/buy-in-form, never handed
    // out in this list response — a 60s signed URL sitting in a cached
    // admin list would already be stale by the time anyone clicked it.
    buyInForm: (row.buy_in_form_path as string | null) ?? null,
    barcode: row.barcode,
    // Item 11 — staff-only. Present on a handset bought in through the
    // trade-in flow, null on everything else. Never selected by any public
    // product response (CUSTOMER_PRODUCT_COLUMNS names its columns).
    imei: (row.imei as string | null) ?? null,
    lowStockAlert: row.low_stock_alert,
    lowStockThreshold: row.low_stock_threshold,
    isActive: row.is_active,
    inStoreOnly: row.in_store_only,
    /** Bulk-added from the master list and not yet ticked off (0129, Inventory > Unreviewed). */
    needsReview: row.needs_review === true,
    // 0107. When true this is a placeholder: price follows the default variation, stockQty is
    // the variations' total, and costPrice/barcode are unused — see /admin/products/:id/variations.
    hasVariants: row.has_variants ?? false,
    variationCount: variations?.count ?? 0,
    variationsWithoutBarcode: variations?.missingBarcodes ?? 0,
    /** Its live variations' barcodes, for the admin and till searches (client changes, Oct 2026 #1). */
    variationBarcodes: [
      ...(variations?.barcodes ?? []),
      ...(lookups.extraVariationBarcodes.get(row.id as string) ?? []),
    ],
    /** Suppliers its live variations name for themselves, for the Inventory supplier filter. */
    variationSuppliers: lookups.suppliersOfVariations.get(row.id as string) ?? [],
    /** Barcodes beyond the main one that also scan to this product (0122). */
    extraBarcodes: lookups.extraBarcodes.get(row.id as string) ?? [],
  };
}

/**
 * A barcode that's already taken, told as a person would say it.
 *
 * Barcodes are unique across products (0003) and across variants (0060), so
 * scanning a box that's already on the shelf trips a unique index. Passed
 * through, that reached staff as 'duplicate key value violates unique
 * constraint "products_barcode_unique_idx"' — true, and useless at a
 * counter. Returns null for any other error, so callers fall through to
 * their existing handling.
 */
export async function barcodeTakenMessage(
  error: Pick<DbError, 'code' | 'constraint'>,
  barcode: string | null | undefined,
  shopId: string,
): Promise<string | null> {
  if (error.code !== '23505' || !/barcode/i.test(error.constraint ?? '') || !barcode) return null;
  const owner =
    (await db
      .selectFrom('products')
      .select('name')
      .where('barcode', '=', barcode)
      .where('shop_id', '=', shopId)
      .executeTakeFirst()) ??
    (await db
      .selectFrom('product_variants as v')
      .innerJoin('products as p', 'p.id', 'v.product_id')
      .select(
        sql<string>`p.name || ' (' || array_to_string(array(select jsonb_each_text.value from jsonb_each_text(v.options)), ' – ') || ')'`.as(
          'name',
        ),
      )
      .where('v.barcode', '=', barcode)
      .where('v.shop_id', '=', shopId)
      .executeTakeFirst()) ??
    (await db
      .selectFrom('product_barcodes as x')
      .innerJoin('products as p', 'p.id', 'x.product_id')
      .select('p.name')
      .where('x.barcode', '=', barcode)
      .where('x.shop_id', '=', shopId)
      .executeTakeFirst());
  const where = owner?.name ? `on ${owner.name}` : 'on another product or variation';
  return `That barcode (${barcode}) is already ${where}. Scan the right one, or Generate a new one.`;
}

router.get('/products', requireStaff, requirePermission('inventory.manage'), async (req, res) => {
  const shopId = readShop(req);
  const data = await db
    .selectFrom('products')
    .selectAll()
    .$if(!!shopId, (qb) => qb.where('shop_id', '=', shopId!))
    .orderBy('name')
    .execute();
  return res.json(await toAdminProducts(data));
});

/**
 * Total stock and total inventory value (at cost, whole catalogue) — the
 * Inventory tab's own totals, item C (0079). A dedicated RPC rather than
 * something derived from the list above: product_variants carries its own
 * stock_qty/cost_price once has_variants is true, and this list never
 * fetches variant rows — inventory_summary() sees both tables and sums them
 * correctly, which nothing on the client can do with what /products already
 * returns.
 *
 * See the migration's own comment for the exact rule: cost basis, every unit
 * on hand counted (retired lines INCLUDED — retiring is a soft delete that
 * never touches stock_qty), in_store_only included, whole catalogue rather
 * than the active filter. The retired portion comes back separately so the
 * tab can show what the headline figure is made of.
 */
router.get(
  '/inventory/summary',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const { data, error } = await attempt(() =>
      rpc<
        {
          total_stock: number;
          total_value_pence: number;
          retired_stock: number;
          retired_value_pence: number;
        }[]
      >('inventory_summary', { p_shop_id: readShop(req) }, { returnsSet: true }),
    );
    const row = data?.[0];
    if (error || !row) return res.status(500).json({ error: 'Could not load inventory totals.' });
    return res.json({
      totalStock: row.total_stock,
      totalValuePence: row.total_value_pence,
      retiredStock: row.retired_stock,
      retiredValuePence: row.retired_value_pence,
    });
  },
);

/**
 * The Stock Take sheet: what one shop should have on its shelves, as an A4 PDF to print and write
 * on. Narrowed by the Inventory screen's category and supplier filters. Reads only, and shows no
 * cost, so it needs nothing beyond the Inventory permission.
 */
router.get(
  '/inventory/stock-take',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    // Counting is done one shop at a time: a sheet mixing shops could not be counted against.
    const shopId = readShop(req);
    if (!shopId) return res.status(400).json({ error: 'Choose which shop to count first.' });

    const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
    const categoryId = text(req.query.category);
    if (categoryId && !isUuid(categoryId)) {
      return res.status(400).json({ error: 'That category could not be found.' });
    }
    const name = text(req.query.supplier);
    const kind = text(req.query.supplierIs);
    const supplier: SupplierChoice = name
      ? { kind: 'name', name }
      : kind === 'none' || kind === 'local'
        ? { kind }
        : { kind: 'all' };

    const [shop, settings, { sections, categoryPath }] = await Promise.all([
      db.selectFrom('shops').select(['name', 'code']).where('id', '=', shopId).executeTakeFirst(),
      db.selectFrom('shop_settings').select('shop_name').executeTakeFirst(),
      loadStockTake(shopId, { categoryId: categoryId || null, supplier }),
    ]);
    if (!shop) return res.status(404).json({ error: 'That shop could not be found.' });
    if (categoryId && !categoryPath) {
      return res.status(404).json({ error: 'That category could not be found.' });
    }

    const brand = settings?.shop_name ?? 'Fonology';
    const supplierFilter = {
      all: null,
      none: 'Supplier: none set',
      local: 'Supplier: local buy-in',
      name: `Supplier: ${name}`,
    }[supplier.kind];
    await sendStockTake(res, {
      filename: `stock-take-${shop.code.toLowerCase()}-${shopToday()}.pdf`,
      shopName: shop.name.toLowerCase().includes(brand.toLowerCase())
        ? shop.name
        : `${brand} ${shop.name}`,
      title: 'Stock Take',
      filters: [categoryPath && `Category: ${categoryPath}`, supplierFilter].filter(
        (f): f is string => !!f,
      ),
      sections,
    });
    return undefined;
  },
);

/**
 * Real product-photo upload (BUG-01 follow-up). Independent of any product
 * id on purpose — the dialog lets staff add photos while the rest of the
 * form is still being filled in, before the product row exists at all.
 * Returns a real, public Storage URL;
 * the caller adds it to the form's own `images` array and it only reaches
 * `product_images` when the product itself is created/saved — still
 * passing through productInputBodySchema's `.url()` validation exactly as
 * before, this route doesn't bypass it.
 *
 * `uploadProductImageMiddleware` runs first: rejects a non-image
 * content-type and enforces the size cap before the handler below ever
 * sees the request. A multer error (bad type, too large) reaches the error
 * middleware as a plain thrown Error, which the app-level handler
 * (server.ts) turns into a generic 500 — status-mapped to something more
 * specific here so the form can tell staff exactly what went wrong.
 *
 * Registered here, ahead of `/products/:id`, deliberately — Express matches
 * routes in registration order, and `:id` happily swallows the literal
 * string "images" if it comes first. It briefly did exactly that (routed
 * into the deactivate-a-product handler, which then failed trying to parse
 * "images" as a product uuid) before this got moved up.
 */
router.post(
  '/products/images',
  requireStaff,
  requirePermission('inventory.manage'),
  (req, res, next) => {
    uploadProductImageMiddleware(req, res, (err: unknown) => {
      if (err) {
        const message = err instanceof Error ? err.message : 'Upload failed.';
        const tooLarge = message.includes('File too large');
        return res
          .status(400)
          .json({ error: tooLarge ? 'That image is larger than 8MB.' : message });
      }
      next();
    });
  },
  async (req, res) => {
    const file = (req as Request & { file?: Express.Multer.File }).file;
    if (!file) return res.status(400).json({ error: 'No image was received.' });

    try {
      const { url } = await uploadProductImage(file.buffer, file.mimetype);
      return res.status(201).json({ url });
    } catch (err) {
      // Round 3 #5.1: a still-oversized image is a real, expected 400 (the
      // crop tool should have caught it client-side) — everything else
      // (a corrupt file, Storage down) is the genuine 500 it always was.
      if (err instanceof ImageTooLargeError || err instanceof InvalidImageError) {
        return res.status(400).json({ error: err.message });
      }
      // Generic 500 — a corrupt file or Storage being down, not something
      // to hand the client the raw message for. Full detail to the log.
      // eslint-disable-next-line no-console
      console.error('[api] product image upload failed:', err);
      return res.status(500).json({ error: 'Could not upload the image.' });
    }
  },
);

/**
 * Removes an uploaded photo that never ended up attached to a saved product
 * (BUG-15 hardening) — a fresh upload the dialog decided to drop before
 * saving, or the whole dialog cancelled outright. `url` rather than a
 * product/photo id because there is no product row yet in the create-mode
 * case this exists for. Best-effort: a failure here is reported but the
 * caller isn't blocked on it — the worst case is the pre-existing behaviour
 * (an orphaned file), not a new one. Same registration-order note as the
 * upload route above applies here too.
 */
router.delete(
  '/products/images',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const { url: rawUrl } = (req.body ?? {}) as { url?: unknown };
    const url = typeof rawUrl === 'string' ? rawUrl : null;
    if (!url) return res.status(400).json({ error: 'No image URL was given.' });

    // Independent audit finding MED-04. This route exists only to clean up
    // an image uploaded during a create/edit that was then abandoned — one
    // that is by definition attached to nothing. The dialog already only
    // ever sends those (it tracks this session's own uploads and sends
    // nothing else), but that invariant lived entirely in the client: the
    // endpoint itself would delete ANY url it was handed, including a photo
    // currently on the storefront. Checking it here makes the rule the
    // server's rather than the caller's.
    //
    // Cannot block the legitimate path: a photo the dialog is cleaning up
    // has never been saved, so it has no product_images row to find.
    const { data: referencing, error: refErr } = await attempt(() =>
      db
        .selectFrom('product_images')
        .select('id')
        .where('url', '=', url)
        .unionAll(db.selectFrom('product_variant_images').select('id').where('url', '=', url))
        .limit(1)
        .execute(),
    );
    if (refErr) return res.status(500).json({ error: 'Could not check the image.' });
    if (referencing.length > 0) {
      return res
        .status(409)
        .json({ error: 'That image is still attached to a product — remove it there first.' });
    }

    try {
      await deleteProductImage(url);
      return res.status(204).end();
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[api] product image delete failed:', err);
      return res.status(500).json({ error: 'Could not remove the image.' });
    }
  },
);

/**
 * Round 5 #12: real signed buy-in form upload. Same shape as the product-
 * photo upload just above (independent of any product id, multer memory
 * storage, middleware runs first to reject a bad type/oversized file before
 * the handler sees the request) — registered ahead of `/products/:id` for
 * the identical reason documented on that route: Express matches in
 * registration order, and `:id` would otherwise swallow the literal string
 * "buy-in-form".
 */
router.post(
  '/products/buy-in-form',
  requireStaff,
  requirePermission('inventory.manage'),
  (req, res, next) => {
    uploadBuyInFormMiddleware(req, res, (err: unknown) => {
      if (err) {
        const message = err instanceof Error ? err.message : 'Upload failed.';
        const tooLarge = message.includes('File too large');
        return res
          .status(400)
          .json({ error: tooLarge ? 'That file is larger than 8MB.' : message });
      }
      next();
    });
  },
  async (req, res) => {
    const file = (req as Request & { file?: Express.Multer.File }).file;
    if (!file) return res.status(400).json({ error: 'No file was received.' });
    if (!matchesDeclaredType(file.buffer, file.mimetype)) {
      return res.status(400).json({ error: 'That file is not a valid PDF, JPEG or PNG.' });
    }
    try {
      const { path } = await uploadBuyInForm(file.buffer, file.mimetype, file.originalname);
      return res.status(201).json({ path });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('[api] buy-in form upload failed:', err);
      return res.status(500).json({ error: 'Could not upload the form.' });
    }
  },
);

/**
 * Round 5 #12: a signed, 60-second download link for a product's buy-in
 * form — minted on demand, never handed out in the admin product list
 * (see toAdminProduct's own comment on why). `buy-in-forms` has no
 * public-read policy, so this is the only way to ever actually read one
 * back.
 */
router.get(
  '/products/:id/buy-in-form',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const row = await productForRequest(req, req.params.id);
    if (!row) return res.status(404).json({ error: 'Product not found.' });
    const path = row.buy_in_form_path;
    if (!path)
      return res.status(404).json({ error: 'No buy-in form is on file for this product.' });

    const signedUrl = await signBuyInFormUrl(path);
    if (!signedUrl) return res.status(500).json({ error: 'Could not generate a download link.' });
    return res.json({ signedUrl, filename: buyInFormDisplayName(path) });
  },
);

/** The repairs whose price follows this product (0134), for the note beside its selling price. */
router.get(
  '/products/:id/repair-links',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const product = await productForRequest(req, req.params.id);
    if (!product) return res.status(404).json({ error: 'Product not found.' });
    return res.json(await repairsPricedBy(product.id));
  },
);

router.post('/products', requireStaff, requirePermission('inventory.manage'), async (req, res) => {
  const parsed = productInputBodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const body = parsed.data;
  // Creating stock needs a shop: the cashier's own, or the one an owner names.
  const shopId = await writeShop(req, res);
  if (!shopId) return;

  const supplierId = body.localBuying
    ? null
    : await resolveSupplierId(body.supplier).catch(() => null);
  const slug = body.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  // A variation product (0107) is a placeholder: no stock, cost or barcode of its own, and a
  // price that follows its default variation.
  const variations = body.variations;
  const variationRows = body.variationRows;
  const isPlaceholder = Boolean(variations || variationRows);

  // One transaction: the product, its photos and (for a variation product) every variation
  // land together or not at all — the old variations saved half-way and said nothing.
  let row: { id: string };
  try {
    row = await withActor(req.user!.id, async (trx) => {
      const created = await trx
        .insertInto('products')
        .values({
          slug: `${slug}-${Date.now().toString(36)}`,
          shop_id: shopId,
          name: body.name,
          sub: body.sub || null,
          description: sanitizeHtml(body.description),
          category_id: body.categoryId,
          // kind is deliberately NOT set here (client decision #14) —
          // products_derive_kind (0064) computes it from category_id on
          // insert, every time, unconditionally.
          price: variationRows?.[0]?.price ?? variations?.newVariations?.price ?? body.price,
          cost_price: isPlaceholder ? 0 : body.costPrice,
          stock_qty: 0, // stock only ever moves through stock_receive/stock_consume below — never set directly on create
          barcode: isPlaceholder ? null : body.barcode || null,
          // Item 11 — `!== undefined` rather than `|| null`, deliberately:
          // null must reach the column to CLEAR a wrongly-set IMEI, and the
          // field being absent must leave whatever is there alone. Only ever
          // populated on a handset bought in through the trade-in flow.
          ...(body.imei !== undefined ? { imei: body.imei || null } : {}),
          supplier_id: supplierId,
          low_stock_alert: body.lowStockAlert,
          low_stock_threshold: body.lowStockThreshold,
          in_store_only: body.inStoreOnly,
          // Round 5 #17/#12: previously accepted by the schema and dropped —
          // real columns now (0054_product_badge_compat_buyin.sql).
          tag: body.tag || null,
          compatibility: body.compatibility || null,
          buy_in_form_path: body.buyInForm || null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();

      if (body.images?.length) {
        await trx
          .insertInto('product_images')
          .values(body.images.map((url, position) => ({ product_id: created.id, url, position })))
          .execute();
      }

      if (variationRows) {
        await addVariationRows(trx, created.id, variationRows, {
          staffId: req.user!.id,
          canSeeCosts: canSeeCosts(req),
        });
      } else if (variations) {
        await saveStructure(trx, created.id, variations, req.user!.id);
      } else if (body.stockQty > 0) {
        await rpc(
          'stock_receive',
          {
            p_product_id: created.id,
            p_qty: body.stockQty,
            p_unit_cost: body.costPrice,
            p_kind: 'receipt',
            p_staff_id: req.user!.id,
          },
          { executor: trx },
        );
      }
      return created;
    });
  } catch (err) {
    if (err instanceof VariationError) return res.status(err.status).json({ error: err.message });
    if (!isDbError(err)) throw err;
    const e = toDbError(err);
    const taken = await barcodeTakenMessage(e, body.barcode, shopId);
    return res.status(taken ? 409 : 400).json({ error: taken ?? e.message });
  }

  // Joined the master list on insert (0099); a till-only product is taken off it again.
  if (body.addToMaster === false) {
    await rpc('unlink_product_from_master', { p_product_id: row.id }).catch(() => undefined);
  }

  const fresh = await productById(row.id);
  return res.status(201).json(await toAdminProduct(fresh!));
});

/**
 * Client decision #15 (post-launch): the stock count field is unlocked —
 * an admin can type a total directly. The cost price on this form overrides
 * the weighted average (0128) directly.
 *
 * Still routed through the stock ledger, not a bare column overwrite —
 * "keep stock_movements as a ledger" was explicit. An increase is recorded
 * as a 'receipt' (so stock_status_for's 30-day "restocking" window keeps
 * firing for exactly the case it's meant to: new stock genuinely arriving);
 * a decrease is a 'correction' (stock_movements_reason_required already
 * demands a reason for those, hence the fixed reason string below — there's
 * no free-text reason field on this form, and "count corrected from the
 * product edit screen" is an honest, specific one). A cost the person typed
 * is written straight after the movement, so it is the figure that stays —
 * a re-price with no stock change is a real, supported edit.
 *
 * The form also sends the stock and cost it opened with (lib/stockEdits.ts):
 * a box left alone moves nothing and writes nothing, so a sale or delivery made
 * while the form was open is kept; a changed count is refused with 409
 * `stock_changed` if stock moved meanwhile. Before 9 Nov 2026 the count was
 * applied unconditionally and saving a name fix undid sales.
 */
router.put(
  '/products/:id',
  requireStaff,
  requirePermission('inventory.manage'),
  async (req, res) => {
    const parsed = productInputBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    const body = parsed.data;

    const productId = req.params.id ?? '';
    const existing = await productForRequest(req, productId, true);
    if (!existing) return res.status(404).json({ error: 'Product not found.' });

    // Someone without costs.view cannot read the cost, so the form they edited carries a blank one:
    // it must never overwrite the real figure. Nor may a cost box nobody touched: Goods in may have
    // moved the average while the form was open (lib/stockEdits.ts).
    const writeCost = canSeeCosts(req) && costWasTyped(body.costPrice, body.costPriceWas);

    const supplierId = body.localBuying
      ? null
      : await resolveSupplierId(body.supplier).catch(() => null);

    // A variation product (0107) is a placeholder: its price follows the default variation and
    // it has no stock, cost or barcode of its own, so the form's copies of those are ignored.
    // Variations are switched on and off by their own endpoints, never by this form.
    const placeholder = existing.has_variants;

    // One transaction, and nothing swallowed: a stock move that fails now fails the save, with
    // the reason, instead of leaving the count quietly where it was.
    let row: { id: string } | undefined;
    try {
      row = await withActor(req.user!.id, async (trx) => {
        // The count and cost as they are NOW, locked until this save commits, so a sale cannot land
        // between the check below and the stock move.
        const live = await trx
          .selectFrom('products')
          .select(['stock_qty', 'cost_price'])
          .where('id', '=', productId)
          .forUpdate()
          .executeTakeFirst();
        if (!live) return undefined;
        const plan = placeholder
          ? ({ kind: 'none' } as const)
          : planStockEdit(body.stockQty, body.stockQtyWas, live.stock_qty);
        if (plan.kind === 'conflict') throw new StockChangedError(plan);

        const updated = await trx
          .updateTable('products')
          .set({
            name: body.name,
            sub: body.sub || null,
            description: sanitizeHtml(body.description),
            category_id: body.categoryId,
            // kind is deliberately NOT set here either — see the identical
            // note on the POST handler above. products_derive_kind (0064)
            // recomputes it whenever category_id changes, including this
            // UPDATE.
            ...(placeholder ? {} : { price: body.price, barcode: body.barcode || null }),
            // Item 11 — `!== undefined` rather than `|| null`, deliberately:
            // null must reach the column to CLEAR a wrongly-set IMEI, and the
            // field being absent must leave whatever is there alone. Only ever
            // populated on a handset bought in through the trade-in flow.
            ...(body.imei !== undefined ? { imei: body.imei || null } : {}),
            supplier_id: supplierId,
            low_stock_alert: body.lowStockAlert,
            low_stock_threshold: body.lowStockThreshold,
            in_store_only: body.inStoreOnly,
            tag: body.tag || null,
            compatibility: body.compatibility || null,
            buy_in_form_path: body.buyInForm || null,
          })
          .where('id', '=', productId)
          .returning('id')
          .executeTakeFirst();
        if (!updated) return undefined;

        // The photos as the form now has them (added, removed, reordered). Variations without
        // pictures of their own show these.
        if (body.images !== undefined) {
          await trx.deleteFrom('product_images').where('product_id', '=', productId).execute();
          if (body.images.length > 0) {
            await trx
              .insertInto('product_images')
              .values(
                body.images.map((url, position) => ({ product_id: productId, url, position })),
              )
              .execute();
          }
        }

        if (!placeholder) {
          const delta = plan.kind === 'move' ? plan.delta : 0;
          if (delta > 0) {
            await rpc(
              'stock_receive',
              {
                p_product_id: productId,
                p_qty: delta,
                p_unit_cost: writeCost ? body.costPrice : live.cost_price,
                p_kind: 'receipt',
                p_staff_id: req.user!.id,
              },
              { executor: trx },
            );
          } else if (delta < 0) {
            await rpc(
              'stock_consume',
              {
                p_product_id: productId,
                p_qty: -delta,
                p_kind: 'correction',
                p_staff_id: req.user!.id,
                p_reason: 'Stock count corrected from the product edit screen',
              },
              { executor: trx },
            );
          }
          // A cost typed on the form wins, whether or not the count also changed — see this
          // route's own comment above. An untouched one leaves the cost as it now is.
          if (writeCost) {
            await trx
              .updateTable('products')
              .set({ cost_price: body.costPrice })
              .where('id', '=', productId)
              .execute();
          }
        }
        return updated;
      });
    } catch (err) {
      if (err instanceof StockChangedError) {
        return res
          .status(409)
          .json({ error: err.message, code: 'stock_changed', currentStockQty: err.plan.now });
      }
      if (!isDbError(err)) throw err;
      const e = toDbError(err);
      const taken = await barcodeTakenMessage(e, body.barcode, existing.shop_id);
      return res.status(taken ? 409 : 400).json({ error: taken ?? e.message });
    }
    if (!row) return res.status(404).json({ error: 'Product not found.' });

    // The "Add to Master List" box on edit. Absent = unchanged.
    if (body.addToMaster === true && !existing.master_product_id) {
      await rpc('create_master_for_product', { p_product_id: productId }).catch(() => undefined);
    } else if (body.addToMaster === false && existing.master_product_id) {
      await rpc('unlink_product_from_master', { p_product_id: productId }).catch(() => undefined);
    }

    const fresh = (await productById(productId))!;
    return res.json(await toAdminProduct(fresh));
  },
);
