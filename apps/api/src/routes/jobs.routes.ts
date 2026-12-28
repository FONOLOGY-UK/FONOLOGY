import type { Kysely } from 'kysely';
import type { z } from 'zod';
import type { SelectQueryBuilder } from 'kysely';
import { attempt, db, rpc, sql } from '../lib/db.js';
import type { DB, JobSource, JobStatus } from '../db/types.js';
import { isUuid } from '../lib/uuid.js';
import { formatPence } from '../lib/money.js';
import { requireStaff, requirePermission } from '../middleware/auth.js';
import { hideCosts } from '../lib/costs.js';
import { page } from '../lib/pagination.js';
import { getJobOutstanding } from '../lib/jobPayments.js';
import { formatJobPaymentOverrun } from '../lib/friendlyDbErrors.js';
import {
  belowFloorMessage,
  getJobQuoteFloor,
  getQuoteFloor,
  NO_QUOTE_ON_DONE,
} from '../lib/jobQuoteFloor.js';
import {
  jobCreateBodySchema,
  jobStatusBodySchema,
  jobPartBodySchema,
  jobPaymentBodySchema,
  jobListQuerySchema,
  jobSmsUpdatesBodySchema,
} from '../schemas.js';

import { createRouter } from '../lib/router.js';
import { notifyJobStage, notifyJobStageLater } from '../lib/jobSms.js';
import { canRead, canWrite, readShop, writeShop } from '../lib/shopScope.js';

export const jobsRouter = createRouter();

// A job part carries what the part cost us. That is margin data, so it follows the same rule as
// the product and sale routes: only staff holding costs.view read it back. Everyone with
// jobs.manage may still WRITE a cost — the person fitting the part knows what it cost.
jobsRouter.use(hideCosts('unitCost'));

/**
 * The frontend's
 * Job/JobStatus/JobPayment/JobSource types (types/job.ts) model a simplified
 * 4-status linear pipeline (new -> in-progress -> done -> collected) that
 * cannot represent the real, client-confirmed lifecycle this schema
 * enforces: waiting_approval (a repair costing more than quoted), cancelled
 * (with a reason and, for mail-in, whether the device is still held), and
 * two different terminal states depending on source (sent_back for mail-in,
 * collected for walk-in/online). Forcing the real 7-status branching machine
 * into a 4-value hyphenated enum isn't a naming difference to
 * paper over (like Booking's status was) — the states themselves don't
 * exist on the other side. Built here to match the schema exactly, proven
 * directly against dev.
 */

