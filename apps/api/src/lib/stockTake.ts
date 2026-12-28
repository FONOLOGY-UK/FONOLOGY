import { db } from './db.js';
import { compareKeys, sortKey, variationLabel, type Options, type TypeRow } from './variations.js';

/**
 * What goes on a Stock Take sheet: one line per thing that can be counted on the shelf. That is a
 * product, or each of its variations when it has them. Retired products are left out; Unreviewed
 * ones are in, because they are on sale.
 *
 * Reads only. Printing a sheet never changes a count.
 */

/** Which supplier's stock: everything, one by name, none set, or bought in locally. */
export type SupplierChoice =
  { kind: 'all' } | { kind: 'none' } | { kind: 'local' } | { kind: 'name'; name: string };

export interface StockTakeLine {
  name: string;
  barcode: string | null;
  imei: string | null;
  stockQty: number;
  pricePence: number;
}

export interface StockTakeSection {
  /** "Mobiles › iPhone" */
  category: string;
  lines: StockTakeLine[];
}

const byName = new Intl.Collator('en-GB', { numeric: true, sensitivity: 'base' });

interface CategoryRow {
  id: string;
  label: string;
  parent_id: string | null;
}

/** Every category with its full path, in the order a person reads the tree: A to Z at each level. */
function readingOrder(categories: CategoryRow[]): Map<string, { position: number; path: string }> {
  const children = new Map<string | null, CategoryRow[]>();
  for (const c of categories) {
    children.set(c.parent_id, [...(children.get(c.parent_id) ?? []), c]);
  }
  const order = new Map<string, { position: number; path: string }>();
  const walk = (parent: string | null, trail: string[]) => {
    const level = (children.get(parent) ?? []).sort((a, b) => byName.compare(a.label, b.label));
    for (const c of level) {
      const path = [...trail, c.label];
      order.set(c.id, { position: order.size, path: path.join(' › ') });
      walk(c.id, path);
    }
  };
  walk(null, []);
  return order;
}

/** A category and everything under it, however deep. */
function branchOf(categories: CategoryRow[], id: string): Set<string> {
  const ids = new Set([id]);
  for (let before = 0; before !== ids.size;) {
    before = ids.size;
    for (const c of categories) if (c.parent_id && ids.has(c.parent_id)) ids.add(c.id);
  }
  return ids;
}

function groupBy<T, K>(rows: T[], key: (row: T) => K): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const row of rows) {
    const list = map.get(key(row));
    if (list) list.push(row);
    else map.set(key(row), [row]);
  }
  return map;
}

export async function loadStockTake(
  shopId: string,
  filter: { categoryId: string | null; supplier: SupplierChoice },
): Promise<{ sections: StockTakeSection[]; categoryPath: string | null }> {
  const categories = await db
    .selectFrom('categories')
    .select(['id', 'label', 'parent_id'])
    .execute();
  const order = readingOrder(categories);
  const branch = filter.categoryId ? branchOf(categories, filter.categoryId) : null;

  const [products, variations] = await Promise.all([
    db
      .selectFrom('products as p')
      .leftJoin('suppliers as s', 's.id', 'p.supplier_id')
      .select([
        'p.id',
        'p.name',
        'p.barcode',
        'p.imei',
        'p.stock_qty',
        'p.price',
        'p.category_id',
        'p.has_variants',
        'p.buy_in_form_path',
        's.name as supplier',
      ])
      .where('p.shop_id', '=', shopId)
      .where('p.is_active', '=', true)
      .execute(),
    db
      .selectFrom('product_variants as v')
      .innerJoin('products as p', 'p.id', 'v.product_id')
      .leftJoin('suppliers as s', 's.id', 'v.supplier_id')
      .select([
        'v.id',
        'v.product_id',
        'v.options',
        'v.barcode',
        'v.imei',
        'v.stock_qty',
        'v.price',
        's.name as supplier',
      ])
      .where('p.shop_id', '=', shopId)
      .where('p.is_active', '=', true)
      .where('p.has_variants', '=', true)
      .where('v.removed_at', 'is', null)
      .execute(),
  ]);
  const variationsOf = groupBy(variations, (v) => v.product_id);

  // The same rule as the Inventory screen's supplier filter: a product counts as a supplier's if it,
  // or any of its variations, names them. Then every line of that product is printed.
  const wanted = filter.supplier;
  const matches = (p: (typeof products)[number]): boolean => {
    if (branch && !(p.category_id && branch.has(p.category_id))) return false;
    const own = (variationsOf.get(p.id) ?? []).map((v) => v.supplier).filter(Boolean);
    const localBuyIn = p.supplier === null && p.buy_in_form_path !== null;
    switch (wanted.kind) {
      case 'all':
        return true;
      case 'local':
        return localBuyIn;
      case 'none':
        return p.supplier === null && !localBuyIn && own.length === 0;
      case 'name':
        return p.supplier === wanted.name || own.includes(wanted.name);
    }
  };
  const chosen = products.filter(matches);

  const withVariations = chosen.filter((p) => p.has_variants).map((p) => p.id);
  const types = withVariations.length
    ? await db
        .selectFrom('product_variant_types')
        .select(['id', 'product_id', 'name', 'position'])
        .where('product_id', 'in', withVariations)
        .orderBy('position')
        .orderBy('created_at')
        .execute()
    : [];
  const values = types.length
    ? await db
        .selectFrom('product_variant_values')
        .select(['id', 'type_id', 'value', 'position', 'swatch_hex'])
        .where(
          'type_id',
          'in',
          types.map((t) => t.id),
        )
        .orderBy('position')
        .orderBy('created_at')
        .execute()
    : [];
  const valuesOf = groupBy(values, (v) => v.type_id);
  const typesOf = groupBy(
    types.map((t) => ({ ...t, values: valuesOf.get(t.id) ?? [] })),
    (t) => t.product_id,
  );

  const linesFor = (p: (typeof products)[number]): StockTakeLine[] => {
    if (!p.has_variants) {
      return [
        {
          name: p.name,
          barcode: p.barcode,
          imei: p.imei,
          stockQty: p.stock_qty,
          pricePence: p.price,
        },
      ];
    }
    const productTypes: TypeRow[] = typesOf.get(p.id) ?? [];
    const typeOrder = productTypes.map((t) => t.name);
    return (variationsOf.get(p.id) ?? [])
      .map((v) => ({ v, key: sortKey(v.options as Options, productTypes) }))
      .sort((a, b) => compareKeys(a.key, b.key))
      .map(({ v }) => ({
        name: [p.name, variationLabel(v.options as Options, typeOrder)].filter(Boolean).join(' – '),
        barcode: v.barcode,
        imei: v.imei,
        stockQty: v.stock_qty,
        pricePence: v.price,
      }));
  };

  const sections = [...groupBy(chosen, (p) => p.category_id)]
    .map(([id, rows]) => {
      const place = id ? order.get(id) : undefined;
      return {
        position: place?.position ?? Number.MAX_SAFE_INTEGER,
        category: place?.path ?? 'No category',
        lines: rows.sort((a, b) => byName.compare(a.name, b.name)).flatMap(linesFor),
      };
    })
    .filter((section) => section.lines.length > 0)
    .sort((a, b) => a.position - b.position)
    .map(({ category, lines }) => ({ category, lines }));

  return {
    sections,
    categoryPath: filter.categoryId ? (order.get(filter.categoryId)?.path ?? null) : null,
  };
}
