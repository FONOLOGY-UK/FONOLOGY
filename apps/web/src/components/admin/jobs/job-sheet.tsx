'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Printer, X } from 'lucide-react';
import { PrintButton } from '@/components/shared/print-button';
import { useAddJobPart, useJobOutstanding, useJobParts, useRemoveJobPart } from '@/lib/data/hooks';
import type { Job, JobPart, JobStatus } from '@/lib/data/types';
import {
  JOB_PIPELINE,
  formatGBP,
  jobMoveLabel,
  jobStatusLabel,
  nextJobStatuses,
} from '@/lib/data/types';
import { formatDateTime } from '@/lib/dates';
import { can } from '@/lib/permissions.config';
import { tillHref } from '@/lib/till-link';
import { useStaffPermissions, useStaffRole } from '@/components/shared/can';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { cn } from '@/lib/utils';
import { JobLabel } from './job-label';
import { JobTextsPanel } from './job-texts-panel';
import { JobPaymentChip, JobSourceChip, JobStatusChip } from './job-bits';
import { JobPartPicker } from './job-part-picker';

/**
 * Job panel — slides in from the right. The device's whole story: where it is,
 * what's been fitted to it, what's been paid.
 *
 * Moves used to be a row of buttons here that set `status` directly, which
 * skipped every piece of evidence the server requires — no revised quote, no
 * tracking number, no cancellation reason — and went through `updateJob`,
 * which had no endpoint at all. That's fixed by reusing the board's own
 * `JobMoveDialog` (passed down as `onMove`, same signature the board cards
 * use) instead of a second implementation — the sheet triggers the same
 * evidence-gathering dialog, it just doesn't own a second copy of it.
 */
