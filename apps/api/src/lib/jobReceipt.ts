import type { JobStatus } from '../db/types.js';
import { db } from './db.js';
import { getJobOutstanding } from './jobPayments.js';
import { isUuid } from './uuid.js';
import type { SaleReceiptPayload } from './printPayloads.js';

/**
 * The customer's receipt for a repair, at whatever stage the job is.
 *
 * It reaches the till PC as a `sale_receipt`. The print agent is installed by hand on each till PC
 * and draws only the layouts it was built with, so a new kind would print "has no layout yet" at
 * every shop until somebody updated its PC. Every agent ever installed (0.1.0 on) draws a sale
 * receipt, so the repair is laid out with that: what identifies the repair goes under "Served by",
 * the price is the one line, and the payments carry their dates and what is left to pay.
 */

/**
 * A line break every installed agent prints. They turn a newline into a space, but their word wrap
 * starts a new line when a word does not fit, and drops the spaces before it. 42 is the narrower of
 * the two layouts in use (0.1.0: 42 columns, 0.2.2 on: 48), and a run wider than the paper would be
 * printed instead. With 42 spaces in front, a word of 6 letters or more never fits on the same line,
 * so every label in `fields` must begin with one.
 */
const LINE_BREAK = ' '.repeat(42);

const STATUS_ON_PAPER: Record<JobStatus, string> = {
  new: 'Booked in',
  in_progress: 'In progress',
  waiting_approval: 'Waiting for your OK',
  done: 'Ready',
  sent_back: 'Posted back',
  collected: 'Collected',
  cancelled: 'Cancelled',
};

const METHOD_ON_PAPER: Record<string, string> = {
  cash: 'Cash',
  pos1: 'Card',
  pos2: 'Card',
  transfer: 'Bank transfer',
};

/** 02/01/2027, the date format the agent prints at the top of the receipt. */
function ukDate(at: string): string {
  return new Date(at).toLocaleDateString('en-GB', {
    timeZone: 'Europe/London',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

/** Null when there is no such job. */
export async function buildJobReceipt(jobId: string): Promise<SaleReceiptPayload | null> {
  if (!isUuid(jobId)) return null;
  const [job, owed, payments, refunds] = await Promise.all([
    db
      .selectFrom('jobs')
      .leftJoin('repair_sub_types as grade', 'grade.id', 'jobs.sub_type_id')
      .leftJoin('staff', 'staff.id', 'jobs.assigned_staff_id')
      .select([
        'jobs.reference',
        'jobs.customer_name',
        'jobs.device_description',
        'jobs.problem_description',
        'jobs.status',
        'jobs.cancellation_reason',
        'jobs.created_at',
        'grade.name as grade_name',
        'grade.warranty_label',
        'staff.name as staff_name',
      ])
      .where('jobs.id', '=', jobId)
      .executeTakeFirst(),
    getJobOutstanding(jobId),
    db
      .selectFrom('job_payments')
      .leftJoin('staff', 'staff.id', 'job_payments.staff_id')
      .select(['job_payments.tender', 'job_payments.amount', 'job_payments.at', 'staff.name'])
      .where('job_id', '=', jobId)
      .orderBy('job_payments.at')
      .orderBy('job_payments.tender')
      .execute(),
    db
      .selectFrom('refunds')
      .select(['refund_tender', 'amount', 'created_at'])
      .where('job_id', '=', jobId)
      .orderBy('created_at')
      .orderBy('refund_tender')
      .execute(),
  ]);
  if (!job || !owed) return null;

  // A cancelled job keeps its reason when the device is later handed or posted back (0051).
  const cancelled = job.status === 'cancelled' || job.cancellation_reason !== null;
  const status = STATUS_ON_PAPER[job.status];
  const fields: [string, string | null][] = [
    ['Customer', job.customer_name],
    ['Device', job.device_description],
    ['Repair', job.problem_description],
    ['Parts', [job.grade_name, job.warranty_label].filter(Boolean).join(', ') || null],
    ['Booked in', ukDate(job.created_at)],
    ['Status', cancelled && job.status !== 'cancelled' ? `Cancelled, ${status}` : status],
  ];
  const details = fields.flatMap(([label, text]) => {
    const words = text?.replace(/\s+/g, ' ').trim();
    return words ? [`${label}: ${words}`] : [];
  });
  const servedBy = payments[payments.length - 1]?.name ?? job.staff_name ?? 'Fonology';

  // A cancelled repair costs whatever was kept of what had been paid: nothing, unless a deposit was.
  const kept = owed.paidTotal - refunds.reduce((sum, r) => sum + r.amount, 0);
  const charge = cancelled
    ? {
        name: kept > 0 ? 'Repair cancelled, payment kept' : 'Repair cancelled',
        price: kept,
        discount: 0,
      }
    : owed.target === null
      ? { name: 'Price to be confirmed', price: 0, discount: 0 }
      : { name: 'Repair (parts and labour)', price: owed.target, discount: owed.discount };

  const money = (label: string, amount: number) => ({
    tender: label,
    amount,
    machineLabel: null,
    reference: null,
  });

  return {
    version: 1,
    kind: 'sale_receipt',
    document: 'job',
    reference: job.reference,
    // When this paper was issued: it says what is left to pay, which is only true as of now.
    soldAt: new Date().toISOString(),
    staffName: [servedBy, ...details].join(LINE_BREAK),
    lines: [
      {
        name: charge.name,
        quantity: 1,
        unitPrice: charge.price,
        lineTotal: charge.price,
        tierApplied: false,
      },
    ],
    subtotal: charge.price,
    discount: charge.discount,
    total: charge.price - charge.discount,
    payments: [
      ...payments.map((p) =>
        money(`${METHOD_ON_PAPER[p.tender] ?? p.tender} ${ukDate(p.at)}`, p.amount),
      ),
      ...refunds.map((r) =>
        money(
          `Refund, ${(METHOD_ON_PAPER[r.refund_tender] ?? r.refund_tender).toLowerCase()} ${ukDate(r.created_at)}`,
          -r.amount,
        ),
      ),
      ...(cancelled || owed.outstanding === null ? [] : [money('Left to pay', owed.outstanding)]),
    ],
  };
}
