'use client';

import { useState } from 'react';
import { ShoppingBag } from 'lucide-react';
import { useSoldItems } from '@/lib/data/hooks';
import type { AnalyticsQuery, SoldItems } from '@/lib/data/types';
import { formatDateTime, formatDayRange } from '@/lib/dates';
import { RangePicker, useLocalRange, type RangePreset } from '@/components/admin/range-picker';
import {
  Chip,
  CostText,
  ProfitText,
  SectionTitle,
  pounds,
  useShowCosts,
} from '@/components/admin/report-bits';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/shared/empty-state';
import { cn } from '@/lib/utils';
import { RepairDetailDialog } from './repair-detail-dialog';

const KIND_LABEL = { sale: null, online: 'Online', return: 'Refund' } as const;
/** A year of trading is thousands of lines: the rest are one press away, and always in the totals. */
const FIRST_ROWS = 100;

type Figures = { value: number; cost: number; profit: number; costMissing?: number };
type Order = NonNullable<SoldItems['orders']>[number];

/** Shop time, "14:32". */
function timeOf(at: string): string {
  return new Date(at).toLocaleTimeString('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "Sold items" beside the Overview's date filter. Opens on the page's dates, then keeps its own. */
export function SoldItemsButton(initial: { preset: RangePreset; query: AnalyticsQuery }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ShoppingBag aria-hidden="true" />
        Sold items
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[min(980px,96vw)] content-start sm:p-6">
          <SoldItemsContent preset={initial.preset} query={initial.query} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Mounted each time the pop-up opens, which is what starts it on the page's dates. */
function SoldItemsContent(initial: { preset: RangePreset; query: AnalyticsQuery }) {
  const range = useLocalRange(initial);
  const { from, to } = range.query;
  const { data, isPending, isError, isPlaceholderData, refetch } = useSoldItems(range.query, true);

  return (
    <>
      <DialogHeader>
        <DialogTitle>Sold items</DialogTitle>
        <DialogDescription>
          {formatDayRange(from, to)}. Till sales, online orders and repairs.
        </DialogDescription>
      </DialogHeader>
      <RangePicker {...range} />
      {isError ? (
        <div className="flex items-center justify-between gap-3">
          <p className="text-ink text-sm font-semibold">The sold items didn’t load.</p>
          <Button variant="outline" size="sm" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      ) : isPending ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <div
          aria-busy={isPlaceholderData}
          className={cn('transition-opacity', isPlaceholderData && 'opacity-50')}
        >
          <SoldItemsBody key={`${data.range.from}:${data.range.to}`} data={data} />
        </div>
      )}
    </>
  );
}

function SoldItemsBody({ data }: { data: SoldItems }) {
  const hasShop =
    data.items.length > 0 || !!data.orders?.length || data.extras.some((x) => x.count > 0);
  if (!hasShop && data.repairs.length === 0) {
    return <EmptyState title="Nothing sold" description="No sales or repairs in these dates." />;
  }
  return (
    <div className="grid gap-6">
      <section>
        <SectionTitle>Shop</SectionTitle>
        {hasShop ? <ShopTable data={data} /> : <p className="text-muted text-sm">No items sold.</p>}
      </section>
      <section>
        <SectionTitle>Repairs</SectionTitle>
        {data.repairs.length > 0 ? (
          <RepairsTable data={data} />
        ) : (
          <p className="text-muted text-sm">No repair payments.</p>
        )}
      </section>
    </div>
  );
}

/** Cost, sold for and profit: the last columns of every table here. Costs need `costs.view`. */
function FigureHeads({ money }: { money: string }) {
  const showCosts = useShowCosts();
  return (
    <>
      {showCosts ? <th className="w-[108px] py-2 text-right font-semibold">Cost</th> : null}
      <th className="w-[92px] py-2 text-right font-semibold">{money}</th>
      {showCosts ? <th className="w-[92px] py-2 text-right font-semibold">Profit</th> : null}
    </>
  );
}

function FigureCells({ row, total }: { row: Figures; total?: boolean }) {
  const showCosts = useShowCosts();
  // A total still adds up what is known; the note under the table says what is missing from it.
  const missing = !total && !!row.costMissing;
  return (
    <>
      {showCosts ? (
        <td className="tabular py-2 text-right">
          <CostText cost={row.cost} missing={missing} />
        </td>
      ) : null}
      <td className="tabular py-2 text-right">{pounds(row.value)}</td>
      {showCosts ? (
        <td className="tabular py-2 text-right">
          <ProfitText profit={row.profit} missing={missing} />
        </td>
      ) : null}
    </>
  );
}

function MissingNote({ count, what }: { count: number; what: string }) {
  if (!useShowCosts() || count === 0) return null;
  return (
    <p className="text-muted mt-2 text-xs">
      {what} with no cost filled in: {count}. The real profit is lower than this total.
    </p>
  );
}

function ShowAll({ total, what, onClick }: { total: number; what: string; onClick: () => void }) {
  return (
    <Button variant="outline" size="sm" className="mt-2" onClick={onClick}>
      Show all {total} {what}
    </Button>
  );
}

/** One day lists order by order; a longer range lists item by item. Both end in the same totals. */
function ShopTable({ data }: { data: SoldItems }) {
  const [all, setAll] = useState(false);
  const { orders } = data;
  const count = orders ? orders.length : data.items.length;
  const shown = all ? count : FIRST_ROWS;
  const labelSpan = orders ? 3 : 1;
  const items = data.items.reduce(
    (sum, i) => ({
      units: sum.units + i.units,
      value: sum.value + i.value,
      cost: sum.cost + i.cost,
      profit: sum.profit + i.profit,
    }),
    { units: 0, value: 0, cost: 0, profit: 0 },
  );
  const extra = {
    delivery: (n: number) => `Delivery (${plural(n, 'order')})`,
    discounts: (n: number) => `Discounts (${plural(n, 'sale')})`,
    refunds: (n: number) => `Refunds (${n})`,
    other: () => 'Other',
  };

  return (
    <>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="text-muted text-left text-xs">
            {orders ? (
              <>
                <th className="w-14 py-2 font-semibold">Time</th>
                <th className="w-[150px] py-2 pr-3 font-semibold">Number</th>
              </>
            ) : null}
            <th className="py-2 pr-3 font-semibold">Item</th>
            <th className="w-12 py-2 text-right font-semibold">Qty</th>
            <FigureHeads money="Sold for" />
          </tr>
        </thead>
        {orders ? (
          orders.slice(0, shown).map((order) => <OrderRows key={order.id} order={order} />)
        ) : (
          <tbody>
            {data.items.slice(0, shown).map((item) => (
              <tr key={item.name} className="border-line border-t align-top">
                <td className="break-words py-2 pr-3">{item.name}</td>
                <td className="tabular py-2 text-right">{item.units}</td>
                <FigureCells row={item} />
              </tr>
            ))}
          </tbody>
        )}
        <tbody>
          <tr className="border-line-strong border-t align-top font-semibold">
            <td colSpan={labelSpan} className="py-2 pr-3">
              All items
            </td>
            <td className="tabular py-2 text-right">{items.units}</td>
            <FigureCells row={items} total />
          </tr>
          {data.extras.map((x) => (
            <tr key={x.kind} className="border-line border-t align-top">
              <td colSpan={labelSpan} className="py-2 pr-3">
                {extra[x.kind](x.count)}
              </td>
              <td className="tabular py-2 text-right">{x.units === 0 ? '' : x.units}</td>
              <FigureCells row={x} total />
            </tr>
          ))}
          <tr className="border-line-strong border-t font-bold">
            <td colSpan={labelSpan} className="py-2 pr-3">
              Shop total
            </td>
            <td className="tabular py-2 text-right">{data.shop.units}</td>
            <FigureCells row={data.shop} total />
          </tr>
        </tbody>
      </table>
      {count > shown ? (
        <ShowAll total={count} what={orders ? 'sales' : 'items'} onClick={() => setAll(true)} />
      ) : null}
      <MissingNote count={data.shop.costMissing} what="Items" />
    </>
  );
}

/** One sale, online order or refund: its items, then its own delivery, discount and total. */
function OrderRows({ order }: { order: Order }) {
  const refund = order.kind === 'return';
  const plain = (value: number): Figures => ({ value, cost: 0, profit: value });
  const rows: {
    label: React.ReactNode;
    units: number | null;
    figures: Figures;
    total?: boolean;
  }[] = refund
    ? [
        {
          label:
            order.lines.length === 0 ? (
              <span className="text-muted">No items listed</span>
            ) : (
              order.lines.map((line, i) => (
                <div key={i}>
                  {line.name}
                  {line.units === -1 ? '' : ` × ${-line.units}`}
                </div>
              ))
            ),
          units: order.units === 0 ? null : order.units,
          figures: order,
        },
      ]
    : [
        ...order.lines.map((line) => ({ label: line.name, units: line.units, figures: line })),
        ...(order.delivery > 0
          ? [{ label: 'Delivery', units: null, figures: plain(order.delivery) }]
          : []),
        ...(order.discount > 0
          ? [{ label: 'Discount', units: null, figures: plain(-order.discount) }]
          : []),
      ];
  if (rows.length > 1) {
    const costMissing = order.lines.reduce((n, line) => n + line.costMissing, 0);
    rows.push({
      label: 'Total for this sale',
      units: order.units,
      figures: { ...order, costMissing },
      total: true,
    });
  }

  return (
    <tbody className="border-line border-t">
      {rows.map((row, i) => (
        <tr key={i} className={cn('align-top', row.total && 'font-semibold')}>
          {i === 0 ? (
            <>
              <td rowSpan={rows.length} className="text-muted tabular py-2">
                {timeOf(order.at)}
              </td>
              <td rowSpan={rows.length} className="break-words py-2 pr-3">
                {order.reference}{' '}
                {KIND_LABEL[order.kind] ? <Chip>{KIND_LABEL[order.kind]}</Chip> : null}
              </td>
            </>
          ) : null}
          <td className="break-words py-2 pr-3">{row.label}</td>
          <td className="tabular py-2 text-right">{row.units ?? ''}</td>
          <FigureCells row={row.figures} />
        </tr>
      ))}
    </tbody>
  );
}

function RepairsTable({ data }: { data: SoldItems }) {
  const showCosts = useShowCosts();
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<{ jobId: string; reference: string } | null>(null);
  const oneDay = data.range.from === data.range.to;
  const shown = all ? data.repairs : data.repairs.slice(0, FIRST_ROWS);

  return (
    <>
      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="text-muted text-left text-xs">
            <th className={cn('py-2 font-semibold', oneDay ? 'w-14' : 'w-[108px]')}>
              {oneDay ? 'Time' : 'When'}
            </th>
            <th className="w-[150px] py-2 pr-3 font-semibold">Number</th>
            <th className="py-2 pr-3 font-semibold">Repair</th>
            <FigureHeads money="Paid" />
            <th className="w-[92px] py-2">
              <span className="sr-only">Details</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={`${r.jobId}-${r.kind}`} className="border-line border-t align-top">
              <td className="text-muted tabular py-2">
                {oneDay ? timeOf(r.at) : formatDateTime(r.at)}
              </td>
              <td className="break-words py-2 pr-3">
                {r.reference} {r.kind === 'refund' ? <Chip>Refund</Chip> : null}
                {r.partPaid && r.kind === 'payment' ? <Chip>Part paid</Chip> : null}
              </td>
              <td className="break-words py-2 pr-3">
                {r.device}
                {r.work ? <div className="text-muted text-xs">{r.work}</div> : null}
              </td>
              <FigureCells row={r} />
              <td className="py-1.5 text-right">
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Details of ${r.reference}`}
                  onClick={() => setOpen({ jobId: r.jobId, reference: r.reference })}
                >
                  Details
                </Button>
              </td>
            </tr>
          ))}
          <tr className="border-line-strong border-t font-bold">
            <td colSpan={3} className="py-2 pr-3">
              Repairs total ({plural(data.repair.jobs, 'repair')})
            </td>
            <FigureCells row={data.repair} total />
            <td />
          </tr>
        </tbody>
      </table>
      {data.repairs.length > shown.length ? (
        <ShowAll total={data.repairs.length} what="repairs" onClick={() => setAll(true)} />
      ) : null}
      {showCosts && data.repairs.some((r) => r.partPaid) ? (
        <p className="text-muted mt-2 text-xs">
          Part paid: the cost of the parts comes off the profit when the repair is paid in full.
        </p>
      ) : null}
      <MissingNote count={data.repair.costMissing} what="Parts" />
      <RepairDetailDialog repair={open} onClose={() => setOpen(null)} />
    </>
  );
}
