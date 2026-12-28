import { z } from 'zod';
import { emailSchema, idSchema, isoDateTimeSchema, ukPhoneSchema } from './common';
import { moneySchema } from './pricing';

/**
 * Repair jobs — the admin bench pipeline (item 7, Jobs module).
 *
 * A Job is the operational record the shop works from: every device on the
 * bench, whatever door it came through. Walk-ins are created at the counter via
 * "Add job"; mail-in bookings and online orders become jobs when the backend
 * links them (`source` records the door). The customer-facing Booking (mail-in,
 * /track) stays a separate entity.
 *
 * These types now use the API's own `snake_case` enum values verbatim, as
 * decided. The previous hyphenated set could not represent reality:
 *
 *   • `jobStatusSchema` had 4 of the database's 7 — no `waiting_approval`,
 *     `sent_back` or `cancelled`, so a job in any of those states could not be
 *     parsed at all
 *   • `jobPaymentSchema` said `paid-advance` where the database says
 *     `deposit_paid`
 *   • the field names differed (`device`/`problem`/`quote`/`payment` against
 *     `deviceDescription`/`problemDescription`/`quotedPrice`/`paymentStatus`)
 *   • and eight columns had nowhere to go: the revised quote and its approval,
 *     the return tracking number, the cancellation reason, whether the device
 *     was returned, and the booking/order/assigned-staff links
 *
 * Pipeline: new → in_progress → waiting_approval → done → sent_back | collected,
 * with cancelled reachable from anywhere before the end.
 */

export const jobStatusSchema = z.enum([
  'new',
  'in_progress',
  'waiting_approval',
  'done',
  'sent_back',
  'collected',
  'cancelled',
]);
export type JobStatus = z.infer<typeof jobStatusSchema>;

/**
 * Board column order — the single source for pipeline sequencing.
 *
 * `sent_back` and `collected` are NOT columns here (BUG-15-followup #13) —
 * they used to be, and being endings meant the columns only ever grew: a
 * shop a year in had two "columns" that were really just an unbounded
 * history sitting on the live board, all the way to page-load time. A move
 * INTO either still happens exactly the same way — the button lives on a
 * `done` ticket via `nextJobStatuses()`, unrelated to whether the target has
 * its own visible column — the job just leaves the board the moment it
 * lands there instead of piling up on it. `/admin/jobs/archive` is where a
 * finished job actually lives after that. `cancelled` was already off the
 * board entirely (CancelledStrip, not a column) and stays that way — it is
 * not a stage of work, and giving it a column would imply jobs flow into it.
 */
export const JOB_PIPELINE: JobStatus[] = ['new', 'in_progress', 'waiting_approval', 'done'];

/** Finished — no longer active work, but not a stage a job flows into either. Archived, not boarded. */
export const JOB_ARCHIVE_STATUSES: JobStatus[] = ['collected', 'sent_back', 'cancelled'];

/**
 * Change brief, 2026-12-04 item 2. Said when a job is completed with no quote
 * on it. The client's own wording; the API refuses the move with the same
 * sentence (apps/api/src/lib/jobQuoteFloor.ts), so the two cannot drift.
 */
export const NO_QUOTE_ON_DONE =
  'No quote has been given for this job. Please give the customer a quote before completing the job.';

/** The status that blocks work: the shop is waiting on the customer, not the bench. */
export const JOB_BLOCKED_STATUS: JobStatus = 'waiting_approval';

export function jobStatusLabel(status: JobStatus): string {
  switch (status) {
    case 'new':
      return 'New';
    case 'in_progress':
      return 'On the bench';
    case 'waiting_approval':
      return 'Waiting on customer';
    case 'done':
      return 'Done';
    case 'sent_back':
      return 'Posted back';
    case 'collected':
      return 'Collected';
    case 'cancelled':
      return 'Cancelled';
  }
}

