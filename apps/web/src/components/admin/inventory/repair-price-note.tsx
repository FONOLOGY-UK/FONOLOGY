'use client';

import { Wrench } from 'lucide-react';
import { useRepairPriceLinks } from '@/lib/data/hooks';

const sameOptions = (a: Record<string, string>, b: Record<string, string>) => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/**
 * Beside a selling price: the repairs that charge it (Dec 2026 #12), because changing it changes
 * them on the website too. Nothing at all for a product no repair is linked to.
 *
 * `variations` narrows it to the repairs following those variations; leave it out for the product's
 * own price, or a whole product's.
 */
export function RepairPriceNote({
  productId,
  variations,
}: {
  productId: string;
  variations?: Record<string, string>[];
}) {
  const { data } = useRepairPriceLinks(productId);
  const links = (data ?? []).filter(
    (l) => !variations || (l.options && variations.some((v) => sameOptions(v, l.options!))),
  );
  if (links.length === 0) return null;
  const more = links.length - 3;
  return (
    <p className="border-line bg-paper-2/40 text-ink rounded-ui flex items-start gap-2 border px-3 py-2 text-xs">
      <Wrench className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>
        This selling price is also the repair price for{' '}
        <strong>
          {links
            .slice(0, 3)
            .map((l) => l.label)
            .join('; ')}
          {more > 0 ? ` and ${more} more` : ''}
        </strong>
        . Changing it changes what customers pay for {links.length === 1 ? 'that repair' : 'those'},
        on the website too. If two shops sell it, the higher price is used.
      </span>
    </p>
  );
}