function toApiJob(row: Record<string, unknown>) {
  return {
    id: row.id,
    reference: row.reference,
    source: row.source,
    bookingId: row.booking_id,
    orderId: row.order_id,
    customerName: row.customer_name,
    phone: row.phone,
    email: row.email,
    deviceDescription: row.device_description,
    problemDescription: row.problem_description,
    notes: row.notes,
    status: row.status,
    paymentStatus: row.payment_status,
    quotedPrice: row.quoted_price,
    depositAmount: row.deposit_amount,
    // 0133 — let off at the till; what is owed is the price less this and the payments.
    discountAmount: row.discount_amount ?? 0,
    revisedQuote: row.revised_quote,
    revisedQuoteApprovedBy: row.revised_quote_approved_by,
    revisedQuoteApprovedAt: row.revised_quote_approved_at,
    returnTrackingNumber: row.return_tracking_number,
    courier: row.courier,
    cancellationReason: row.cancellation_reason,
    deviceReturned: row.device_returned,
    // Which catalogue repair this is, when it came from the catalogue at all (C-3, 0109): the
    // device and repair together, and the sub-type for a standard (not diagnosis-only) repair.
    repairTypeId: row.repair_type_id ?? null,
    deviceId: row.device_id ?? null,
    subTypeId: row.sub_type_id ?? null,
    assignedStaffId: row.assigned_staff_id,
    // 0105 — text the customer at each stage (the customer's opt-out).
    smsUpdates: row.sms_updates ?? true,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The jobs row and nothing else — no parts, payments, booking or order joins.
 * A board card needs the device, the customer, where it is in the pipeline and
 * the mail-in marker; pulling each job's related records to render a column of
 * cards would be one query per card for data the card never shows.
 */
/**
 * Board list. Same permission gate as every other job route — `jobs.manage`,
 * checked against the per-person permission set, never against the UI role.
 */
type JobListFilters = {
  status?: string[];
  source?: string;
  search?: string;
  shopId?: string | null;
};

/** The filter half of the board query, shared by the page and its count. */
function applyJobFilters<O>(
  query: SelectQueryBuilder<DB, 'jobs', O>,
  { status, source, search, shopId }: JobListFilters,
): SelectQueryBuilder<DB, 'jobs', O> {
  let q = query;
  if (shopId) q = q.where('shop_id', '=', shopId);
  if (status && status.length > 0) q = q.where('status', 'in', status as JobStatus[]);
  if (source) q = q.where('source', '=', source as JobSource);
  if (search) {
    // Strip the ILIKE wildcards so a search term is only ever a literal
    // substring (commas too, as they were once filter separators here).
    const term = search.replace(/[%_,]/g, '');
    if (term) {
      const like = `%${term}%`;
      q = q.where((eb) =>
        eb.or([
          eb('reference', 'ilike', like),
          eb('customer_name', 'ilike', like),
          eb('device_description', 'ilike', like),
        ]),
      );
    }
  }
  return q;
}

/**
 * Every /jobs/:id/... route acts on one job, which belongs to one shop (where it was taken in).
 * Reading needs read access to that shop, anything else write access; a job outside the
 * caller's reach reads as not found. The database refuses cross-shop payments and parts too
 * (record_job_payment, add_job_part) — this is the layer that gives the friendly answer.
 */
jobsRouter.use('/:id', async (req, res, next) => {
  if (!req.user || req.user.kind !== 'staff' || !isUuid(req.params.id)) return next();
  const job = await db
    .selectFrom('jobs')
    .select('shop_id')
    .where('id', '=', req.params.id)
    .executeTakeFirst();
  if (!job) return next();
  const allowed = req.method === 'GET' ? canRead(req, job.shop_id) : canWrite(req, job.shop_id);
  if (!allowed) return res.status(404).json({ error: 'Job not found.' });
  next();
});

jobsRouter.get('/', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  const parsed = jobListQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const { status, source, search, sort, limit, offset } = parsed.data;
  const filters: JobListFilters = { status, source, search, shopId: readShop(req) };

  let query = applyJobFilters(db.selectFrom('jobs').selectAll(), filters);

  if (sort === 'created-asc') query = query.orderBy('created_at', 'asc');
  else if (sort === 'updated-desc') query = query.orderBy('updated_at', 'desc');
  else query = query.orderBy('created_at', 'desc');

  // The page and the total come from the same filters; a page past the end is
  // simply empty, with the real total.
  const { data, error } = await attempt(() =>
    Promise.all([
      query.limit(limit).offset(offset).execute(),
      applyJobFilters(
        db.selectFrom('jobs').select((eb) => eb.fn.countAll<number>().as('count')),
        filters,
      ).executeTakeFirstOrThrow(),
    ]),
  );
  if (error) return res.status(500).json({ error: 'Could not load jobs.' });

  const [rows, { count }] = data;
  return res.json(page(rows.map(toApiJob), count, limit, offset));
});

type JobPartBody = z.infer<typeof jobPartBodySchema>;

/**
 * Attaches one part. A stocked part takes its stock and freezes its cost (add_job_part); a misc part
 * has no stock, and a cost only if it is known. Returns a refusal to show, or null.
 */
async function addPart(jobId: string, part: JobPartBody, staffId: string, executor: Kysely<DB>) {
  if ('productId' in part) {
    // QA v2 #9: a retired product cannot be fitted. The picker hides them, but the server is where
    // this is actually held: a request built by hand must not slip one through.
    const product = await executor
      .selectFrom('products')
      .select('is_active')
      .where('id', '=', part.productId)
      .executeTakeFirst();
    if (product && !product.is_active) return 'That product has been retired and cannot be fitted.';
    await rpc(
      'add_job_part',
      {
        p_job_id: jobId,
        p_product_id: part.productId,
        p_quantity: part.quantity,
        p_staff_id: staffId,
        p_variant_id: part.variantId ?? null,
      },
      { executor },
    );
    return null;
  }
  await rpc(
    'add_job_misc_part',
    {
      p_job_id: jobId,
      p_name: part.name,
      p_quantity: part.quantity,
      p_unit_cost: part.costPrice ?? null,
      p_staff_id: staffId,
    },
    { executor },
  );
  return null;
}

/** A job's parts in the order they were added, each with the name to show. */
async function listParts(jobId: string) {
  const rows = await db
    .selectFrom('job_parts as jp')
    .leftJoin('products as p', 'p.id', 'jp.product_id')
    .leftJoin('product_variants as v', 'v.id', 'jp.variant_id')
    .selectAll('jp')
    .select(['p.name as product_name', 'v.options as variant_options'])
    .where('jp.job_id', '=', jobId)
    .orderBy('jp.added_at')
    .execute();
  return rows.map((row) => {
    const label = row.variant_options
      ? Object.values(row.variant_options as Record<string, string>).join(' – ')
      : null;
    return {
      id: row.id,
      jobId: row.job_id,
      productId: row.product_id,
      variantId: row.variant_id,
      name: row.name ?? [row.product_name, label].filter(Boolean).join(' — '),
      costPending: row.cost_pending,
      quantity: row.quantity,
      unitCost: row.unit_cost,
      stockMovementId: row.stock_movement_id,
      addedBy: row.added_by,
      addedAt: row.added_at,
    };
  });
}

jobsRouter.post('/', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  const parsed = jobCreateBodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const body = parsed.data;
  const shopId = await writeShop(req, res);
  if (!shopId) return;

  // BUG-15-followup #10: this used to hard-require a bookingId for every
  // mail-in job (FEATURE-10) — correct for a device that came through the
  // website's /repair mail-in form, but it left no way to log a device that
  // physically arrived by post with no prior booking at all. bookingId stays
  // optional here; `booking_id` on the row is null either way, exactly as it
  // already was for a walk-in.

  // A catalogue repair: the device and the repair together, priced from
  // the device's own list. A choice that device does not offer is refused. With no quote typed,
  // the device's price IS the quote — taken now and stored on the job, so a later change to the
  // price list never alters it. A typed quote may go above the price, never below (0082's
  // trigger is the authority; this is the friendlier refusal a step earlier).
  const picked = Boolean(body.repairTypeId || body.deviceId || body.subTypeId);
  let quotedPrice = body.quotedPrice ?? null;
  if (picked) {
    if (!body.repairTypeId || !body.deviceId) {
      return res.status(400).json({ error: 'Choose both the device and the repair.' });
    }
    const price = await getQuoteFloor(body);
    if (price === null) {
      return res
        .status(400)
        .json({ error: 'That repair isn’t offered for this device — pick one from the list.' });
    }
    if (quotedPrice === null) quotedPrice = price;
    else if (quotedPrice < price) {
      return res.status(409).json({ error: belowFloorMessage(price, false), floor: price });
    }
  }

  class PartRefusal extends Error {}

  const create = () =>
    attempt(() =>
      db.transaction().execute(async (trx) => {
        const job = await trx
          .insertInto('jobs')
          .values({
            shop_id: shopId,
            source: body.source,
            booking_id: body.bookingId ?? null,
            order_id: body.orderId ?? null,
            customer_name: body.customerName,
            phone: body.phone ?? null,
            email: body.email ?? null,
            device_description: body.deviceDescription,
            problem_description: body.problemDescription,
            notes: body.notes ?? null,
            // Staff-set quote, exactly like the ground rules require — never
            // derived, never client-computed; just recorded as given by whoever
            // is looking at the device.
            quoted_price: quotedPrice,
            // Item 6: the SELECTION, never a price. The floor is recomputed from
            // these by 0082's trigger through repair_quote_price() — the same
            // function /admin/repair-pricing prices with — so there is no figure in
            // the request body anyone could lower.
            //
            // Spread only when a repair was actually picked, and that is a
            // deliberate deploy-safety choice rather than tidiness. 0082 must land
            // before this service does (the standing rule in CLAUDE.md), but if the
            // order ever slips, writing `device_id: null` unconditionally makes
            // PostgREST reject EVERY job creation with "could not find the
            // 'device_id' column" — the whole Add Job screen, not just the new
            // path. Verified on dev: with 0082 unapplied, the unconditional version
            // 400s a plain free-text job. This way a mis-ordered deploy costs only
            // catalogue-picked jobs, and it fails loudly on exactly the new feature.
            // (Still true in spirit: the insert only names what it has.)
            ...(picked
              ? {
                  repair_type_id: body.repairTypeId,
                  device_id: body.deviceId,
                  sub_type_id: body.subTypeId ?? null,
                }
              : {}),
            assigned_staff_id: req.user!.id,
            sms_updates: body.smsUpdates ?? true,
          })
          .returningAll()
          .executeTakeFirstOrThrow();

        // In the job's own transaction: a part that can't be fitted leaves no half-made job behind.
        for (const part of body.parts ?? []) {
          const refusal = await addPart(job.id, part, req.user!.id, trx);
          if (refusal) throw new PartRefusal(refusal);
        }
        return job;
      }),
    );

  let created: Awaited<ReturnType<typeof create>>;
  try {
    created = await create();
  } catch (err) {
    if (err instanceof PartRefusal) return res.status(409).json({ error: err.message });
    throw err;
  }
  const { data: row, error } = created;
  if (error) {
    const message = /Not enough stock/i.test(error.message)
      ? 'There isn’t enough stock of one of those parts.'
      : error.message;
    return res.status(400).json({ error: message });
  }
  // The 'booked in' text (0105) — after the insert, never holding up the response.
  notifyJobStageLater(row.id, req.user!.id);
  return res.status(201).json(toApiJob(row));
});