/**
 * Short labels for the MOVE buttons on a board card, where the full status
 * name has to share a narrow column with one or two siblings.
 *
 * "Waiting on customer" wrapped to two lines there, making that card taller
 * than every other card in the row — the board looked ragged and the columns
 * stopped lining up. These read as the action the button performs rather than
 * the state it lands in, which is what a button should say anyway.
 *
 * Deliberately separate from `jobStatusLabel`: chips, column headings and the
 * job sheet all still show the full, unambiguous name.
 */
export function jobMoveLabel(status: JobStatus): string {
  switch (status) {
    case 'in_progress':
      return 'Bench';
    case 'waiting_approval':
      return 'Ask customer';
    case 'sent_back':
      return 'Post back';
    default:
      return jobStatusLabel(status);
  }
}

/** Which door the job came through. */
export const jobSourceSchema = z.enum(['walk_in', 'mail_in', 'online']);
export type JobSource = z.infer<typeof jobSourceSchema>;

export function jobSourceLabel(source: JobSource): string {
  switch (source) {
    case 'walk_in':
      return 'Walk-in';
    case 'mail_in':
      return 'Mail-in';
    case 'online':
      return 'Online';
  }
}

/**
 * A mail-in device goes back in the post; anything else is handed over in the
 * shop. Staff need to know which at a glance at every stage, so this is the one
 * predicate the board keys its marker off.
 */
export function isMailIn(source: JobSource): boolean {
  return source === 'mail_in';
}

/**
 * Legal next statuses, narrowed by where the device has to end up.
 *
 * The server enforces this too (the schema's own transition guard), and it is
 * the authority — this exists so the board never offers a button the API will
 * refuse. A mail-in job can only finish at `sent_back`; a walk-in or online job
 * only at `collected`. Offering both would mean half the buttons 409.
 */
export const JOB_STATUS_FLOW: Record<JobStatus, JobStatus[]> = {
  new: ['in_progress', 'cancelled'],
  in_progress: ['waiting_approval', 'done', 'cancelled'],
  // NOT 'done' — the database's own job_status_allowed_next() (0013_schema_gaps.sql)
  // only allows waiting_approval -> in_progress or -> cancelled. A job here has to
  // resume (recording who approved the revised quote) before it can finish; offering
  // 'done' directly from here 409s every time. This exact mismatch is why FNL-10221
  // sat approved-but-stuck for a week in dev — see BUG-07/08/09 investigation.
  waiting_approval: ['in_progress', 'cancelled'],
  done: ['sent_back', 'collected'],
  sent_back: [],
  collected: [],
  // Round 3 #2.4: a cancelled MAIL-IN job can be posted back (0051 relaxed
  // the DB's own job_status_allowed_next to match) — nextJobStatuses below
  // already narrows 'sent_back' to mail-in only, so a cancelled walk-in
  // never sees this as an option. Not 'collected': a cancelled walk-in
  // stays at status 'cancelled' with deviceReturned flipped true instead
  // (BUG-15-followup #12) — no DB transition needed for that one.
  cancelled: ['sent_back'],
};

export function nextJobStatuses(status: JobStatus, source?: JobSource): JobStatus[] {
  const all = JOB_STATUS_FLOW[status];
  if (!source) return all;
  return all.filter((next) => {
    if (next === 'sent_back') return isMailIn(source);
    if (next === 'collected') return !isMailIn(source);
    return true;
  });
}

/** Payment state of a job. `deposit_paid` is the API's word, not "paid-advance". */
export const jobPaymentSchema = z.enum(['unpaid', 'deposit_paid', 'paid']);
export type JobPayment = z.infer<typeof jobPaymentSchema>;

export function jobPaymentLabel(payment: JobPayment): string {
  switch (payment) {
    case 'unpaid':
      return 'Unpaid';
    case 'deposit_paid':
      return 'Deposit paid';
    case 'paid':
      return 'Paid';
  }
}

/**
 * Payload for "Add job" — a walk-in at the counter, or a mail-in linked to an
 * existing booking (FEATURE-10). `deviceDescription` is free text either way —
 * customers bring anything, not just the catalogued repair devices, and even
 * a mail-in job records its own description rather than re-reading the
 * booking's every time.
 */
