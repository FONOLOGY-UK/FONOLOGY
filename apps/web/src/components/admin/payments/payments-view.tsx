'use client';

import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { FileDown, Printer } from 'lucide-react';
import { useAnalytics, useTransactionsPage } from '@/lib/data/hooks';
import type { Tender, Transaction } from '@/lib/data/types';
import { TENDERS, formatGBP, revenueStreamLabel, tenderLabel } from '@/lib/data/types';
import { formatDateTime } from '@/lib/dates';
import { downloadCsv } from '@/lib/export';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { HBarList } from '@/components/admin/charts/hbar-list';
import { DataTable } from '@/components/admin/data-table';
import { PageHeader } from '@/components/admin/page-header';
import { RangePicker, useAnalyticsRange } from '@/components/admin/range-picker';
import { StatusChip } from '@/components/admin/status-chip';
import {
  PrintReportHeader,
  PrintReportFooter,
  PrintReportTable,
} from '@/components/admin/reports/print-report';
import { cn } from '@/lib/utils';
import { useTillShop } from '@/components/pos/use-till-shop';

/**
 * Payments (item 7): the settled ledger, tagged by tender (Cash / POS 1 /
 * POS 2 / Online transfer / Stripe), plus the Payment Methods Report for a
 * date range. CSV export is a real client-side download; PDF goes through
 * the print dialog (browser Save as PDF).
 */
const PAGE_SIZE = 25;