export function JobSheet({
  job,
  onClose,
  onMove,
}: {
  job: Job | null;
  onClose: () => void;
  onMove: (job: Job, target: JobStatus) => void;
}) {
  return (
    <DialogPrimitive.Root
      open={job !== null}
      onOpenChange={(open) => (open ? undefined : onClose())}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-[2600] bg-[rgba(21,8,7,.45)]" />
        <DialogPrimitive.Content
          className="bg-paper data-[state=open]:animate-in data-[state=open]:slide-in-from-right-6 shadow-drawer fixed inset-y-0 right-0 z-[2600] flex w-[min(460px,100vw)] flex-col overflow-y-auto duration-200"
          aria-describedby={undefined}
        >
          {job ? <SheetBody job={job} onMove={onMove} /> : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function SheetBody({ job, onMove }: { job: Job; onMove: (job: Job, target: JobStatus) => void }) {
  const price = job.revisedQuote ?? job.quotedPrice;
  const forward = nextJobStatuses(job.status, job.source).filter((s) => s !== 'cancelled');
  const canCancel = nextJobStatuses(job.status, job.source).includes('cancelled');

  return (
    <>
      <header className="border-line bg-card ticket-edge sticky top-0 z-10 border-b px-5 py-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <DialogPrimitive.Title className="font-display tabular text-ink text-2xl font-extrabold uppercase leading-none tracking-tight">
              {job.reference}
            </DialogPrimitive.Title>
            <p className="text-muted mt-1 text-xs">
              In {formatDateTime(job.createdAt)} · updated{' '}
              {job.updatedAt ? formatDateTime(job.updatedAt) : '—'}
            </p>
          </div>
          <DialogPrimitive.Close className="text-muted hover:text-red rounded-full p-1.5 transition-colors">
            <X className="size-4" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <JobStatusChip status={job.status} />
          <JobPaymentChip payment={job.paymentStatus} />
          <JobSourceChip job={job} />
        </div>
      </header>

      <div className="grid flex-1 content-start gap-5 px-5 py-5">
        {/* The blocked state, spelled out. */}
        {job.status === 'waiting_approval' ? (
          <section className="border-warning bg-warning/10 rounded-lg border p-4">
            <p className="text-warning text-[11px] font-bold uppercase tracking-[0.14em]">
              Stopped — waiting on the customer
            </p>
            <p className="text-ink tabular mt-1 text-lg font-extrabold">
              {job.revisedQuote != null ? formatGBP(job.revisedQuote) : 'No revised price recorded'}
            </p>
            <p className="text-muted text-xs">
              {job.revisedQuoteApprovedAt
                ? `Agreed ${formatDateTime(job.revisedQuoteApprovedAt)}`
                : 'Not yet agreed. Don’t start work on it.'}
            </p>
          </section>
        ) : null}

        {job.status === 'cancelled' ? (
          <section className="border-line bg-card rounded-lg border p-4">
            <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">
              Cancelled
            </p>
            <p className="text-ink-2 mt-1 text-sm">
              {job.cancellationReason ?? 'No reason recorded.'}
            </p>
            {job.deviceReturned !== null ? (
              <p
                className={cn(
                  'mt-1 text-sm font-bold',
                  job.deviceReturned ? 'text-success' : 'text-red',
                )}
              >
                {job.deviceReturned
                  ? 'Device returned to the customer.'
                  : 'Device is still with the shop.'}
              </p>
            ) : null}
          </section>
        ) : null}

        {job.status === 'sent_back' && job.returnTrackingNumber ? (
          <section className="border-line bg-card rounded-lg border p-4">
            <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">
              Posted back
            </p>
            <p className="text-ink tabular mt-1 text-sm font-bold">{job.returnTrackingNumber}</p>
          </section>
        ) : null}

        {/* Customer */}
        <section className="border-line bg-card rounded-lg border p-4">
          <p className="text-ink text-sm font-bold">{job.customerName}</p>
          <p className="text-muted tabular mt-0.5 text-sm">{job.phone}</p>
          {job.email ? <p className="text-muted text-sm">{job.email}</p> : null}
        </section>

        {/* Device */}
        <section className="grid gap-1.5">
          <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">Device</p>
          <p className="text-ink text-sm font-semibold">{job.deviceDescription}</p>
          <p className="text-ink-2 text-sm">{job.problemDescription}</p>
          {job.notes ? <p className="text-muted text-sm italic">“{job.notes}”</p> : null}
        </section>

        {/* Money */}
        <section className="grid gap-3">
          <div className="flex items-baseline justify-between">
            <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">
              {job.revisedQuote != null ? 'Revised price' : 'Quote'}
            </p>
            <p className="font-display tabular text-ink text-xl font-extrabold">
              {price != null ? formatGBP(price) : 'On diagnosis'}
            </p>
          </div>
          {job.revisedQuote != null && job.quotedPrice != null ? (
            <p className="text-muted -mt-2 text-right text-xs">
              originally {formatGBP(job.quotedPrice)}
            </p>
          ) : null}
        </section>

        <PartsPanel job={job} />
        <PaymentsPanel job={job} />
        <JobTextsPanel job={job} />

        {/*
          Pipeline — where it is, NOT a control (moves happen on the board).
          Sits last on purpose: it's reference information, while everything
          above it is either something staff act on (take a payment, fit a
          part) or something they need to read out to a customer on the
          phone. It used to open the sheet and pushed all of that below the
          fold.
        */}
        <section className="border-line border-t pt-4">
          <p className="text-muted mb-2 text-[11px] font-bold uppercase tracking-[0.14em]">
            Pipeline
          </p>
          <div className="grid grid-cols-3 gap-1">
            {JOB_PIPELINE.map((status, i) => {
              const activeIndex = JOB_PIPELINE.indexOf(job.status);
              const reached = activeIndex >= 0 && i <= activeIndex;
              return (
                <span
                  key={status}
                  className={cn(
                    'rounded-md px-1 py-2 text-center text-[10px] font-bold uppercase leading-tight tracking-[0.02em]',
                    reached
                      ? i === activeIndex
                        ? 'bg-red text-white'
                        : 'bg-red-tint text-red-deep'
                      : 'bg-paper-2 text-muted',
                  )}
                >
                  {jobStatusLabel(status)}
                </span>
              );
            })}
          </div>
          {forward.length > 0 || canCancel ? (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {forward.map((target) => (
                <Button
                  key={target}
                  variant="outline"
                  size="sm"
                  onClick={() => onMove(job, target)}
                  title={`Move ${job.reference} to ${jobStatusLabel(target)}`}
                >
                  {jobMoveLabel(target)}
                </Button>
              ))}
              {canCancel ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onMove(job, 'cancelled')}
                  title="Cancel this job"
                >
                  Cancel job
                </Button>
              ) : null}
            </div>
          ) : (
            <p className="text-muted mt-1.5 text-[11px]">
              This job is finished — nothing follows {jobStatusLabel(job.status).toLowerCase()}.
            </p>
          )}
        </section>
      </div>

      <footer className="border-line bg-card sticky bottom-0 grid gap-2 border-t px-5 py-4">
        <div className="grid items-start gap-2 sm:grid-cols-2">
          {/* The customer's receipt, at any stage. Each press prints the job as it stands now, so a
              deposit receipt can be followed by one for the balance. */}
          <PrintButton
            kind="job_receipt"
            entityId={job.id}
            dedupeKey={`job-receipt-${job.id}`}
            repeatable
            label="Print receipt"
          />
          {/* Goes to the Brother label printer via the queue. Staff reprint device labels on purpose
              (one fell off, one came out wrong), so the key is NOT just the job id — that made every
              press after the first answer "Already sent" forever. `repeatable` gives each press its
              own key. */}
          <PrintButton
            kind="job_label"
            entityId={job.id}
            dedupeKey={`job-label-${job.id}`}
            repeatable
            label="Print device label"
          />
        </div>
        {/*
          Browser fallback for the label. Kept until the agent is proven on the shop's real
          hardware (CLAUDE.md). Prints `JobLabel` below via
          the `.print-area` rules.
        */}
        <Button variant="ghost" size="sm" className="w-full" onClick={() => window.print()}>
          <Printer aria-hidden="true" />
          Print label via browser (fallback)
        </Button>
      </footer>

      <JobLabel job={job} />
    </>
  );
}

/* ---- parts ----------------------------------------------------------------- */

/**
 * Parts come off the SAME stock the shop sells from. Adding one here is a stock
 * movement, not a note — the shelf count on the inventory screen drops the
 * moment it's fitted, so the counter can't sell a screen that's already in
 * someone's phone.
 *
 * The cost shown is the cost recorded AT THE MOMENT OF FITTING. Repricing the
 * product tomorrow leaves these figures exactly where they are, which is the
 * only way an old job's margin stays true.
 */
function PartsPanel({ job }: { job: Job }) {
  const { data: parts, isPending } = useJobParts(job.id);
  const addPart = useAddJobPart(job.id);
  const removePart = useRemoveJobPart(job.id);
  const [removing, setRemoving] = useState<JobPart | null>(null);
  // A fast double click lands before `isPending` disables the button.
  const removeSent = useRef(false);
  const closed =
    job.status === 'collected' || job.status === 'sent_back' || job.status === 'cancelled';

  // Without costs.view the server sends every cost as 0, so say it is hidden rather than show £0.00.
  const showCosts = can(useStaffRole('employee'), 'costs.view', useStaffPermissions());
  const total = (parts ?? []).reduce((sum, p) => sum + p.unitCost * p.quantity, 0);
  const missingCosts = (parts ?? []).filter((p) => p.costPending).length;

  return (
    <section className="grid gap-2">
      <div className="flex items-baseline justify-between">
        <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">Parts fitted</p>
        {showCosts ? (
          <p className="tabular text-ink text-sm font-bold">
            {formatGBP(total)}
            {missingCosts > 0 ? (
              <span className="text-red-deep ml-1.5 text-[11px]">
                + {missingCosts} cost{missingCosts === 1 ? '' : 's'} missing
              </span>
            ) : null}
          </p>
        ) : null}
      </div>

      {isPending ? (
        <p className="text-muted text-xs">Loading…</p>
      ) : (parts ?? []).length === 0 ? (
        <p className="text-muted text-xs">Nothing fitted yet.</p>
      ) : (
        <ul className="border-line bg-card divide-line divide-y rounded-lg border">
          {parts!.map((part) => (
            <li key={part.id} className="flex items-baseline justify-between gap-2 px-3 py-2">
              <span className="text-ink text-sm font-semibold">
                {part.name || 'Part'}
                {part.quantity > 1 ? <span className="text-muted"> ×{part.quantity}</span> : null}
              </span>
              <span className="flex shrink-0 items-baseline gap-3">
                <span
                  className={cn(
                    'tabular text-sm',
                    part.costPending ? 'text-red-deep font-semibold' : 'text-ink-2',
                  )}
                  title={showCosts ? 'Cost when it was fitted' : 'You can’t see cost prices'}
                >
                  {part.costPending
                    ? 'Cost missing'
                    : showCosts
                      ? formatGBP(part.unitCost * part.quantity)
                      : 'Cost hidden'}
                </span>
                {closed ? null : (
                  <button
                    type="button"
                    className="text-red text-xs font-semibold underline-offset-2 hover:underline"
                    aria-label={`Remove ${part.name || 'part'}`}
                    onClick={() => setRemoving(part)}
                  >
                    Remove
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}

      {closed ? (
        <p className="text-muted text-[11px]">
          The job is closed — parts can’t be added or removed.
        </p>
      ) : (
        <JobPartPicker
          actionLabel="Fit"
          busy={addPart.isPending}
          onAdd={(part) => addPart.mutate(part)}
        />
      )}

      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => (open ? undefined : setRemoving(null))}
        title="Remove this part?"
        description={
          removing
            ? `${removing.name || 'Part'}${removing.quantity > 1 ? ` ×${removing.quantity}` : ''} comes off this job, with its cost. ${
                removing.productId ? 'It goes back into stock.' : 'It has no stock to put back.'
              }`
            : null
        }
        confirmLabel="Remove part"
        destructive
        loading={removePart.isPending}
        onConfirm={() => {
          if (!removing || removeSent.current) return;
          removeSent.current = true;
          removePart.mutate(removing, {
            onSettled: () => {
              removeSent.current = false;
              setRemoving(null);
            },
          });
        }}
      />
    </section>
  );
}

/* ---- payments -------------------------------------------------------------- */

/**
 * A deposit is an amount, and it is capped at the job's total — every tender,
 * cash included. The system deliberately has no notion of change: staff enter
 * what the job is being paid, nothing more. Whatever cash physically crosses
 * the counter is the counter's business and is neither asked for nor stored,
 * so an amount over what's outstanding is a typo to correct, not an
 * over-tender to work out change from.
 *
 * Paid/Outstanding come from `useJobOutstanding` — a live re-sum over
 * `job_payments`, never `job.depositAmount` (batch 2 item A). That column
 * freezes once the job reaches `payment_status = 'paid'` and can understate
 * the real total from then on; computing "what's left" from it here is
 * exactly the bug this panel used to have.
 */
function PaymentsPanel({ job }: { job: Job }) {
  const pathname = usePathname();
  const {
    data: outstandingInfo,
    isPending: outstandingPending,
    isError: outstandingError,
  } = useJobOutstanding(job.id);

  const outstanding = outstandingInfo?.outstanding ?? null;

  if (outstandingPending) {
    return (
      <section className="grid gap-2">
        <p className="text-muted text-xs">Loading payment status…</p>
      </section>
    );
  }

  // Deliberately no fallback to job.depositAmount here — that's the exact
  // staleness this panel exists to stop reproducing. Better to block taking
  // a payment than to silently guess again.
  if (outstandingError || !outstandingInfo) {
    return (
      <section className="grid gap-2">
        <p className="text-red text-xs font-semibold">
          Could not load what this job owes. Close and reopen it before taking a payment.
        </p>
      </section>
    );
  }

  return (
    <section className="grid gap-2">
      <div className="flex items-baseline justify-between">
        <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">Paid</p>
        <p className="tabular text-ink text-sm font-bold">{formatGBP(outstandingInfo.paidTotal)}</p>
      </div>
      {outstandingInfo.discount > 0 ? (
        <div className="flex items-baseline justify-between">
          <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">Discount</p>
          <p className="tabular text-red-deep text-sm font-bold">
            −{formatGBP(outstandingInfo.discount)}
          </p>
        </div>
      ) : null}
      {outstanding != null ? (
        <div className="flex items-baseline justify-between">
          <p className="text-muted text-[11px] font-bold uppercase tracking-[0.14em]">
            Outstanding
          </p>
          <p className="tabular text-ink text-sm font-bold">{formatGBP(outstanding)}</p>
        </div>
      ) : (
        <p className="text-muted text-xs">
          No price is set yet, so nothing can be checked against a total.
        </p>
      )}

      {outstanding != null && outstanding <= 0 ? (
        <p className="text-success text-xs font-semibold">
          {outstandingInfo.paidTotal > 0 ? 'Paid in full.' : 'Nothing left to pay.'}
        </p>
      ) : outstanding != null && job.status !== 'cancelled' ? (
        <>
          {/* Every repair payment goes through the till — the same checkout as a sale, with split
              payments, the card-limit check and slip references — so there is one place money is
              taken. This opens it with the job on the ticket. */}
          <Button asChild variant="outline">
            <Link href={tillHref(pathname, `job=${encodeURIComponent(job.id)}`)}>
              Take payment at the till
            </Link>
          </Button>
        </>
      ) : null}

      <p className="text-muted text-[11px]">
        Payment status follows the payments taken at the till against this job — it isn’t set by
        hand.
      </p>
    </section>
  );
}
