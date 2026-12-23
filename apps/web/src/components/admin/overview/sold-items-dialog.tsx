'use client';

import { useState } from 'react';
import { ShoppingBag } from 'lucide-react';
import { useSoldItems } from '@/lib/data/hooks';
import { formatGBP, type AnalyticsQuery, type SoldItems } from '@/lib/data/types';
import { formatDay } from '@/lib/dates';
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

const KIND_LABEL = { sale: null, online: 'Online', return: 'Return' } as const;

/** Shop time, "14:32". */
function timeOf(at: string): string {
  return new Date(at).toLocaleTimeString('en-GB', {
    timeZone: 'Europe/London',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** "Sold items" beside the Overview's date filter: the same dates and the same shop. */
export function SoldItemsButton({ query }: { query: AnalyticsQuery }) {
  const [open, setOpen] = useState(false);
  const { data, isPending, isError, refetch } = useSoldItems(query, open);
  const dates =
    query.from === query.to
      ? formatDay(query.from)
      : `${formatDay(query.from)} to ${formatDay(query.to)}`;

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        <ShoppingBag aria-hidden="true" />
        Sold items
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="w-[min(760px,94vw)]">
          <DialogHeader>
            <DialogTitle>Sold items</DialogTitle>
            <DialogDescription>{dates}. Till sales and online orders.</DialogDescription>
          </DialogHeader>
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
            <SoldItemsBody data={data} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function SoldItemsBody({ data }: { data: SoldItems }) {
  const hasShop = data.orders ? data.orders.length > 0 : data.items.length > 0;
  const hasRepairs = data.repairJobs > 0 || data.repairTotal !== 0 || !!data.repairs?.length;
  if (!hasShop && !hasRepairs && data.shopTotal === 0) {
    return <EmptyState title="Nothing sold" description="No sales or repairs in these dates." />;
  }

  return (
    <div className="grid gap-5">
      {data.orders ? <OrdersTable data={data} orders={data.orders} /> : <ItemsTable data={data} />}

      {hasRepairs ? (
        <section>
          <h3 className="font-display text-ink mb-2 text-sm font-extrabold uppercase tracking-[0.06em]">
            Repairs
          </h3>
          <table className="w-full table-fixed text-sm">
            <tbody>
              {data.repairs?.map((r) => (
                <tr key={r.id} className="border-line border-t align-top">
                  <td className="text-muted tabular w-16 py-2">{timeOf(r.at)}</td>
                  <td className="break-words py-2 pr-3">
                    {r.reference} {r.amount < 0 ? <Chip>Refund</Chip> : null}
                  </td>
                  <td className="tabular w-28 py-2 text-right">{formatGBP(r.amount)}</td>
                </tr>
              ))}
              <TotalRow
                label={`Repairs total (${data.repairJobs} repair${data.repairJobs === 1 ? '' : 's'})`}
                colSpan={data.repairs ? 2 : 1}
                value={data.repairTotal}
                strong
              />
            </tbody>
          </table>
        </section>
      ) : null}
    </div>
  );
}

function OrdersTable({
  data,
  orders,
}: {
  data: SoldItems;
  orders: NonNullable<SoldItems['orders']>;
}) {
  if (orders.length === 0) return <p className="text-muted text-sm">No items sold.</p>;
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="text-muted text-left text-xs">
          <th className="w-16 py-2 font-semibold">Time</th>
          <th className="w-44 py-2 pr-3 font-semibold">Number</th>
          <th className="py-2 pr-3 font-semibold">Items</th>
          <th className="w-12 py-2 text-right font-semibold">Qty</th>
          <th className="w-24 py-2 text-right font-semibold">Total</th>
        </tr>
      </thead>
      <tbody>
        {orders.map((o) => (
          <tr key={o.id} className="border-line border-t align-top">
            <td className="text-muted tabular py-2">{timeOf(o.at)}</td>
            <td className="break-words py-2 pr-3">
              {o.reference} {KIND_LABEL[o.kind] ? <Chip>{KIND_LABEL[o.kind]}</Chip> : null}
            </td>
            <td className="break-words py-2 pr-3">
              {o.items.length === 0 ? (
                <span className="text-muted">Refund, no items listed</span>
              ) : (
                o.items.map((item, i) => (
                  <div key={i}>
                    {item.name}
                    {Math.abs(item.quantity) !== 1 ? ` × ${Math.abs(item.quantity)}` : ''}
                  </div>
                ))
              )}
            </td>
            <td className="tabular py-2 text-right">{o.units}</td>
            <td className="tabular py-2 text-right">{formatGBP(o.total)}</td>
          </tr>
        ))}
        <tr className="border-line-strong border-t font-bold">
          <td colSpan={3} className="py-2">
            Shop total
          </td>
          <td className="tabular py-2 text-right">{orders.reduce((n, o) => n + o.units, 0)}</td>
          <td className="tabular py-2 text-right">{formatGBP(data.shopTotal)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function ItemsTable({ data }: { data: SoldItems }) {
  if (data.items.length === 0 && data.otherTotal === 0) {
    return <p className="text-muted text-sm">No items sold.</p>;
  }
  return (
    <table className="w-full table-fixed text-sm">
      <thead>
        <tr className="text-muted text-left text-xs">
          <th className="py-2 pr-3 font-semibold">Item</th>
          <th className="w-20 py-2 text-right font-semibold">Sold</th>
          <th className="w-28 py-2 text-right font-semibold">Value</th>
        </tr>
      </thead>
      <tbody>
        {data.items.map((item) => (
          <tr key={item.name} className="border-line border-t align-top">
            <td className="break-words py-2 pr-3">{item.name}</td>
            <td className="tabular py-2 text-right">{item.units}</td>
            <td className="tabular py-2 text-right">{formatGBP(item.value)}</td>
          </tr>
        ))}
        {data.otherTotal !== 0 ? (
          <TotalRow
            label="Delivery, discounts and refunds with no items listed"
            colSpan={2}
            value={data.otherTotal}
          />
        ) : null}
        <tr className="border-line-strong border-t font-bold">
          <td className="py-2">Shop total</td>
          <td className="tabular py-2 text-right">{data.units}</td>
          <td className="tabular py-2 text-right">{formatGBP(data.shopTotal)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function TotalRow({
  label,
  colSpan,
  value,
  strong,
}: {
  label: string;
  colSpan: number;
  value: number;
  strong?: boolean;
}) {
  return (
    <tr className={strong ? 'border-line-strong border-t font-bold' : 'border-line border-t'}>
      <td colSpan={colSpan} className="py-2 pr-3">
        {label}
      </td>
      <td className="tabular w-28 py-2 text-right">{formatGBP(value)}</td>
    </tr>
  );
}

function Chip({ children }: { children: React.ReactNode }) {
  return (
    <span className="bg-paper-2 text-muted inline-block rounded-full px-2 py-0.5 text-xs font-semibold">
      {children}
    </span>
  );
}