export function PaymentsView() {
  const { shop: tillShop } = useTillShop();
  const range = useAnalyticsRange();
  const analytics = useAnalytics(range.query);

  const [tenderFilter, setTenderFilter] = useState<Exclude<Tender, 'stripe'> | 'all'>('all');
  // The ledger can run to thousands of rows, so the server sends one page at a time and does the
  // searching and filtering; the money in/out/net above the table is the server's, for the whole
  // filtered list.
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search.trim());
  const [pageIndex, setPageIndex] = useState(0);
  const transactions = useTransactionsPage({
    ...range.query,
    tender: tenderFilter === 'all' ? undefined : tenderFilter,
    search: deferredSearch || undefined,
    limit: PAGE_SIZE,
    offset: pageIndex * PAGE_SIZE,
  });
  // A new range or method starts again from the first page.
  useEffect(() => setPageIndex(0), [range.query.from, range.query.to, tenderFilter]);

  const byTender = analytics.data?.byTender ?? [];

  const exportCsv = () => {
    downloadCsv(
      `fonology-payment-methods-${range.query.from}-to-${range.query.to}.csv`,
      ['Payment method', 'Payments', 'Total (GBP)'],
      byTender.map((t) => [tenderLabel(t.tender), t.count, (t.total / 100).toFixed(2)]),
    );
  };

  const columns = useMemo<ColumnDef<Transaction>[]>(
    () => [
      {
        accessorKey: 'at',
        header: 'When',
        cell: ({ getValue }) => (
          <span className="text-muted tabular">{formatDateTime(getValue<string>())}</span>
        ),
      },
      {
        accessorKey: 'reference',
        header: 'Ref',
        cell: ({ getValue }) => <span className="tabular font-bold">{getValue<string>()}</span>,
      },
      {
        accessorKey: 'description',
        header: 'Description',
        cell: ({ getValue }) => (
          <span className="block max-w-[240px] truncate">{getValue<string>()}</span>
        ),
      },
      {
        accessorKey: 'stream',
        header: 'Stream',
        cell: ({ row }) => (
          <StatusChip tone={row.original.stream === 'repair' ? 'accent' : 'neutral'}>
            {revenueStreamLabel(row.original.stream)}
          </StatusChip>
        ),
      },
      {
        accessorKey: 'tender',
        header: 'Method',
        cell: ({ row }) => <span className="text-muted">{tenderLabel(row.original.tender)}</span>,
      },
      {
        accessorKey: 'amount',
        header: 'Amount',
        cell: ({ getValue }) => {
          const amount = getValue<number>();
          return (
            <span className={cn('tabular font-bold', amount < 0 ? 'text-red-deep' : 'text-ink')}>
              {amount < 0 ? '−' : ''}
              {formatGBP(Math.abs(amount))}
            </span>
          );
        },
      },
    ],
    [],
  );

  return (
    <div>
      <PageHeader
        eyebrow="Money"
        title="Payments"
        actionsAlign="start"
        actions={<RangePicker {...range} />}
      />

      {/* Payment methods report */}
      <section className="print-area border-line bg-card mb-4 rounded-lg border p-4">
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3 print:hidden">
          <div>
            <h2 className="font-display text-ink text-sm font-extrabold uppercase tracking-[0.06em]">
              Payment methods report
            </h2>
            <p className="text-muted tabular text-xs">
              {range.query.from} → {range.query.to}
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={exportCsv}
              disabled={byTender.length === 0}
            >
              <FileDown aria-hidden="true" />
              CSV for Excel
            </Button>
            <Button variant="outline" size="sm" onClick={() => window.print()}>
              <Printer aria-hidden="true" />
              Print / PDF
            </Button>
          </div>
        </div>

        {/* On-screen: the bar chart, unchanged. Round 5 #19's branded output
            below is print-only (hidden print:block) — a bar chart's CSS
            widths don't hold up as a formal document the way a table does,
            so print gets its own structured, shaded table instead of a
            reproduction of the same bars. */}
        <div className="print:hidden">
          {analytics.isPending ? (
            <Skeleton className="h-[160px] w-full" />
          ) : (
            <HBarList
              items={byTender
                .filter((t) => t.count > 0)
                .map((t) => ({
                  key: t.tender,
                  label: tenderLabel(t.tender),
                  sub: `${t.count} payments`,
                  value: t.total,
                }))}
              formatValue={(v) => formatGBP(v)}
            />
          )}
        </div>

        <div className="hidden print:block">
          <PrintReportHeader
            title="Payment methods report"
            subtitle="Settled payments by tender"
            from={range.query.from}
            to={range.query.to}
          />
          <PrintReportTable
            title="Payment methods"
            headers={['Method', 'Payments', 'Total']}
            rows={byTender
              .filter((t) => t.count > 0)
              .map((t) => [tenderLabel(t.tender), `${t.count}`, formatGBP(t.total)])}
          />
          <PrintReportFooter note="Figures are settled payments only." />
        </div>
      </section>

      <DataTable
        data={transactions.data?.items}
        server={{
          total: transactions.data?.total ?? 0,
          pageIndex,
          onPageChange: setPageIndex,
        }}
        search={search}
        onSearchChange={setSearch}
        columns={columns}
        isLoading={transactions.isPending}
        isError={transactions.isError}
        errorMessage="The payments ledger didn’t load."
        onRetry={() => transactions.refetch()}
        searchPlaceholder="Search ref or description…"
        pageSize={PAGE_SIZE}
        empty={{
          title: 'No payments in this range',
          description: 'Widen the date range, or take some money.',
        }}
        toolbar={
          <div
            className="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Payment method filter"
          >
            <TenderChip active={tenderFilter === 'all'} onClick={() => setTenderFilter('all')}>
              All
            </TenderChip>
            {TENDERS.filter((t) => t !== 'stripe')
              .filter((t) => t !== 'pos2' || tillShop?.hasCardMachine2 !== false)
              .map((tender) => (
                <TenderChip
                  key={tender}
                  active={tenderFilter === tender}
                  onClick={() => setTenderFilter(tender)}
                >
                  {tenderLabel(tender)}
                </TenderChip>
              ))}
            {transactions.data ? (
              <span className="text-muted tabular ml-2 text-xs">
                In {formatGBP(transactions.data.totals.in)} · out{' '}
                {formatGBP(transactions.data.totals.out)} · net{' '}
                {formatGBP(transactions.data.totals.net)} ({transactions.data.totals.count})
              </span>
            ) : null}
          </div>
        }
      />
    </div>
  );
}

function TenderChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'rounded-md px-2.5 py-1.5 text-xs font-bold transition-colors duration-150',
        active ? 'bg-ink text-bone' : 'bg-paper-2 text-muted hover:text-ink',
      )}
    >
      {children}
    </button>
  );
}