jobsRouter.get('/:id', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  const jobId = req.params.id ?? '';
  const row = isUuid(jobId)
    ? await db.selectFrom('jobs').selectAll().where('id', '=', jobId).executeTakeFirst()
    : undefined;
  if (!row) return res.status(404).json({ error: 'Job not found.' });
  return res.json(toApiJob(row));
});

/**
 * The true, live "what does this job still owe" — never jobs.deposit_amount,
 * which freezes once payment_status reaches 'paid' (0006_repairs.sql:483-486)
 * and can understate the real total from then on. See lib/jobPayments.ts.
 *
 * The payments panel reads this instead of the job's own (possibly stale)
 * depositAmount field; POST /:id/payments below uses the same helper to word
 * its refusal when an amount would overshoot. One source of truth for both,
 * not two calculations that can disagree.
 */
jobsRouter.get(
  '/:id/outstanding',
  requireStaff,
  requirePermission('jobs.manage'),
  async (req, res) => {
    const info = await getJobOutstanding(req.params.id!);
    if (!info) return res.status(404).json({ error: 'Job not found.' });
    return res.json(info);
  },
);

/**
 * Every status move goes through one UPDATE, and the schema's own
 * validate_job_status_transition trigger is what actually enforces the
 * whole state machine (legal moves, waiting_approval requiring a revised
 * quote, sent_back requiring mail-in + tracking, cancelled requiring a
 * reason and, for mail-in, a device-held answer). This route only shapes
 * the update payload from the request; it never re-implements the guard.
 */
