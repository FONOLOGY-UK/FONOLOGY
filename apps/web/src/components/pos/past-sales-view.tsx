'use client';

import { useEffect, useMemo, useState } from 'react';
import type { ColumnDef } from '@tanstack/react-table';
import { usePastSalesPage } from '@/lib/data/hooks';
import { formatGBP, tenderLabel, type PastSale } from '@/lib/data/types';
import { isoDay } from '@/lib/dates';
import { useBarcodeScan } from '@/lib/scanner/use-barcode-scan';
import { DataTable } from '@/components/admin/data-table';
import { PrintButton } from '@/components/shared/print-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 25;
/** The search runs once the typing stops, not on every letter. */
const SEARCH_DELAY_MS = 250;

/**
 * "Past sales": find any old receipt at this shop and print it again.
 *
 * Separate from My day on purpose: that screen is today's figures and nothing else. This one is only for
 * finding a receipt, so it shows what is on the paper and never a cost, a profit or a total for the day.
 */
export function PastSalesView() {
  const [search, setSearch] = useState('');
  const [sentSearch, setSentSearch] = useState('');
  const [date, setDate] = useState('');
  const [pageIndex, setPageIndex] = useState(0);

  const sales = usePastSalesPage({
    date: date || undefined,
    search: sentSearch || undefined,
    limit: PAGE_SIZE,
    offset: pageIndex * PAGE_SIZE,
  });

  useEffect(() => {
    const timer = setTimeout(() => setSentSearch(search.trim()), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search]);

  // The last answer stays on screen while the next one loads. It has to look out of date, or somebody
  // prints a receipt from the old list.
  const searching = sales.isPlaceholderData || search.trim() !== sentSearch;

  const pickDate = (next: string) => {
    setDate(next);
    setPageIndex(0);
  };

  // The receipt's barcode is its number, so scanning an old receipt finds it, whatever day is chosen.
  useBarcodeScan((code) => {
    pickDate('');
    setSearch(code);
  });

  const columns = useMemo<ColumnDef<PastSale>[]>(
    () => [
      {
        id: 'when',
        header: 'When',
        enableSorting: false,
        cell: ({ row }) => <When at={row.original.at} />,
      },
      {
        id: 'reference',
        header: 'Receipt number',
        enableSorting: false,
        cell: ({ row }) => (
          <>
            <span className="tabular text-ink font-bold">{row.original.reference}</span>
            {row.original.kind === 'refund' ? (
              <span className="text-red-deep block text-xs font-semibold">Refund</span>
            ) : null}
          </>
        ),
      },
      {
        id: 'items',
        header: 'Items',
        enableSorting: false,
        cell: ({ row }) => {
          const items = row.original.items
            .map((item) => (item.quantity > 1 ? `${item.quantity} × ${item.name}` : item.name))
            .join(', ');
          return items ? (
            <span className="line-clamp-2 break-words" title={items}>
              {items}
            </span>
          ) : (
            <span className="text-muted">No items listed</span>
          );
        },
      },
      {
        id: 'staff',
        header: 'Staff',
        enableSorting: false,
        cell: ({ row }) => <span className="text-ink-2">{row.original.staffName ?? '—'}</span>,
      },
      {
        id: 'tender',
        header: 'Paid by',
        enableSorting: false,
        cell: ({ row }) => (
          <span className="text-muted">
            {row.original.tenders.length > 0
              ? row.original.tenders.map((tender) => tenderLabel(tender)).join(' + ')
              : 'Nothing to pay'}
          </span>
        ),
      },
      {
        id: 'amount',
        header: 'Amount',
        enableSorting: false,
        cell: ({ row }) => (
          <span
            className={cn(
              'tabular whitespace-nowrap font-bold',
              row.original.total < 0 ? 'text-red-deep' : 'text-ink',
            )}
          >
            {row.original.total < 0 ? '−' : ''}
            {formatGBP(Math.abs(row.original.total), { alwaysShowPennies: true })}
          </span>
        ),
      },
      {
        id: 'print',
        header: '',
        enableSorting: false,
        cell: ({ row }) => (
          <div inert={searching}>
            <PrintButton
              key={row.original.id}
              kind={row.original.kind === 'refund' ? 'refund_receipt' : 'sale_receipt'}
              entityId={row.original.id}
              dedupeKey={`past-receipt-${row.original.id}`}
              repeatable
              label="Print receipt"
              size="sm"
            />
          </div>
        ),
      },
    ],
    [searching],
  );

  return (
    <div>
      <header className="mb-5">
        <p className="text-red text-[11px] font-bold uppercase tracking-[0.18em]">Counter</p>
        <h1 className="font-display text-ink text-2xl font-extrabold uppercase tracking-tight">
          Past sales
        </h1>
        <p className="text-muted text-sm">
          Find a sale from any day and print its receipt again. Search, pick a date, or scan the
          barcode on the old receipt.
        </p>
      </header>

      <DataTable
        data={sales.data?.items}
        columns={columns}
        server={{
          total: sales.data?.total ?? 0,
          pageIndex,
          onPageChange: setPageIndex,
        }}
        pageSize={PAGE_SIZE}
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Receipt number, item, staff or amount"
        toolbar={
          <div className="flex items-center gap-2">
            <Input
              type="date"
              className="h-9 w-auto"
              aria-label="Date of the sale"
              max={isoDay()}
              value={date}
              onChange={(e) => pickDate(e.target.value)}
            />
            {date ? (
              <Button type="button" variant="outline" size="sm" onClick={() => pickDate('')}>
                Any date
              </Button>
            ) : null}
            <span role="status" className="text-muted text-xs">
              {searching ? 'Searching…' : ''}
            </span>
          </div>
        }
        rowClassName={() => (searching ? 'pointer-events-none opacity-40' : undefined)}
        isLoading={sales.isPending}
        isError={sales.isError}
        errorMessage="Past sales didn’t load."
        onRetry={() => sales.refetch()}
        empty={
          date
            ? { title: 'No sales on this day', description: 'Pick another date, or any date.' }
            : { title: 'No sales yet', description: 'Sales rung through the till appear here.' }
        }
      />
    </div>
  );
}

/** The day with its year, because this list goes back further than one. */
function When({ at }: { at: string }) {
  const when = new Date(at);
  return (
    <span className="tabular whitespace-nowrap">
      <span className="text-ink block">
        {when.toLocaleDateString('en-GB', {
          timeZone: 'Europe/London',
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        })}
      </span>
      <span className="text-muted text-xs">
        {when.toLocaleTimeString('en-GB', {
          timeZone: 'Europe/London',
          hour: '2-digit',
          minute: '2-digit',
        })}
      </span>
    </span>
  );
}