export const jobPartInputSchema = z.union([
  z.object({
    productId: idSchema,
    variantId: idSchema.optional(),
    quantity: z.number().int().positive('At least one'),
  }),
  z.object({
    name: z.string().trim().min(2, 'Give the part a name'),
    costPrice: moneySchema.nullable(),
    quantity: z.number().int().positive('At least one'),
  }),
]);
export type JobPartInput = z.infer<typeof jobPartInputSchema>;

export const jobInputSchema = z.object({
  /**
   * Which door it came through. `POST /jobs` REQUIRES this — the payload used
   * to omit it entirely, so every "Add job" would have been rejected 400 by the
   * API.
   */
  source: jobSourceSchema,
  /**
   * Required by the API when source is 'mail_in' (it 400s without one) — a
   * mail-in job has to link the real booking it came from, never invent one.
   * Never sent for a walk-in.
   */
  bookingId: idSchema.optional(),
  customerName: z.string().trim().min(2, 'Enter the customer name'),
  phone: ukPhoneSchema,
  email: emailSchema.optional(),
  deviceDescription: z.string().trim().min(2, 'Enter the device'),
  problemDescription: z.string().trim().min(3, 'Describe the problem'),
  notes: z.string().max(1000).optional(),
  /** Agreed price in pence; null = quote after diagnosis. */
  quotedPrice: moneySchema.nullable(),
  /**
   * Change request item 6 — which catalogue repair staff picked, when they
   * picked one. All three or none.
   *
   * The PRICE is deliberately not here. The server recomputes the floor from
   * these three through repair_quote_price(), the same function the admin
   * pricing screen prices with, so there is no minimum in this payload for a
   * client to lower. Sending the floor would be the "server computes every
   * money figure" rule broken from the other end.
   */
  repairTypeId: idSchema.nullable().optional(),
  deviceId: idSchema.nullable().optional(),
  /** The repair sub-type picked (0109) — null for a Diagnosis-only repair. */
  subTypeId: z.string().nullable().optional(),
  /**
   * A deposit is an AMOUNT, not a flag — and can't exceed the job total.
   *
   * `POST /jobs` does not accept it: money is recorded by
   * `POST /jobs/:id/payments`, which is where `record_job_payment()` enforces
   * the cap and derives `payment_status`. The adapter therefore creates the job
   * and then records the deposit, rather than sending a figure the create route
   * would silently drop.
   */
  depositAmount: moneySchema.nullable().optional(),
  /** How the deposit was taken. Asked for, never assumed — see the adapter. */
  depositTender: z.enum(['cash', 'pos1', 'pos2', 'transfer']).optional(),
  /** 0105 — text the customer at each stage. Omitted = yes. */
  smsUpdates: z.boolean().optional(),
  /** Parts already known when it is booked in: added in the same transaction as the job. */
  parts: z.array(jobPartInputSchema).optional(),
});
export type JobInput = z.infer<typeof jobInputSchema>;