jobsRouter.post('/:id/status', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  if (!isUuid(req.params.id ?? '')) return res.status(404).json({ error: 'Job not found.' });
  const parsed = jobStatusBodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const body = parsed.data;

  const patch: Record<string, unknown> = { status: body.status };

  if (body.status === 'waiting_approval') {
    if (body.revisedQuote === undefined) {
      return res
        .status(400)
        .json({ error: 'A revised quote is required to move a job to waiting_approval.' });
    }
    // Item 6, the second place a low quote could get in. A revision is
    // normally a cost overrun going UP, so this rarely bites — but a floor
    // enforced only on creation is bypassed in two clicks: create at the
    // floor, then "revise" to £5.
    const floor = await getJobQuoteFloor(req.params.id!);
    if (floor != null && body.revisedQuote < floor) {
      return res.status(409).json({ error: belowFloorMessage(floor, true), floor });
    }
    patch.revised_quote = body.revisedQuote;
  }

  if (body.status === 'in_progress' && body.approved) {
    // Leaving waiting_approval — record who approved the revised quote and
    // when, exactly what the trigger requires before it allows this move.
    patch.revised_quote_approved_by = req.user!.id;
    patch.revised_quote_approved_at = new Date().toISOString();
  }

  if (body.status === 'sent_back') {
    if (!body.returnTrackingNumber) {
      return res
        .status(400)
        .json({ error: 'A return tracking number is required to send a job back.' });
    }
    // Round 3 #2.2/#2.4: required for every move to sent_back, including a
    // cancelled job now being posted back (0051 relaxed the DB transition
    // for exactly that case) — the trigger enforces this too, this is just
    // the friendlier 400 ahead of it.
    if (!body.courier) {
      return res.status(400).json({ error: 'A courier name is required to send a job back.' });
    }
    patch.return_tracking_number = body.returnTrackingNumber;
    patch.courier = body.courier;
  }

  if (body.status === 'cancelled') {
    if (!body.cancellationReason) {
      return res.status(400).json({ error: 'A cancellation reason is required.' });
    }
    patch.cancellation_reason = body.cancellationReason;
    // A cancelled mail-in job must say where the device is (the database refuses otherwise); the screens
    // always send it, so an API caller that leaves it out gets the safe default: still with the shop.
    patch.device_returned = body.deviceReturned ?? false;
  }

  // Change brief, 2026-12-04 item 2. A job cannot be completed with no quote on it.
  //
  // Done is where the counter starts asking for money, so a job that reaches it
  // at zero has nothing to collect against — two real jobs went to Done at £0
  // and the shop could not take payment for either. The figure checked is
  // revised_quote ?? quoted_price, the same target getJobOutstanding uses for
  // the handover check below, so "quoted" means the same thing in both places.
  //
  // Null counts as unquoted too: "blank = on diagnosis" is a fair state on the
  // bench, but not once the repair is finished. A quote is set by moving the job
  // to waiting_approval (the client's "Ask customer"), which is where the floor
  // check already runs.
  if (body.status === 'done') {
    const quote = await getJobOutstanding(req.params.id!);
    if (quote && (quote.target === null || quote.target <= 0)) {
      return res.status(409).json({ error: NO_QUOTE_ON_DONE });
    }
  }

  // Change request item 14: the device does not leave with money still owed.
  //
  // 0081's jobs_validate_unpaid_handover is the load-bearing version of this —
  // it refuses the UPDATE whatever issues it. This is the friendlier one, a
  // step earlier, so the person at the counter gets a sentence with the figure
  // in it instead of a raised exception forwarded as a 409.
  //
  // Both exemptions are the trigger's, kept deliberately identical: a job that
  // was never quoted has no figure to check against (blank = on diagnosis is a
  // real state), and posting back a CANCELLED mail-in owes nothing — the
  // repair never happened, and any deposit goes back through create_refund().
  if (body.status === 'collected' || body.status === 'sent_back') {
    const current = isUuid(req.params.id)
      ? await db
          .selectFrom('jobs')
          .select('status')
          .where('id', '=', req.params.id)
          .executeTakeFirst()
      : undefined;

    if (current && current.status !== 'cancelled') {
      const info = await getJobOutstanding(req.params.id!);
      if (info && info.outstanding !== null && info.outstanding > 0) {
        const verb = body.status === 'collected' ? 'collected' : 'posted back';
        return res.status(409).json({
          error: `${info.reference} still owes ${formatPence(info.outstanding)}. Take the remaining payment before marking it ${verb}.`,
          outstanding: info.outstanding,
          target: info.target,
          paidTotal: info.paidTotal,
        });
      }
    }
  }

  // Cancelling a job gives back what the customer paid, in the same transaction as the status
  // move — so a job can never read "cancelled" while its money still sits in the day's takings,
  // and a refused move (the status trigger says no) refunds nothing. One refund per payment
  // method, recorded as a normal job refund: it nets the original payment out of that day's
  // revenue and out of the drawer's expected cash. (Before the day is closed that is all a "void"
  // needs to be; after it, it is the same refund, dated today.)
  const refundOnCancel = body.status === 'cancelled' && body.refundPayments !== false;
  const jobId = req.params.id ?? '';
  // The status before this call: a same-status update (marking a cancelled walk-in collected flips a flag)
  // must not text the customer the same stage again.
  const statusBefore = isUuid(jobId)
    ? (await db.selectFrom('jobs').select('status').where('id', '=', jobId).executeTakeFirst())
        ?.status
    : undefined;
  const refunded: { reference: string; tender: string; amount: number }[] = [];

  // Cancelling creates a refund for every payment taken, and the refund route itself needs returns.manage
  // (POST /pos/refunds). The same permission must hold here, or a jobs-only account could pay cash back out
  // of the drawer simply by cancelling a job. Cancelling a job with nothing paid needs nothing extra.
  if (refundOnCancel && !req.user!.permissions?.includes('returns.manage')) {
    const paidRow = await db
      .selectFrom('job_payments')
      .select('id')
      .where('job_id', '=', jobId)
      .limit(1)
      .executeTakeFirst();
    if (paidRow) {
      return res.status(403).json({
        error: 'This job has payments that would be refunded. Ask an admin to cancel it.',
      });
    }
  }

  const { data: row, error } = await attempt(() =>
    db.transaction().execute(async (trx) => {
      const updated = await trx
        .updateTable('jobs')
        .set(patch)
        .where('id', '=', jobId)
        .returningAll()
        .executeTakeFirst();
      if (!updated || !refundOnCancel) return updated;

      const [paid, back] = await Promise.all([
        trx
          .selectFrom('job_payments')
          .select((eb) => ['tender', eb.fn.sum<number>('amount').as('amount')])
          .where('job_id', '=', jobId)
          .groupBy('tender')
          .execute(),
        trx
          .selectFrom('refunds')
          .select((eb) => ['refund_tender as tender', eb.fn.sum<number>('amount').as('amount')])
          .where('job_id', '=', jobId)
          .groupBy('refund_tender')
          .execute(),
      ]);
      const returned = new Map(back.map((b) => [b.tender, Number(b.amount)]));
      for (const p of paid) {
        const due = Number(p.amount) - (returned.get(p.tender) ?? 0);
        if (due <= 0) continue;
        const made = await sql<{ id: string }>`
          select public.create_refund(
            p_staff_id => ${req.user!.id}::uuid,
            p_amount => ${due}::integer,
            p_refund_tender => ${p.tender}::tender_method,
            p_reason => ${`Job cancelled: ${body.cancellationReason}`},
            p_job_id => ${jobId}::uuid,
            p_original_tender => ${p.tender}::tender_method
          ) as id`.execute(trx);
        const refund = await trx
          .selectFrom('refunds')
          .select('reference')
          .where('id', '=', made.rows[0]!.id)
          .executeTakeFirstOrThrow();
        refunded.push({ reference: refund.reference, tender: p.tender, amount: due });
      }
      return updated;
    }),
  );

  if (error) return res.status(409).json({ error: error.message });
  if (!row) return res.status(404).json({ error: 'Job not found.' });
  // The text for the stage it has just reached (0105), after the move committed.
  if (statusBefore !== row.status) notifyJobStageLater(row.id, req.user!.id);
  // `refunds`: what must now be handed back, per payment method — the screen tells the counter.
  return res.json({ ...toApiJob(row), refunds: refunded });
});

