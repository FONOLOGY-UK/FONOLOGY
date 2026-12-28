import { sql, type Kysely } from 'kysely';
import type { DB } from '../db/types.js';
import { db } from './db.js';
import { variationLabel, type Options } from './variations.js';

/**
 * Repair prices that follow an Inventory product (0134, client changes Dec 2026 #12).
 *
 * The price itself is worked out in one place, the SQL function `linked_selling_price()`. This file
 * is the rest: finding a product to link, naming the ones already linked, and telling Inventory which
 * repairs a product sets the price of.
 */

type Executor = Kysely<DB>;

export interface PriceProduct {
  productId: string;
  /** Null for a product with no variations. */
  variantId: string | null;
  name: string;
  barcode: string | null;
  /** What a repair linked to it charges; null when no shop has a price on it. */
  price: number | null;
  /** Every shop has retired it: the last price still applies. */
  retired: boolean;
  shops: { name: string; price: number }[];
}

/** Product + variation pairs → what to show for each, keyed `productId:variantId`. */
async function describe(
  pairs: { productId: string; variantId: string | null }[],
  executor: Executor,
): Promise<Map<string, PriceProduct>> {
  const out = new Map<string, PriceProduct>();
  if (pairs.length === 0) return out;
  const { rows } = await sql<{
    product_id: string;
    variant_id: string | null;
    name: string;
    options: Options | null;
    option_order: string[];
    barcode: string | null;
    price: number | null;
    shops: { name: string; price: number; live: boolean }[];
  }>`
    select l.id as product_id, w.id as variant_id, l.name, w.options,
           coalesce((select array_agg(t.name order by t.position, t.created_at)
                       from product_variant_types t where t.product_id = l.id), '{}') as option_order,
           case when w.id is null then l.barcode else w.barcode end as barcode,
           linked_selling_price(l.id, w.id)::int as price,
           coalesce((
             select json_agg(json_build_object(
                      'name', s.name,
                      'price', case when w.id is null then p.price else v.price end,
                      'live', p.is_active and (w.id is null or v.is_active)
                    ) order by s.is_fulfilment_hub desc, s.name)
               from products p
               join shops s on s.id = p.shop_id
               left join product_variants v
                 on w.id is not null and v.product_id = p.id
                and (v.id = w.id or (v.options = w.options and v.removed_at is null))
              where (p.id = l.id or p.master_product_id = l.master_product_id)
                and (w.id is null or v.id is not null)
           ), '[]') as shops
      from unnest(${pairs.map((p) => p.productId)}::uuid[], ${pairs.map((p) => p.variantId)}::uuid[])
             as x(product_id, variant_id)
      join products l on l.id = x.product_id
      left join product_variants w on w.id = x.variant_id`.execute(executor);
  for (const r of rows) {
    const live = r.shops.filter((s) => s.live);
    const label = r.options ? variationLabel(r.options, r.option_order) : '';
    out.set(`${r.product_id}:${r.variant_id ?? ''}`, {
      productId: r.product_id,
      variantId: r.variant_id,
      name: [r.name, label].filter(Boolean).join(' – '),
      barcode: r.barcode,
      price: r.price,
      retired: live.length === 0,
      shops: live.map((s) => ({ name: s.name, price: s.price })),
    });
  }
  return out;
}

/** The products a device's price rows are linked to. */
export function linkedProducts(
  rows: { product_id: string | null; variant_id: string | null }[],
  executor: Executor = db,
) {
  const pairs = new Map(
    rows
      .filter((r) => r.product_id)
      .map((r) => [
        `${r.product_id}:${r.variant_id ?? ''}`,
        { productId: r.product_id!, variantId: r.variant_id },
      ]),
  );
  return describe([...pairs.values()], executor);
}

const MAX_RESULTS = 20;

/**
 * Live products matching a name (every word, in any order) or a barcode: the main one, an extra one,
 * or a variation's. A product several shops stock is one result; two different products carrying the
 * same barcode are two. An exact barcode comes first.
 */
