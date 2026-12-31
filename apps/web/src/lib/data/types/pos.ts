import { z } from 'zod';
import { idSchema, isoDateSchema, isoDateTimeSchema } from './common';
import { moneySchema } from './pricing';

/**
 * POS checkout (item 8) — the counter sale. NO VAT anywhere (HARD RULE #3):
 * a price is a price, a total is a total.
 */

/** Tenders the counter accepts. Stripe is online-only — never a POS mode. */
export const posTenderSchema = z.enum(['cash', 'pos1', 'pos2', 'transfer']);
export type PosTender = z.infer<typeof posTenderSchema>;

export const saleLineSchema = z.object({
  /**
   * Change request item 10 — absent on a "Misc" line, a non-catalogue item
   * the till is selling once. `name` and `unitPrice` carry it instead,
   * because there is no product row to read them from, and the server sends
   * the line to complete_sale() with no lookup and no stock consumption.
   */
  productId: idSchema.optional(),
  /**
   * Change request item 10 — a CLIENT-SIDE cart key for a misc line, and
   * nothing else.
   *
   * The till keys a ticket line on (productId, variantId), which a misc line
   * has neither of; two "Cable" lines at different prices are two lines and
   * must stay two lines. This is generated in the browser when the line is
   * added, is never read by the server (the API's own schema drops unknown
   * keys) and is never stored.
   */
  miscId: z.string().optional(),
  /**
   * Round 5 Phase 4 #16. Which variant, when this line was one — null/absent
   * for every plain product. The route re-derives price/cost from it
   * server-side, same as productId; never trusted for money.
   */
  variantId: idSchema.nullable().optional(),
  name: z.string(),
  sub: z.string(),
  quantity: z.number().int().positive(),
  /** Price actually charged per unit (tier price when a bulk tier applied). */
  unitPrice: moneySchema,
  /** The normal shelf price, kept for the receipt's "you saved" honesty. */
  listPrice: moneySchema,
  /**
   * Unit cost at time of sale — drives the below-cost warning.
   *
   * Item 10: optional on a misc line, and blank is the point. The sale
   * completes now; the line is stored with a 0 placeholder and flagged, and
   * appears on the "needs a cost price" list until someone fills it in. A
   * deliberate 0 is a real zero and is not flagged.
   */
  costPrice: moneySchema.optional(),
  /** True when tiered bulk pricing set `unitPrice`. */
  tierApplied: z.boolean(),
});
/** On the till's ticket, a line can carry its exact total when a deal doesn't divide evenly. */
export type SaleLine = z.infer<typeof saleLineSchema> & { lineTotal?: number };

/**
 * A misc sale line still waiting for its cost price. Change request item 10.
 *
 * Not a new table — `sale_lines.cost_price_pending` already says which ones,
 * and a second store of the same fact is a second place for it to go stale.
 */
export const pendingCostLineSchema = z.object({
  id: idSchema,
  /** A till sale's misc line, or a misc part on a repair job. */
  kind: z.enum(['sale', 'job_part']),
  name: z.string(),
  quantity: z.number().int().positive(),
  unitPrice: moneySchema,
  lineTotal: moneySchema,
  soldAt: isoDateTimeSchema,
  saleId: idSchema.nullable(),
  saleReference: z.string().nullable(),
});
export type PendingCostLine = z.infer<typeof pendingCostLineSchema>;

/**
 * Change request item 5 — "would this card payment breach a limit?", asked
 * immediately before the card is run.
 *
 * `message` is the database's own sentence, from card_limit_breach(), so
 * what the till shows is word-for-word what the write would have raised. Two
 * differently-worded refusals for one rule is how staff learn to distrust
 * both of them.
 */
export const cardLimitCheckSchema = z.object({
  allowed: z.boolean(),
  message: z.string().nullable(),
});
export type CardLimitCheck = z.infer<typeof cardLimitCheckSchema>;

/** One portion of a (possibly split) payment. */
export const salePaymentSchema = z.object({
  tender: posTenderSchema,
  amount: moneySchema.positive(),
  /**
   * What the staff member typed off the card machine's receipt slip.
   *
   * Optional everywhere, by design (migration 0030): a busy counter will skip
   * it, and making it required would either block a finished sale or train
   * people to type junk. Absent on cash and transfer, which have no slip.
   *
   * Note this is only ever SENT — the sale returned by the API reuses this
   * schema and the API does not echo the reference back, so it is optional in
   * both directions.
   */
  reference: z.string().trim().min(1).optional(),
});
export type SalePayment = z.infer<typeof salePaymentSchema>;

export const saleInputSchema = z
  .object({
    lines: z.array(saleLineSchema).min(1, 'Nothing on the ticket'),
    /** Order-level discount in pence (already resolved from % or £ entry). */
    discount: moneySchema.min(0),
    /** Empty only when the discount brings the total to £0: there is nothing to take. */
    payments: z.array(salePaymentSchema),
    /**
     * Why this sale went through at or below cost — always optional, never
     * required to complete the sale (below-cost warns, it never blocks).
     */
    belowCostReason: z.string().trim().optional(),
    /** One per sale attempt, so a retry after a lost response cannot record the sale twice. */
    idempotencyKey: z.string().optional(),
  })
  .refine(
    (v) => {
      const subtotal = v.lines.reduce((s, l) => s + l.unitPrice * l.quantity, 0);
      const total = Math.max(0, subtotal - v.discount);
      const paid = v.payments.reduce((s, p) => s + p.amount, 0);
      return paid === total;
    },
    { message: 'Payments must add up to the total exactly', path: ['payments'] },
  );
