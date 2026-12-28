'use client';

import { formatGBP } from '@/lib/data/types';
import { can } from '@/lib/permissions.config';
import { useStaffPermissions, useStaffRole } from '@/components/shared/can';
import { cn } from '@/lib/utils';

/** Shared by the Sold items pop-up and the sale and repair Details pop-ups. */

/** Whether this person may see cost and profit. The API sends 0 for both to anyone who may not. */
export function useShowCosts(): boolean {
  return can(useStaffRole('employee'), 'costs.view', useStaffPermissions());
}

/** Every figure in these tables shows its pennies, so the columns line up. */
export function pounds(pence: number): string {
  return formatGBP(pence, { alwaysShowPennies: true });
}

/** A cost, or a plain note when nobody ever filled it in. */
export function CostText({ cost, missing }: { cost: number; missing?: boolean }) {
  return missing ? (
    <span className="text-red-deep font-semibold">Cost missing</span>
  ) : (
    <span className="text-muted">{pounds(cost)}</span>
  );
}

/** Profit, or a loss in red. A missing cost would make any figure here wrong, so it shows none. */
export function ProfitText({ profit, missing }: { profit: number; missing?: boolean }) {
  if (missing) return <span className="text-muted">Not known</span>;
  return (
    <span className={cn('font-semibold', profit < 0 ? 'text-red-deep' : 'text-ink')}>
      {pounds(profit)}
    </span>
  );
}

export function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="bg-paper-2 text-muted inline-block rounded-full px-2 py-0.5 text-xs font-semibold">
      {children}
    </span>
  );
}

export function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="font-display text-ink mb-2 text-sm font-extrabold uppercase tracking-[0.06em]">
      {children}
    </h3>
  );
}

/** Label and value pairs, two to a row. Pairs with nothing to say are left out. */
export function Facts({ items }: { items: [label: string, value: React.ReactNode][] }) {
  return (
    <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      {items
        .filter(([, value]) => value !== null && value !== '' && value !== undefined)
        .map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-muted text-xs font-semibold">{label}</dt>
            <dd className="text-ink whitespace-pre-line break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** One line of a sum: label on the left, money on the right. */
export function SumRow({
  label,
  children,
  strong,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  strong?: boolean;
}) {
  return (
    <div
      className={cn(
        'tabular flex items-baseline justify-between gap-4 border-t py-2 text-sm',
        strong ? 'border-line-strong font-bold' : 'border-line',
      )}
    >
      <span className="min-w-0 break-words">{label}</span>
      <span className="shrink-0">{children}</span>
    </div>
  );
}
