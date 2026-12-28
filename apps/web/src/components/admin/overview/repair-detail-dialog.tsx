'use client';

import { useRepairDetail } from '@/lib/data/hooks';
import { tenderLabel, type RepairDetail } from '@/lib/data/types';
import { formatDateTime } from '@/lib/dates';
import { JobStatusChip } from '@/components/admin/jobs/job-bits';
import {
  CostText,
  Facts,
  ProfitText,
  SectionTitle,
  SumRow,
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

const PAYMENT_LABEL = {
  deposit: 'Deposit',
  balance: 'Payment',
  refund: 'Refund',
  discount: 'Discount',
} as const;

/** Sold items → Repairs → Details: the device, the work done, the parts and the money. */
export function RepairDetailDialog({
  repair,
  onClose,
}: {
  repair: { jobId: string; reference: string } | null;
  onClose: () => void;
}) {
  const { data, isError, refetch } = useRepairDetail(repair?.jobId ?? null);
  return (
    <Dialog open={repair !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="w-[min(680px,94vw)]">
        <DialogHeader>
          <DialogTitle>{repair?.reference}</DialogTitle>
          <DialogDescription>
            {data ? `Booked in ${formatDateTime(data.at)}` : 'Repair details'}
          </DialogDescription>
        </DialogHeader>
        {isError ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-ink text-sm font-semibold">This repair didn’t load.</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              Try again
            </Button>
          </div>
        ) : data ? (
          <RepairBody repair={data} />
        ) : (
          <Skeleton className="h-48 w-full" />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RepairBody({ repair }: { repair: RepairDetail }) {
  const showCosts = useShowCosts();
  const owed = Math.max(0, repair.price - repair.discount - repair.paid);
  return (
    <div className="grid gap-5">
      <Facts
        items={[
          ['Device', repair.device],
          ['Status', <JobStatusChip key="status" status={repair.status} />],
          [
            'Repair',
            [repair.repairType, repair.partGrade].filter(Boolean).join(' · ') || 'Not recorded',
          ],
          ['Technician', repair.technician],
          ['Fault', repair.fault],
          ['Shop', repair.shopName],
          ['Notes', repair.notes],
        ]}
      />

      <section>
        <SectionTitle>Parts used</SectionTitle>
        {repair.parts.length === 0 ? (
          <p className="text-muted text-sm">No parts were added to this repair.</p>
        ) : (
          repair.parts.map((part, i) => (
            <SumRow
              key={i}
              label={`${part.name}${part.quantity === 1 ? '' : ` × ${part.quantity}`}`}
            >
              {showCosts ? <CostText cost={part.cost} missing={part.costMissing} /> : null}
            </SumRow>
          ))
        )}
      </section>

      <section>
        <SectionTitle>Money</SectionTitle>
        <SumRow label="Repair price">
          {repair.price > 0 ? pounds(repair.price) : 'Not priced yet'}
        </SumRow>
        {repair.payments.map((payment, i) => (
          <SumRow
            key={i}
            label={
              <>
                {PAYMENT_LABEL[payment.kind]}
                <span className="text-muted">
                  {' '}
                  {formatDateTime(payment.at)}
                  {payment.tender ? `, ${tenderLabel(payment.tender)}` : ''}
                  {payment.by ? `, by ${payment.by}` : ''}
                </span>
              </>
            }
          >
            {pounds(payment.amount)}
          </SumRow>
        ))}
        {owed > 0 ? (
          <SumRow label="Still owed" strong>
            {pounds(owed)}
          </SumRow>
        ) : null}
        {showCosts ? (
          <>
            <SumRow label="Cost of parts">{pounds(repair.partsCost)}</SumRow>
            {repair.paidInFull ? (
              <SumRow label={repair.profit < 0 && !repair.costMissing ? 'Loss' : 'Profit'} strong>
                <ProfitText profit={repair.profit} missing={repair.costMissing} />
              </SumRow>
            ) : (
              <p className="text-muted border-line border-t pt-2 text-sm">
                The profit is worked out when the repair is paid in full.
              </p>
            )}
            {repair.costMissing ? (
              <p className="text-muted mt-1 text-xs">
                The profit can’t be worked out until every part here has a cost.
              </p>
            ) : null}
          </>
        ) : null}
      </section>
    </div>
  );
}