export type SaleInput = z.infer<typeof saleInputSchema>;

export const saleSchema = z.object({
  id: idSchema,
  reference: z.string(), // "F01-SAL-061026001" — printed on the receipt
  lines: z.array(saleLineSchema),
  subtotal: moneySchema,
  discount: moneySchema,
  total: moneySchema,
  /** Combined cost of goods — kept for admin analytics, never on the receipt. */
  cost: moneySchema,
  payments: z.array(salePaymentSchema),
  at: isoDateTimeSchema,
  /** Why it went below cost, when it did. */
  belowCost: z.boolean().optional(),
  belowCostReason: z.string().nullable().optional(),
});
export type Sale = z.infer<typeof saleSchema>;

/**
 * The one sales figure employees may see (permission `sales.today`):
 * today's total and count. Deliberately contains NO history, margins or
 * breakdowns — those live behind `analytics.view`.
 */
export const todaySummarySchema = z.object({
  date: isoDateSchema,
  total: moneySchema,
  sales: z.number().int(),
});
export type TodaySummary = z.infer<typeof todaySummarySchema>;

/** One completed counter sale, as the employee's day panel lists it. */
export const todaySaleSchema = z.object({
  /**
   * Change request item 13 — what a same-day reprint is enqueued against.
   *
   * The list was reference-only, and a reference is not an id: the print
   * enqueue takes an entity id. Optional, so a report read before 0084
   * landed still parses; the reprint button is simply not offered on a sale
   * that has no id.
   */
  id: idSchema.optional(),
  reference: z.string(),
  at: isoDateTimeSchema,
  /** The sale total (all payment portions summed). */
  total: moneySchema,
  /** Which tenders paid for it — one entry per portion, in order taken. */
  tenders: z.array(posTenderSchema),
  description: z.string(),
});
export type TodaySale = z.infer<typeof todaySaleSchema>;

/** `GET /pos/past-sales`: old receipts at this shop. Never carries a cost, a profit or a day's total. */
export const pastSaleSchema = z.object({
  id: idSchema,
  kind: z.enum(['sale', 'refund']),
  reference: z.string(),
  at: isoDateTimeSchema,
  staffName: z.string().nullable(),
  /** Pence. A refund is negative. */
  total: moneySchema,
  items: z.array(z.object({ name: z.string(), quantity: z.number().int() })),
  tenders: z.array(posTenderSchema),
});
export type PastSale = z.infer<typeof pastSaleSchema>;

export const pastSalesPageSchema = z.object({
  items: z.array(pastSaleSchema),
  total: z.number().int(),
  limit: z.number().int(),
  offset: z.number().int(),
});
export type PastSalesPage = z.infer<typeof pastSalesPageSchema>;

/** Takings for one tender within the day. */
export const todayTenderSchema = z.object({
  tender: posTenderSchema,
  count: z.number().int(),
  total: moneySchema,
});
export type TodayTender = z.infer<typeof todayTenderSchema>;

/**
 * The employee day panel (permission `sales.today`). It mirrors the admin
 * overview in spirit — total, count, payment mix, the day's sales — but is
 * scoped HARD to today: no range picker, no history, no cost or margin. The
 * backend must not let this endpoint reach beyond the current trading day.
 */
export const todayReportSchema = z.object({
  date: isoDateSchema,
  total: moneySchema,
  /** DISTINCT sales (split payments count once), unlike TodaySummary.sales. */
  salesCount: z.number().int(),
  /** Average sale value, pence (0 when no sales). */
  averageSale: moneySchema,
  /** When the last sale went through — null before the first one. */
  lastSaleAt: isoDateTimeSchema.nullable(),
  /**
   * Change request item 7 — every payment method, sale payments AND job
   * payments. This used to be sale_payments only, which silently omitted
   * every cash repair deposit: money physically in the drawer that the
   * breakdown could not see. Same bug 0031 fixed in the day-close expected
   * figure, and 0010's today_takings_by_tender view has always been right.
   */
  byTender: z.array(todayTenderSchema),
  /** The narrower shop-only split, kept so nothing loses the question. */
  salesByTender: z.array(todayTenderSchema).default([]),
  /** Units, not lines — three of one case is three items sold. Item 7. */
  itemsSold: z.number().int().default(0),
  /**
   * Item 7. Approximate: nothing timestamps a job status change, so this
   * counts finished jobs last touched today. The printed sheet says so.
   */
  jobsCompleted: z.number().int().default(0),
  /** Repair money taken at the counter today. Item 7. */
  repairTakings: moneySchema.default(0),
  sales: z.array(todaySaleSchema),
});
export type TodayReport = z.infer<typeof todayReportSchema>;
