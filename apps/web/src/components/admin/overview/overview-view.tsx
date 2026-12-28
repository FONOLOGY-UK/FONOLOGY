'use client';

import Link from 'next/link';
import dynamic from 'next/dynamic';
import { AlertTriangle, ArrowRight, PackageOpen, Wrench } from 'lucide-react';
import {
  useAdminProducts,
  useAnalytics,
  useJobs,
  useLowStockProducts,
  useOrdersPage,
  useUnshippedOrderCount,
} from '@/lib/data/hooks';
import { formatGBP, tenderLabel } from '@/lib/data/types';
import { formatDayRange } from '@/lib/dates';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/shared/empty-state';
import { PageHeader } from '@/components/admin/page-header';
import { RangePicker, useAnalyticsRange } from '@/components/admin/range-picker';
import { StatTile } from '@/components/admin/stat-tile';
import { SoldItemsButton } from './sold-items-dialog';

/**
 * Perf fix (readiness-audit item 6): these three chart components pull in
 * `recharts`, which was making /admin's own route bundle ~8x heavier than
 * the next-largest admin route (110kB vs 13kB) — every visit to the
 * overview page paid for a full charting library before the page could even
 * become interactive, even on the (common) empty-range / still-loading
 * paint. `next/dynamic` moves that cost to its own chunk, fetched only once
 * the page actually needs to render a chart — everywhere below already had
 * an `isLoading` skeleton for the DATA; `loading` here covers the much
 * shorter window where the chart's own JS hasn't arrived yet. `ssr: false`
 * because recharts measures its container via ResizeObserver/getBBox,
 * which don't exist server-side — these were client components already
 * ('use client' at the top of this file), so this changes nothing about
 * what renders, only when its code downloads.
 */
const RevenueChart = dynamic(
  () => import('@/components/admin/charts/revenue-chart').then((m) => m.RevenueChart),
  { ssr: false, loading: () => <Skeleton className="h-[264px] w-full" /> },
);
const HBarList = dynamic(
  () => import('@/components/admin/charts/hbar-list').then((m) => m.HBarList),
  { ssr: false, loading: () => <Skeleton className="h-[264px] w-full" /> },
);
const BusyHeatmap = dynamic(
  () => import('@/components/admin/charts/busy-heatmap').then((m) => m.BusyHeatmap),
  { ssr: false, loading: () => <Skeleton className="h-[200px] w-full" /> },
);

