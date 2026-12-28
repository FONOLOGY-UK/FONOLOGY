import type { AdminProduct } from '@/lib/data/types';

/**
 * The Inventory screen's supplier filter. A product counts as a supplier's when it, or any of its
 * variations, names them. The Stock Take sheet applies the same rule on the server
 * (apps/api/src/lib/stockTake.ts), so the paper lists what the screen does: change both together.
 */
export type SupplierFilter =
  { kind: 'all' } | { kind: 'none' } | { kind: 'local' } | { kind: 'name'; name: string };

export const ALL_SUPPLIERS: SupplierFilter = { kind: 'all' };

/** Bought in over the counter with a buy-in form, so there is no supplier to name. */
export const isLocalBuyIn = (p: AdminProduct) => p.localBuying && !!p.buyInForm;

export function matchesSupplier(p: AdminProduct, filter: SupplierFilter): boolean {
  const variations = p.variationSuppliers ?? [];
  switch (filter.kind) {
    case 'all':
      return true;
    case 'local':
      return isLocalBuyIn(p);
    case 'none':
      return !p.supplier && !isLocalBuyIn(p) && variations.length === 0;
    case 'name':
      return p.supplier === filter.name || variations.includes(filter.name);
  }
}

/** Every supplier these products name, A to Z. */
export function supplierNames(products: AdminProduct[]): string[] {
  const names = new Set<string>();
  for (const p of products) {
    if (p.supplier) names.add(p.supplier);
    for (const name of p.variationSuppliers ?? []) names.add(name);
  }
  return [...names].sort((a, b) => a.localeCompare(b, 'en-GB', { sensitivity: 'base' }));
}

/** As the value of a `<select>` option, and back. A name is prefixed so none can clash. */
export const supplierValue = (f: SupplierFilter) =>
  f.kind === 'name' ? `name:${f.name}` : f.kind === 'all' ? '' : f.kind;

export function supplierFromValue(value: string): SupplierFilter {
  if (value.startsWith('name:')) return { kind: 'name', name: value.slice(5) };
  return value === 'none' || value === 'local' ? { kind: value } : ALL_SUPPLIERS;
}

export function supplierLabel(f: SupplierFilter): string {
  if (f.kind === 'name') return f.name;
  return { all: 'All suppliers', none: 'No supplier set', local: 'Local buy-in' }[f.kind];
}