/* ---- Texts to the customer (0105) ---------------------------------------- */

function toApiSms(row: Record<string, unknown>, staffNames: Map<string, string>) {
  return {
    id: row.id,
    status: row.status,
    state: row.state,
    reason: row.reason ?? null,
    toPhone: row.to_phone ?? null,
    body: row.body ?? null,
    staffName: row.staff_id ? (staffNames.get(row.staff_id as string) ?? null) : null,
    createdAt: row.created_at,
  };
}

async function smsHistory(jobId: string) {
  const rows = await db
    .selectFrom('job_sms_log as l')
    .leftJoin('staff as s', 's.id', 'l.staff_id')
    .selectAll('l')
    .select('s.name as staff_name')
    .where('l.job_id', '=', jobId)
    .orderBy('l.created_at', 'desc')
    .limit(50)
    .execute();
  const names = new Map(
    rows.filter((r) => r.staff_id).map((r) => [r.staff_id!, r.staff_name ?? '']),
  );
  return rows.map((r) => toApiSms(r, names));
}

/** Every text tried for this job, newest first — sent, failed, or skipped with why. */
jobsRouter.get('/:id/sms', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  const jobId = req.params.id ?? '';
  if (!isUuid(jobId)) return res.status(404).json({ error: 'Job not found.' });
  return res.json(await smsHistory(jobId));
});