/** Monday = 0 … Sunday = 6, the numbering the heat map uses. */
function weekdayIndex(day: string): number {
  return (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
}

/**
 * Overview — the Analytics module (item 7). One glance answers: how's the
 * money, what needs my hands today, when are we busiest, what sells.
 */
export function OverviewView() {
  const range = useAnalyticsRange();
  const analytics = useAnalytics(range.query);
  const { data: jobs } = useJobs();
  const { data: products } = useAdminProducts();
  const { data: lowStockProducts } = useLowStockProducts();
  const { data: unshippedOrders } = useUnshippedOrderCount();
  const { data: rangeOrders } = useOrdersPage({
    limit: 1,
    offset: 0,
    status: ['paid', 'ready', 'shipped', 'collected'],
    from: range.query.from,
    to: range.query.to,
  });

  const summary = analytics.data;
  const isLoading = analytics.isPending;

  const newJobs = jobs?.filter((j) => j.status === 'new').length ?? 0;
  const benchJobs = jobs?.filter((j) => j.status === 'in_progress').length ?? 0;
  const lowStock = lowStockProducts ?? [];
  // isActive !== false, not === true — the field is optional, same convention isRetired() uses in inventory-view.tsx.
  // Retired products were leaking into this count before (BUG-04) the same
  // way they were leaking into "low on stock" above.
  const outOfStock = products?.filter((p) => p.isActive !== false && p.stockQty === 0).length ?? 0;

  const revenueDelta =
    summary && summary.prevRevenue > 0
      ? (summary.revenue - summary.prevRevenue) / summary.prevRevenue
      : null;
  const profitDelta =
    summary && summary.prevProfit > 0
      ? (summary.profit - summary.prevProfit) / summary.prevProfit
      : null;

  // Repairs sit among the categories, biggest first. The figure is the Revenue chart's own.
  const whatSells = summary
    ? [
        ...summary.byCategory.map((c) => ({
          key: c.category as string,
          label: c.label,
          sub: `${c.units} sold`,
          value: c.revenue,
        })),
        ...(summary.repairs.jobs > 0 || summary.repairs.revenue !== 0
          ? [
              {
                key: 'repairs',
                label: 'Repairs',
                sub: `${summary.repairs.jobs} repair${summary.repairs.jobs === 1 ? '' : 's'}`,
                value: summary.repairs.revenue,
              },
            ]
          : []),
      ].sort((a, b) => b.value - a.value)
    : [];

  return (
    <div>
      <PageHeader
        eyebrow="Back of house"
        title="Overview"
        actionsAlign="start"
        actions={
          <div className="flex flex-wrap items-start gap-2">
            <RangePicker {...range} />
            <SoldItemsButton preset={range.preset} query={range.query} />
          </div>
        }
      />

      {analytics.isError ? (
        <div className="border-line bg-card mb-6 flex items-center justify-between gap-4 rounded-lg border p-4">
          <p className="text-ink flex items-center gap-2 text-sm font-semibold">
            <AlertTriangle className="text-red-deep size-4" aria-hidden="true" />
            The analytics didn’t load.
          </p>
          <Button variant="outline" size="sm" onClick={() => analytics.refetch()}>
            Try again
          </Button>
        </div>
      ) : null}

      {/* Needs attention — the workday starts here */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2">
        <AttentionCard
          href="/admin/jobs"
          icon={<Wrench className="size-4" aria-hidden="true" />}
          title={`${newJobs} new job${newJobs === 1 ? '' : 's'} waiting`}
          sub={`${benchJobs} on the bench right now`}
          urgent={newJobs > 0}
        />
        <AttentionCard
          href="/admin/inventory?filter=low"
          icon={<PackageOpen className="size-4" aria-hidden="true" />}
          title={`${lowStock.length} low on stock`}
          sub={
            outOfStock > 0
              ? `${outOfStock} out of stock entirely`
              : 'Thresholds are set per product'
          }
          urgent={lowStock.length > 0}
        />
      </div>

      {/* Headlines */}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        <StatTile
          label="Revenue"
          value={summary ? formatGBP(summary.revenue) : '—'}
          delta={revenueDelta}
          isLoading={isLoading}
        />
        <StatTile
          label="Profit"
          value={summary ? formatGBP(summary.profit) : '—'}
          delta={profitDelta}
          isLoading={isLoading}
        />
        <StatTile
          label="Margin"
          value={summary ? `${Math.round(summary.margin * 100)}%` : '—'}
          sub="of revenue"
          isLoading={isLoading}
        />
        <StatTile
          label="Sales"
          value={summary ? `${summary.sales}` : '—'}
          sub={summary ? `avg ${formatGBP(summary.avgSale)}` : undefined}
          isLoading={isLoading}
        />
        <StatTile
          label="Online orders"
          value={rangeOrders ? `${rangeOrders.total}` : '—'}
          sub={
            unshippedOrders === undefined
              ? undefined
              : `${unshippedOrders} waiting to ship or collect`
          }
          isLoading={!rangeOrders}
        />
      </div>

      {/* Charts */}
      <div className="grid gap-3 xl:grid-cols-[1.7fr_1fr]">
        <ChartCard title="Revenue" sub="Repairs vs shop, over the selected range">
          {isLoading ? (
            <Skeleton className="h-[264px] w-full" />
          ) : summary && summary.sales > 0 ? (
            <RevenueChart points={summary.series} />
          ) : (
            <EmptyState
              title="No sales in this range"
              description="Pick a wider range to see the shape of the business."
            />
          )}
        </ChartCard>

        <ChartCard title="What sells" sub="Shop revenue by category, and repairs">
          {isLoading ? (
            <Skeleton className="h-[264px] w-full" />
          ) : summary && whatSells.length > 0 ? (
            <HBarList items={whatSells} formatValue={(v) => formatGBP(v)} />
          ) : (
            <EmptyState title="Nothing sold in this range" />
          )}
        </ChartCard>

        <ChartCard
          title="Busiest periods this week"
          sub={
            summary
              ? `Sales by hour, ${formatDayRange(summary.busiestWeek.from, summary.busiestWeek.to)}. Starts again every Monday.`
              : 'Sales by hour. Starts again every Monday.'
          }
        >
          {isLoading ? (
            <Skeleton className="h-[200px] w-full" />
          ) : summary && summary.busiest.length > 0 ? (
            <BusyHeatmap cells={summary.busiest} today={weekdayIndex(summary.busiestWeek.to)} />
          ) : (
            <EmptyState title="No sales yet this week" />
          )}
        </ChartCard>

        <ChartCard title="Payment mix" sub="How money arrived in this range">
          {isLoading ? (
            <Skeleton className="h-[200px] w-full" />
          ) : summary ? (
            <HBarList
              items={summary.byTender
                .filter((t) => t.count > 0)
                .map((t) => ({
                  key: t.tender,
                  label: tenderLabel(t.tender),
                  sub: `${t.count} payments`,
                  value: t.total,
                }))}
              formatValue={(v) => formatGBP(v)}
            />
          ) : null}
        </ChartCard>
      </div>
    </div>
  );
}

function ChartCard({
  title,
  sub,
  children,
}: {
  title: string;
  sub: string;
  children: React.ReactNode;
}) {
  return (
    <section className="border-line bg-card rounded-lg border p-4">
      <header className="mb-4">
        <h2 className="font-display text-ink text-sm font-extrabold uppercase tracking-[0.06em]">
          {title}
        </h2>
        <p className="text-muted text-xs">{sub}</p>
      </header>
      {children}
    </section>
  );
}

function AttentionCard({
  href,
  icon,
  title,
  sub,
  urgent,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  sub: string;
  urgent: boolean;
}) {
  return (
    <Link
      href={href}
      className="border-line bg-card hover:border-line-strong group flex items-center justify-between gap-3 rounded-lg border p-3.5 transition-colors duration-150"
    >
      <div className="flex items-center gap-3">
        <span
          className={`flex size-9 items-center justify-center rounded-md ${urgent ? 'bg-red-tint text-red-deep' : 'bg-paper-2 text-muted'}`}
        >
          {icon}
        </span>
        <div>
          <p className="text-ink text-sm font-bold">{title}</p>
          <p className="text-muted text-xs">{sub}</p>
        </div>
      </div>
      <ArrowRight
        className="text-muted group-hover:text-red size-4 transition-colors duration-150"
        aria-hidden="true"
      />
    </Link>
  );
}