export async function searchPriceProducts(
  query: string,
): Promise<(PriceProduct & { exact: boolean })[]> {
  const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const words = query.split(/\s+/).filter(Boolean).slice(0, 8).map(like);
  const { rows } = await sql<{ product_id: string; variant_id: string | null; exact: boolean }>`
    with items as (
      select p.id as product_id, v.id as variant_id,
             coalesce(p.master_product_id, p.id) as same, v.options,
             concat_ws(' ', p.name, v.name,
               (select string_agg(o.value, ' ') from jsonb_each_text(v.options) o)) as name,
             array_remove(array[case when v.id is null then p.barcode else v.barcode end], null)
               || coalesce((select array_agg(b.barcode) from product_barcodes b
                             where b.product_id = p.id and b.variant_id is not distinct from v.id), '{}')
               as barcodes,
             s.is_fulfilment_hub
        from products p
        join shops s on s.id = p.shop_id
        left join product_variants v
          on p.has_variants and v.product_id = p.id and v.is_active and v.removed_at is null
       where p.is_active and (not p.has_variants or v.id is not null)
    ), hits as (
      select *, exists (select 1 from unnest(barcodes) b where lower(b) = lower(${query})) as exact
        from items
       where name ilike all (${words}::text[])
          or exists (select 1 from unnest(barcodes) b where b ilike ${like(query)})
    ), one_each as (
      select distinct on (same, options) * from hits order by same, options, exact desc, is_fulfilment_hub desc
    )
    select product_id, variant_id, exact from one_each
     order by exact desc, (name ilike ${like(query).slice(1)}) desc, name, product_id
     limit ${MAX_RESULTS}`.execute(db);
  const found = await describe(
    rows.map((r) => ({ productId: r.product_id, variantId: r.variant_id })),
    db,
  );
  return rows.flatMap((r) => {
    const product = found.get(`${r.product_id}:${r.variant_id ?? ''}`);
    return product ? [{ ...product, exact: r.exact }] : [];
  });
}

/** Checks a link before it is saved, and gives the price it stands for (null = the product has none). */
export async function sellingPrice(
  productId: string,
  variantId: string | null,
  executor: Executor,
): Promise<{ name: string; price: number | null } | { error: string }> {
  const product = await executor
    .selectFrom('products')
    .select(['name', 'has_variants'])
    .where('id', '=', productId)
    .executeTakeFirst();
  if (!product) return { error: 'One of those products no longer exists. Pick it again.' };
  if (variantId) {
    const variant = await executor
      .selectFrom('product_variants')
      .select('id')
      .where('id', '=', variantId)
      .where('product_id', '=', productId)
      .executeTakeFirst();
    if (!variant) return { error: `That variation of ${product.name} no longer exists.` };
  }
  const { rows } = await sql<{ price: number | null }>`
    select linked_selling_price(${productId}::uuid, ${variantId}::uuid)::int as price`.execute(
    executor,
  );
  return { name: product.name, price: rows[0]?.price ?? null };
}

/** The repairs whose price follows this product, in any shop's copy of it. */
export async function repairsPricedBy(productId: string) {
  const { rows } = await sql<{
    device: string;
    repair: string;
    sub_type: string | null;
    options: Options | null;
  }>`
    select d.name as device, rt.name as repair, st.name as sub_type, w.options
      from products me
      join products l on l.id = me.id or l.master_product_id = me.master_product_id
      join device_repair_prices p on p.product_id = l.id
      join devices d on d.id = p.device_id
      join repair_types rt on rt.id = p.repair_type_id
      left join repair_sub_types st on st.id = p.sub_type_id
      left join product_variants w on w.id = p.variant_id
     where me.id = ${productId}::uuid
     order by d.name, rt.name, st.sort_order`.execute(db);
  return rows.map((r) => ({
    label: `${r.device}, ${r.repair}${r.sub_type ? ` (${r.sub_type})` : ''}`,
    /** The variation it follows; null for the product itself. */
    options: r.options,
  }));
}