/** Sends the text for the job's current stage again (after a failure, or a fixed number). */
jobsRouter.post(
  '/:id/sms/resend',
  requireStaff,
  requirePermission('jobs.manage'),
  async (req, res) => {
    const jobId = req.params.id ?? '';
    const exists = isUuid(jobId)
      ? await db.selectFrom('jobs').select('id').where('id', '=', jobId).executeTakeFirst()
      : undefined;
    if (!exists) return res.status(404).json({ error: 'Job not found.' });
    await notifyJobStage(jobId, req.user!.id);
    return res.json(await smsHistory(jobId));
  },
);

/** The customer's opt-out, changed on an existing job. */
jobsRouter.patch(
  '/:id/sms-updates',
  requireStaff,
  requirePermission('jobs.manage'),
  async (req, res) => {
    const parsed = jobSmsUpdatesBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    const jobId = req.params.id ?? '';
    const row = isUuid(jobId)
      ? await db
          .updateTable('jobs')
          .set({ sms_updates: parsed.data.smsUpdates })
          .where('id', '=', jobId)
          .returningAll()
          .executeTakeFirst()
      : undefined;
    if (!row) return res.status(404).json({ error: 'Job not found.' });
    return res.json(toApiJob(row));
  },
);

/**
 * Consumes stock the moment the part is fitted — add_job_part() calls
 * stock_consume(kind 'repair_part') and snapshots products.cost_price into
 * job_parts.unit_cost in the same call. That snapshot is what makes a later
 * cost change on the product not rewrite this job's recorded figure.
 */
