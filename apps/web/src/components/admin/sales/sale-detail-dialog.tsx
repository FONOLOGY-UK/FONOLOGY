'use client';

import { useCounterSale } from '@/lib/data/hooks';
import { tenderLabel, type CounterSaleDetail } from '@/lib/data/types';
import { formatDateTime } from '@/lib/dates';
import { can } from '@/lib/permissions.config';
import { useAllShopsViewOnly } from '@/lib/stores/shop.store';
import {
  Chip,
  CostText,
  Facts,
  ProfitText,
  SectionTitle,
  SumRow,
  pounds,
  useShowCosts,
} from '@/components/admin/report-bits';
import { useStaffPermissions, useStaffRole } from '@/components/shared/can';
import { PrintButton } from '@/components/shared/print-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

/** Counter Sales → Details: the items, what they cost, what they sold for, and the profit. */
export function SaleDetailDialog({
  sale,
  onClose,
}: {
  sale: { id: string; reference: string } | null;
  onClose: () => void;
}) {
  const { data, isError, refetch } = useCounterSale(sale?.id ?? null);
  return (
    <Dialog open={sale !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[min(820px,94vw)]">
        <DialogHeader>
          <DialogTitle>{data?.refundReference ?? sale?.reference}</DialogTitle>
          <DialogDescription>
            {data
              ? `${data.kind === 'refund' ? `Refund on ${data.reference}. ` : ''}${formatDateTime(data.at)}`
              : 'Sale details'}
          </DialogDescription>
        </DialogHeader>
        {isError ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-ink text-sm font-semibold">This sale didn’t load.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          </div>
        ) : data ? (
          <SaleBody sale={data} />
        ) : (
          <Skeleton className="h-48 w-full" />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SaleBody({ sale }: { sale: CounterSaleDetail }) {
  const showCosts = useShowCosts();
  const refund = sale.kind === 'refund';
  // A refund's own lines carry no cost: what comes back is on the restock line below.
  const lineCosts = showCosts && !refund;

  return (
    <div className="grid gap-5">
      <Facts
        items={[
          [refund ? 'Refunded by' : 'Sold by', sale.staffName],
          ['Shop', sale.shopName],
          [
            refund ? 'Money returned by' : 'Paid by',
            sale.payments.length > 0
              ? sale.payments
                  .map((p) =>
                    sale.payments.length > 1
                      ? `${tenderLabel(p.tender)} ${pounds(p.amount)}`
                      : tenderLabel(p.tender),
                  )
                  .join(', ')
              : refund
                ? null
                : 'Nothing to pay',
          ],
          ['Reason', sale.reason],
          ['Reason for selling below cost', sale.belowCostReason],
        ]}
      />

      <section>
        <SectionTitle>{refund ? 'Items returned' : 'Items sold'}</SectionTitle>
        {sale.lines.length === 0 ? (
          <p className="text-muted text-sm">No items were listed on this refund.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] table-fixed text-sm">
              <thead>
                <tr className="text-muted text-left text-xs">
                  <th className="py-2 pr-3 font-semibold">Item</th>
                  <th className="w-12 py-2 text-right font-semibold">Qty</th>
                  <th className="w-24 py-2 text-right font-semibold">Price each</th>
                  {lineCosts ? <th className="w-24 py-2 text-right font-semibold">Cost</th> : null}
                  <th className="w-24 py-2 text-right font-semibold">
                    {refund ? 'Value' : 'Sold for'}
                  </th>
                  {lineCosts ? (
                    <th className="w-24 py-2 text-right font-semibold">Profit</th>
                  ) : null}
                </tr>
              </thead>
              <tbody>
                {sale.lines.map((line, i) => (
                  <tr key={i} className="border-line border-t align-top">
                    <td className="break-words py-2 pr-3">
                      {line.name}{' '}
                      {line.restocked === null ? null : (
                        <Chip>{line.restocked ? 'Back in stock' : 'Not put back'}</Chip>
                      )}
                    </td>
                    <td className="tabular py-2 text-right">{line.quantity}</td>
                    <td className="tabular text-muted py-2 text-right">{pounds(line.unitPrice)}</td>
                    {lineCosts ? (
                      <td className="tabular py-2 text-right">
                        <CostText cost={line.cost} missing={line.costMissing} />
                      </td>
                    ) : null}
                    <td className="tabular py-2 text-right">{pounds(line.value)}</td>
                    {lineCosts ? (
                      <td className="tabular py-2 text-right">
                        <ProfitText profit={line.profit} missing={line.costMissing} />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        {!refund && sale.discount > 0 ? (
          <>
            <SumRow label="Items">{pounds(sale.subtotal)}</SumRow>
            <SumRow label="Discount">{pounds(-sale.discount)}</SumRow>
          </>
        ) : null}
        <SumRow label={refund ? 'Money returned' : 'Total sold for'} strong>
          {pounds(refund ? -sale.total : sale.total)}
        </SumRow>
        {showCosts ? (
          <>
            <SumRow label={refund ? 'Cost of the items put back in stock' : 'Total cost'}>
              {pounds(refund ? -sale.cost : sale.cost)}
            </SumRow>
            <SumRow
              label={refund ? 'Effect on profit' : sale.profit < 0 ? 'Loss' : 'Profit'}
              strong
            >
              <ProfitText profit={sale.profit} missing={sale.costMissing} />
            </SumRow>
            {sale.costMissing ? (
              <p className="text-muted mt-1 text-xs">
                The profit can’t be worked out until every item here has a cost.
              </p>
            ) : null}
          </>
        ) : null}
      </section>

      <PrintReceipt sale={sale} />
    </div>
  );
}

/**
 * The same paper the till printed, again. It comes out at the shop picked at the top of the dashboard,
 * and only that shop can print it (the API checks), so with All shops chosen there is nowhere to send it.
 */
function PrintReceipt({ sale }: { sale: CounterSaleDetail }) {
  const role = useStaffRole('employee');
  const permissions = useStaffPermissions();
  const allShops = useAllShopsViewOnly((s) => s.on);
  const refund = sale.kind === 'refund';
  if (!can(role, refund ? 'returns.manage' : 'pos.operate', permissions)) return null;
  if (allShops) {
    return (
      <p className="text-muted text-sm">
        To print this receipt, choose {sale.shopName ?? 'its shop'} at the top of the page first.
      </p>
    );
  }
  return (
    <PrintButton
      kind={refund ? 'refund_receipt' : 'sale_receipt'}
      entityId={sale.id}
      dedupeKey={`past-receipt-${sale.id}`}
      repeatable
      label="Print receipt"
      className="justify-items-start"
    />
  );
}