export const jobSchema = z.object({
  id: idSchema,
  reference: z.string(), // "F01-JOB-061026001" — printed on the device label
  source: jobSourceSchema,
  /** Set when the job came from a mail-in booking or an online order. */
  bookingId: idSchema.nullable().optional(),
  orderId: idSchema.nullable().optional(),
  customerName: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  deviceDescription: z.string(),
  problemDescription: z.string(),
  notes: z.string().nullable(),
  status: jobStatusSchema,
  paymentStatus: jobPaymentSchema,
  quotedPrice: moneySchema.nullable(),
  depositAmount: moneySchema.nullable(),
  /** Let off at the till (0133). Owed = price − this − payments. */
  discountAmount: moneySchema.default(0),
  /** Item 6 — the catalogue repair this job is, or all null for a free-text job. */
  repairTypeId: idSchema.nullable().optional(),
  deviceId: idSchema.nullable().optional(),
  /** The repair sub-type picked (0109) — null for a Diagnosis-only repair. */
  subTypeId: z.string().nullable().optional(),
  /**
   * A repair that turned out to cost more than quoted. The job sits at
   * `waiting_approval` until the customer agrees — the approval is recorded
   * with who took it and when, because "the customer said yes" is a claim that
   * needs an owner.
   */
  revisedQuote: moneySchema.nullable(),
  revisedQuoteApprovedBy: idSchema.nullable(),
  revisedQuoteApprovedAt: z.string().nullable(),
  /** Required before a mail-in job can reach `sent_back`. */
  returnTrackingNumber: z.string().nullable(),
  /** Round 3 #2.2: required alongside returnTrackingNumber before `sent_back`. */
  courier: z.string().nullable().optional(),
  /** Required to cancel. */
  cancellationReason: z.string().nullable(),
  /**
   * For a cancelled mail-in job: has the device gone back to the customer?
   * A customer's phone must never be unaccounted for in the system.
   */
  deviceReturned: z.boolean().nullable(),
  assignedStaffId: idSchema.nullable(),
  /** 0105 — the customer gets a text at each stage. Optional so an older response parses. */
  smsUpdates: z.boolean().optional(),
  createdAt: isoDateTimeSchema,
  updatedAt: z.string().nullable().optional(),
});
export type Job = z.infer<typeof jobSchema>;