jobsRouter.post('/:id/parts', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  const parsed = jobPartBodySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
  const body = parsed.data;
  const jobId = req.params.id ?? '';

  const { data: outcome, error } = await attempt(() => addPart(jobId, body, req.user!.id, db));
  if (error) {
    // The database names the product by id; a person at the bench needs its name.
    if (/Not enough stock/i.test(error.message) && 'productId' in body) {
      const product = await db
        .selectFrom('products')
        .select('name')
        .where('id', '=', body.productId)
        .executeTakeFirst();
      return res.status(409).json({
        error: `There isn’t enough stock of ${product?.name ?? 'that product'} to fit ${body.quantity}.`,
      });
    }
    return res.status(409).json({ error: error.message });
  }
  if (outcome) return res.status(409).json({ error: outcome });

  const parts = await listParts(jobId);
  return res.status(201).json(parts[parts.length - 1]);
});

jobsRouter.get('/:id/parts', requireStaff, requirePermission('jobs.manage'), async (req, res) => {
  const jobId = req.params.id ?? '';
  return res.json(isUuid(jobId) ? await listParts(jobId) : []);
});

/**
 * Takes a part off an open job: remove_job_part() (0131) puts the stock back where it came from, keeps a
 * record of who removed it and deletes the row, in one step. `stockReturned` can be less than the
 * quantity when a refund already restocked it or its variation is gone — the screen says so.
 */
