import { db, sql } from './db.js';
import { isUuid } from './uuid.js';

/**
 * The true, live state of what a job owes — shared by two callers that must
 * never disagree with each other or with the database:
 *
 *   - GET /jobs/:id/outstanding (jobs.routes.ts), which the payments panel
 *     reads instead of the stale `jobs.deposit_amount` column.
 *   - POST /jobs/:id/payments (jobs.routes.ts), which uses these same
 *     figures to word its refusal when record_job_payment() rejects an
 *     amount, rather than passing the raw database message through.
 *
 * It never changes what gets recorded — the amount staff enter is the amount
 * written, for every tender. There is no clamping and no change anywhere in
 * this path.
 *
 * Deliberately not a SQL function/view — two plain queries, computed the
 * same way record_job_payment() itself computes v_target/v_paid_total
 * (0006_repairs.sql:438-442), just read-only and one layer up. No migration
 * needed for either caller.
 *
 * `deposit_amount` is NOT used here. It freezes once a job reaches
 * `payment_status = 'paid'` (0006_repairs.sql:483-486, deliberate — see that
 * comment) and can understate the true total from then on. That staleness is
 * exactly the bug this function exists to stop reproducing.
 */
export interface JobOutstanding {
  reference: string;
  /** The price: coalesce(revised_quote, quoted_price, null) — null means no quote yet. */
  target: number | null;
  /** Live sum(job_payments.amount) for this job — never the frozen column. */
  paidTotal: number;
  /** Let off at the till (0133). Not a payment, and not part of the price. */
  discount: number;
  /** target - discount - paidTotal, or null when target is null (nothing to check against). */
  outstanding: number | null;
}

export async function getJobOutstanding(jobId: string): Promise<JobOutstanding | null> {
  if (!isUuid(jobId)) return null;
  const job = await db
    .selectFrom('jobs')
    .select(['reference', 'quoted_price', 'revised_quote', 'discount_amount'])
    .select((eb) =>
      eb
        .selectFrom('job_payments')
        .select(sql<number>`coalesce(sum(amount), 0)::int`.as('total'))
        .whereRef('job_payments.job_id', '=', 'jobs.id')
        .as('paid_total'),
    )
    .where('id', '=', jobId)
    .executeTakeFirst();
  if (!job) return null;

  const paidTotal = job.paid_total ?? 0;
  const target = job.revised_quote ?? job.quoted_price ?? null;

  return {
    reference: job.reference,
    target,
    paidTotal,
    discount: job.discount_amount,
    outstanding: target == null ? null : target - job.discount_amount - paidTotal,
  };
}