/** The paginated envelope `GET /jobs` returns. */
export const jobPageSchema = z.object({
  items: z.array(jobSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});
export type JobPage = z.infer<typeof jobPageSchema>;

/** Board filters, read from the URL on the server page and passed down. */
export const jobQuerySchema = z.object({
  status: z.array(jobStatusSchema).optional(),
  source: jobSourceSchema.optional(),
  search: z.string().trim().optional(),
  limit: z.number().int().positive().optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type JobQuery = z.infer<typeof jobQuerySchema>;

/**
 * A status move, with the evidence that move requires.
 *
 * `sent_back` needs a tracking number; `cancelled` needs a reason, plus — for a
 * mail-in — whether the shop still holds the device. The server refuses without
 * them; these fields exist so the screen can ask rather than let it fail.
 */
export const jobStatusChangeSchema = z.object({
  status: jobStatusSchema,
  /** Required to enter `waiting_approval` — the figure the customer must agree. */
  revisedQuote: moneySchema.nonnegative().optional(),
  /** Set when leaving `waiting_approval`: the server stamps who approved and when. */
  approved: z.boolean().optional(),
  /** Required for `sent_back` (mail-in only), alongside `courier`. */
  returnTrackingNumber: z.string().trim().optional(),
  /** Round 3 #2.2: required alongside returnTrackingNumber for `sent_back`. */
  courier: z.string().trim().optional(),
  /** Required for `cancelled`. */
  cancellationReason: z.string().trim().optional(),
  /**
   * Round 3 #2.3: no longer asked of staff for a mail-in cancellation — the
   * dialog defaults it to `false` itself now, same as it already did for a
   * walk-in (BUG-15-followup #12). Still sent on every cancel either way; the
   * DB's own CHECK constraint (jobs_cancelled_mail_in_resolves_device) still
   * requires it non-null for a cancelled mail-in job.
   */
  deviceReturned: z.boolean().optional(),
  /**
   * Cancelling gives back what the customer paid (a refund per payment method), which takes the
   * sale off the day's figures. False keeps it — a cancellation fee, a forfeited deposit.
   * Absent means refund.
   */
  refundPayments: z.boolean().optional(),
});
export type JobStatusChange = z.infer<typeof jobStatusChangeSchema>;

/** Money a cancellation gave back, per payment method — what the counter must now hand over. */
export const jobRefundSchema = z.object({
  reference: z.string(),
  tender: z.string(),
  amount: moneySchema,
});
export type JobRefund = z.infer<typeof jobRefundSchema>;

/** What a till payment on a repair records: the job, what was taken, what is still owed. */
export const jobTillPaymentResultSchema = z.object({
  jobId: idSchema,
  reference: z.string(),
  paid: moneySchema,
  /** Let off with this payment. */
  discount: moneySchema.default(0),
  paidTotal: moneySchema,
  outstanding: moneySchema,
  payments: z.array(z.object({ tender: z.string(), amount: moneySchema })),
});
export type JobTillPaymentResult = z.infer<typeof jobTillPaymentResultSchema>;

/**
 * A part consumed by a job — the exact shape `GET /jobs/:id/parts` returns.
 *
 * There is no `name`: the row records the product id and the cost, not a label,
 * so the screen resolves the name from the product list rather than pretending
 * the API sends one.
 */
export const jobPartSchema = z.object({
  id: idSchema,
  jobId: idSchema,
  productId: idSchema.nullable(),
  variantId: idSchema.nullable().optional(),
  /** What to show: the product and variation, or a misc part's own name. */
  name: z.string().optional(),
  /** A misc part whose cost isn't known yet: it waits on the Missing costs list. */
  costPending: z.boolean().optional(),
  quantity: z.number().int().positive(),
  /**
   * What the part cost the shop when it was fitted, in pence. Frozen: the API
   * snapshots `products.cost_price` inside `add_job_part()`, so a later price
   * change cannot rewrite this job's figure and an old repair's margin doesn't
   * silently move with today's supplier prices.
   */
  unitCost: moneySchema,
  /** The stock movement that took it off the shelf — parts and sales share stock. */
  stockMovementId: idSchema.nullable(),
  addedBy: idSchema.nullable(),
  addedAt: isoDateTimeSchema,
});
export type JobPart = z.infer<typeof jobPartSchema>;

/** Taking a part off a job: how many of it went back on the shelf. */
export const jobPartRemovalSchema = z.object({ stockReturned: z.number().int().nonnegative() });
export type JobPartRemoval = z.infer<typeof jobPartRemovalSchema>;

/**
 * A payment against a job — the shape `POST /jobs/:id/payments` returns.
 *
 * `amount` is what was recorded against the job, which is also exactly what
 * was entered: the system has no notion of change or over-tender for any
 * tender, cash included. What physically crosses the counter isn't modelled
 * here and isn't stored anywhere.
 */
export const jobPaymentRecordSchema = z.object({
  id: idSchema,
  jobId: idSchema,
  kind: z.enum(['deposit', 'balance']),
  amount: moneySchema,
  tender: z.string(),
  staffId: idSchema.nullable(),
  at: isoDateTimeSchema,
});
export type JobPaymentRecord = z.infer<typeof jobPaymentRecordSchema>;

/**
 * `record_job_payment()` refuses when the cumulative total would exceed the
 * job's price — the cap lives there, not here, because only the server knows
 * what has already been taken. It applies to every tender without exception:
 * an amount over what's outstanding is a typo to correct, not an over-tender
 * to give change for.
 */
export const jobPaymentInputSchema = z.object({
  kind: z.enum(['deposit', 'balance']),
  amount: moneySchema.positive('Enter an amount'),
  tender: z.enum(['cash', 'pos1', 'pos2', 'transfer']),
});
export type JobPaymentInput = z.infer<typeof jobPaymentInputSchema>;

/**
 * `GET /jobs/:id/outstanding` (batch 2 item A) — the true, live "what does
 * this job still owe," backed by a fresh sum over job_payments, never
 * `Job.depositAmount` (which freezes once the job is fully paid and can
 * understate the real total from then on — see apps/api's
 * lib/jobPayments.ts for the full reasoning). The payments panel reads this
 * instead of computing outstanding from the job object it already has.
 */
export const jobOutstandingSchema = z.object({
  reference: z.string(),
  /** The price, before any discount. */
  target: moneySchema.nullable(),
  /** Let off so far. `outstanding` already allows for it. */
  discount: moneySchema.default(0),
  paidTotal: moneySchema,
  outstanding: moneySchema.nullable(),
});
export type JobOutstanding = z.infer<typeof jobOutstandingSchema>;