jobsRouter.delete(
  '/:id/parts/:partId',
  requireStaff,
  requirePermission('jobs.manage'),
  async (req, res) => {
    const jobId = req.params.id ?? '';
    const partId = req.params.partId ?? '';
    if (!isUuid(jobId) || !isUuid(partId)) {
      return res.status(404).json({ error: 'Part not found.' });
    }
    const { data: stockReturned, error } = await attempt(() =>
      rpc<number>('remove_job_part', {
        p_job_id: jobId,
        p_part_id: partId,
        p_staff_id: req.user!.id,
      }),
    );
    if (error) return res.status(409).json({ error: error.message });
    return res.json({ stockReturned });
  },
);

/**
 * record_job_payment() enforces the deposit-not-over-price cap itself
 * (raises when cumulative payments would exceed the job's price) — surfaced
 * cleanly here, never re-derived, for every tender without exception.
 *
 * `body.amount` is the amount being RECORDED against the job, for every
 * tender including cash. The system deliberately has no notion of change:
 * whatever cash actually changes hands across the counter is the counter's
 * business, and the only figure this records is what the job was paid.
 * An amount over what's outstanding is a mistake, not an over-tender, and
 * is refused here exactly as it always was — there is nothing to clamp and
 * nothing to hand back.
 *
 * `getJobOutstanding` is still read first, but only to build the refusal
 * message from figures this handler holds itself rather than from
 * error.message. It never changes what gets recorded.
 */
jobsRouter.post(
  '/:id/payments',
  requireStaff,
  requirePermission('jobs.manage'),
  async (req, res) => {
    const parsed = jobPaymentBodySchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message });
    const body = parsed.data;

    const info = await getJobOutstanding(req.params.id!);
    if (!info) return res.status(404).json({ error: 'Job not found.' });

    const { data: paymentId, error } = await attempt(() =>
      rpc<string>('record_job_payment', {
        p_job_id: req.params.id,
        p_kind: body.kind,
        p_amount: body.amount,
        p_tender: body.tender,
        p_staff_id: req.user!.id,
      }),
    );

    if (error) {
      // The expected overrun — the amount would take cumulative payments
      // past the job's price. Built from data this handler already has in
      // `info`, never from error.message.
      return res.status(409).json({
        error: formatJobPaymentOverrun({
          reference: info.reference,
          attempted: body.amount,
          newTotal: info.paidTotal + body.amount,
          target: (info.target ?? 0) - info.discount,
        }),
      });
    }

    const row = await db
      .selectFrom('job_payments')
      .selectAll()
      .where('id', '=', paymentId)
      .executeTakeFirstOrThrow();

    return res.status(201).json({
      id: row.id,
      jobId: row.job_id,
      kind: row.kind,
      amount: row.amount,
      tender: row.tender,
      staffId: row.staff_id,
      at: row.at,
    });
  },
);
