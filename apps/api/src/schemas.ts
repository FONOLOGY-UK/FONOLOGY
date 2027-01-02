import { z } from 'zod';
import { paginationFields } from './lib/pagination.js';
import { PERMISSIONS } from './lib/permissions.js';

/**
 * Request-body validation. Mirrors apps/web/src/lib/data/types/auth.ts
 * (signInInputSchema, signUpInputSchema) exactly — same field names, same
 * constraints — so the frontend's http.adapter.ts can send its existing
 * SignInInput/SignUpInput bodies unchanged.
 */

export const signInBodySchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8).max(200),
});

export const signUpBodySchema = z.object({
  name: z.string().trim().min(2),
  email: z.string().trim().email(),
  password: z.string().min(8).max(200),
});

export const emailBodySchema = z.object({
  email: z.string().trim().email(),
});

/** A one-time token from an emailed link (confirm email, reset password). */
export const tokenBodySchema = z.object({
  token: z.string().min(1).max(200),
});

export const passwordResetCompleteBodySchema = z.object({
  token: z.string().min(1).max(200),
  password: z.string().min(8, 'At least 8 characters').max(200, 'At most 200 characters'),
});

// Round 5 #30 — mirrors the frontend's customerAddressSchema (types/auth.ts).
export const customerAddressBodySchema = z.object({
  address: z.string().trim().min(1, 'Enter an address'),
  postcode: z.string().trim().min(1, 'Enter a postcode'),
});

// Round 5 Phase 3 #22 — the full address book. Same two real fields as
// Phase 1's single-address shape above (the checkout form still only
// collects one free-text line) plus a label and a default flag; mirrors
// the frontend's addressBookInputSchema (types/auth.ts).
export const addressBookInputBodySchema = z.object({
  label: z.string().trim().max(60).optional(),
  address: z.string().trim().min(1, 'Enter an address'),
  postcode: z.string().trim().min(1, 'Enter a postcode'),
  isDefault: z.boolean().optional(),
});

export const pinBodySchema = z.object({
  pin: z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits'),
});

// Round 5 Phase 2 #4 — null clears the override back to "use the shop
// default"; a number sets a personal one. Never a staff id in this body —
// the route this feeds always targets the caller's own row.
export const idleLockBodySchema = z.object({
  idleLockMinutes: z.number().int().positive().nullable(),
});

/** The favourite folder the till opens on for the caller (0119); null = All. */
export const tillFolderBodySchema = z.object({
  categoryId: z.string().uuid().nullable(),
});

/** Rows per page in Inventory for the caller (0134); 0 = All. */
export const inventoryPageSizeBodySchema = z.object({
  pageSize: z.union([z.literal(0), z.literal(10), z.literal(25), z.literal(50), z.literal(100)]),
});

export const scheduledPettyCashBodySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Choose a date'),
  amount: z.number().int().positive('Enter an amount'),
  note: z.string().trim().min(2, 'Say what this is for').max(500),
});

export const unlockBodySchema = z.object({
  pin: z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits'),
});

/**
 * Change request item 4 — switching the till to another member of staff.
 *
 * The account is named and the PIN is theirs. Nothing else: no permissions,
 * no role, no "make this an admin session" flag. What the resulting session
 * is allowed to do is decided entirely server-side — see the route, and
 * 0089 for why it is marked pos_only.
 */
export const staffSwitchBodySchema = z.object({
  staffId: z.string().uuid(),
  pin: z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits'),
});

/**
 * Mirrors apps/web's orderInputSchema (types/order.ts) exactly in SHAPE, so
 * a real request from http.adapter.ts validates — but every price-bearing
 * field on each line (`unitPrice`, `name`, `sub`, `slug`) is accepted here
 * only to satisfy the shape; none of it is ever read for money. The route
 * handler re-derives price, name and everything else from `productId`
 * against the database. See orders.routes.ts.
 */
export const orderLineBodySchema = z.object({
  productId: z.string().uuid('One of the items is not valid.'),
  // Round 5 Phase 4 #16: nullable AND optional — the frontend's CartLine
  // sends `variantId: null` explicitly for every non-variant line (never
  // omits the key), so `.optional()` alone rejected every real checkout
  // and till sale with "Expected string, received null" the moment this
  // shipped. Found and fixed in the post-launch pass. Threaded straight
  // through to create_order(), which re-derives price/name/cost from it
  // server-side exactly as it already does for productId; never trusted
  // for money.
  variantId: z.string().uuid('One of the items is not valid.').nullable().optional(),
  name: z.string().optional(),
  sub: z.string().optional(),
  slug: z.string().optional(),
  kind: z.string().optional(),
  unitPrice: z.number().optional(),
  quantity: z.number().int().positive(),
});

/**
 * Every UK postcode area (the letters at the start), plus the Channel Islands and the Isle of Man,
 * which the delivery zones cover. The shape check alone let "Hw1a1aa" through (a real order from
 * "Rawalpindi, Pakistan", 12 Nov 2026): "HW" looks like an area but no such area exists.
 * Two copies that must match: apps/api/src/schemas.ts and apps/web/src/lib/data/types/common.ts.
 */
const UK_POSTCODE_AREAS = new Set([
  'AB',
  'AL',
  'B',
  'BA',
  'BB',
  'BD',
  'BH',
  'BL',
  'BN',
  'BR',
  'BS',
  'BT',
  'CA',
  'CB',
  'CF',
  'CH',
  'CM',
  'CO',
  'CR',
  'CT',
  'CV',
  'CW',
  'DA',
  'DD',
  'DE',
  'DG',
  'DH',
  'DL',
  'DN',
  'DT',
  'DY',
  'E',
  'EC',
  'EH',
  'EN',
  'EX',
  'FK',
  'FY',
  'G',
  'GL',
  'GU',
  'GY',
  'HA',
  'HD',
  'HG',
  'HP',
  'HR',
  'HS',
  'HU',
  'HX',
  'IG',
  'IM',
  'IP',
  'IV',
  'JE',
  'KA',
  'KT',
  'KW',
  'KY',
  'L',
  'LA',
  'LD',
  'LE',
  'LL',
  'LN',
  'LS',
  'LU',
  'M',
  'ME',
  'MK',
  'ML',
  'N',
  'NE',
  'NG',
  'NN',
  'NP',
  'NR',
  'NW',
  'OL',
  'OX',
  'PA',
  'PE',
  'PH',
  'PL',
  'PO',
  'PR',
  'RG',
  'RH',
  'RM',
  'S',
  'SA',
  'SE',
  'SG',
  'SK',
  'SL',
  'SM',
  'SN',
  'SO',
  'SP',
  'SR',
  'SS',
  'ST',
  'SW',
  'SY',
  'TA',
  'TD',
  'TF',
  'TN',
  'TQ',
  'TR',
  'TS',
  'TW',
  'UB',
  'W',
  'WA',
  'WC',
  'WD',
  'WF',
  'WN',
  'WR',
  'WS',
  'WV',
  'YO',
  'ZE',
]);

/** A real-looking UK postcode: the right shape AND a postcode area that exists. */
export function isUkPostcode(raw: string): boolean {
  const v = raw.trim().toUpperCase().replace(/\s+/g, ' ');
  const m = /^([A-Z]{1,2})\d[A-Z\d]? ?\d[A-Z]{2}$/.exec(v);
  return !!m && UK_POSTCODE_AREAS.has(m[1]!);
}

export const orderInputBodySchema = z
  .object({
    // Red-team finding #4 (HIGH, confirmed — this was unbounded above min(1)
    // on both call sites: orderInputBodySchema and deliveryQuoteBodySchema,
    // the latter unauthenticated). 50 is a generous ceiling for a real
    // basket — every product/repair-part line in this shop's catalogue is a
    // phone, accessory, or repair, not a bulk-order SKU — while still
    // refusing an array sized to make delivery_quote()/create_order() do
    // needless work per request.
    lines: z.array(orderLineBodySchema).min(1).max(50),
    email: z.string().trim().email().max(254),
    firstName: z.string().trim().min(1).max(80),
    lastName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(1).max(20),
    // 'remote' removed (0021/B3 follow-up) — it was never a real choice, it's
    // a fact about the postcode the server derives. The customer picks speed
    // (collect/standard/next-day); the zone comes from delivery_quote().
    delivery: z.enum(['collect', 'standard', 'next-day']),
    address: z.string().max(300).optional(),
    postcode: z.string().trim().max(16).optional(),
    paymentMethod: z.enum(['stripe', 'clearpay']).optional(),
    // Accepted so a real request validates — deliberately never used to
    // compute a discount: the schema has no online discount-code redemption
    // path, by design (0005_orders.sql).
    verification: z
      .object({
        registrationDoc: z.string().min(1),
        licence: z.string().min(1),
      })
      .nullable()
      .optional(),
  })
  // The browser checks the postcode before it submits; the server must too, because anything can call the API.
  // Same pattern as the web's ukPostcodeSchema. Collection needs no address, so only delivery is checked.
  .refine((v) => v.delivery === 'collect' || isUkPostcode(v.postcode ?? ''), {
    message: 'Enter a valid UK postcode.',
    path: ['postcode'],
  });

/** POST /orders/delivery-quote — what create_order would actually charge. */
export const deliveryQuoteBodySchema = z.object({
  // Red-team finding #4 (HIGH, confirmed — this was unbounded above min(1)
  // on both call sites: orderInputBodySchema and deliveryQuoteBodySchema,
  // the latter unauthenticated). 50 is a generous ceiling for a real
  // basket — every product/repair-part line in this shop's catalogue is a
  // phone, accessory, or repair, not a bulk-order SKU — while still
  // refusing an array sized to make delivery_quote()/create_order() do
  // needless work per request.
  lines: z.array(orderLineBodySchema).min(1).max(50),
  delivery: z.enum(['collect', 'standard', 'next-day']),
  postcode: z.string().trim().max(16).optional(),
});

export const orderStatusBodySchema = z.object({
  status: z.enum(['pending', 'paid', 'ready', 'collected', 'shipped', 'cancelled']),
  // Only meaningful — and only required — when status is 'shipped'. The
  // route itself enforces that; kept optional here so every other
  // transition (which never carries these) still validates.
  courier: z.string().trim().min(1).optional(),
  trackingNumber: z.string().trim().min(1).optional(),
});

export const documentRejectBodySchema = z.object({
  reason: z.string().trim().min(1),
});

/**
 * Mirrors apps/web's saleInputSchema (types/pos.ts) in SHAPE. `unitPrice`,
 * `listPrice`, `costPrice`, `tierApplied` on each line are accepted so a
 * real request validates — never read. The route re-derives every one from
 * `products` and `resolve_sale_unit_price()`. `discount` IS a legitimate
 * staff-entered input here (till discounts are a real, till-only feature —
 * unlike checkout's promoCode) and is passed through; the schema's own
 * `sales_discount_not_over_subtotal` CHECK is what actually bounds it.
 */
export const saleLineBodySchema = z.object({
  /**
   * Change request item 10 — optional, because a "Misc" line has no product.
   *
   * Absent means a non-catalogue item: a one-off cable from the back, a part
   * off a dead handset, a service with no SKU. `name` and `unitPrice` become
   * REQUIRED in that case (the refine below), because nothing else can supply
   * them, and the route sends the line straight to complete_sale() without a
   * product lookup or a stock consumption.
   *
   * For every line that DOES name a product, nothing changes: name/unitPrice/
   * listPrice/costPrice are still accepted-and-ignored, and the route
   * re-derives all of them from `products`.
   */
  productId: z.union([z.literal(''), z.string().uuid('One of the items is not valid.')]).optional(),
  // Round 5 Phase 4 #16: nullable AND optional — the frontend's SaleLine
  // sends `variantId: null` explicitly for every non-variant line, never
  // omits it. `.optional()` alone made every till sale 400 with "Expected
  // string, received null" — fixed in the post-launch pass. The route
  // resolves pricing/cost against this specific variant when present —
  // see pos.routes.ts.
  variantId: z.string().uuid('One of the items is not valid.').nullable().optional(),
  name: z.string().optional(),
  sub: z.string().optional(),
  quantity: z.number().int().positive(),
  // Whole pence, never below zero. Only a misc line's price and cost are used (a catalogue line's are
  // re-derived from the product), and the till always sends whole pence. Without these a misc line at
  // 0.5p reached the database and came back as the till's catch-all error instead of a clear one.
  unitPrice: z
    .number()
    .int('Prices are whole pence.')
    .min(0, 'A price cannot be below £0.00.')
    .optional(),
  listPrice: z.number().optional(),
  costPrice: z
    .number()
    .int('Costs are whole pence.')
    .min(0, 'A cost cannot be below £0.00.')
    .optional(),
  tierApplied: z.boolean().optional(),
});

export const salePaymentBodySchema = z.object({
  tender: z.enum(['cash', 'pos1', 'pos2', 'transfer']),
  amount: z
    .number()
    .int('Amounts are whole pence.')
    .positive()
    .max(100_000_000, 'That amount is too large.'),
  // Slip reference off the card machine (0030). Optional on purpose — see
  // sale_payments.provider_reference. Never required, never validated for
  // shape: it is whatever the machine printed.
  reference: z.string().trim().min(1).max(120).optional(),
});

/**
 * Item 10. A line is either a catalogue line (productId) or a misc line
 * (name + unitPrice). "Neither" is the shape a bug produces, and it would
 * otherwise reach complete_sale() and raise there instead of here.
 *
 * costPrice stays optional on a misc line and that is the whole feature:
 * blank must not block the sale. The line is then stored with a 0 placeholder
 * and cost_price_pending = true, and shows up on the "needs a cost price"
 * list until someone fills it in.
 */
export const saleLineInputSchema = saleLineBodySchema.refine(
  (l) =>
    (l.productId != null && l.productId !== '') ||
    (typeof l.name === 'string' && l.name.trim().length > 0 && typeof l.unitPrice === 'number'),
  { message: 'A miscellaneous line needs a name and a price.' },
);

/** Recording the cost of a misc line after the fact. Item 10. */
export const saleLineCostBodySchema = z.object({
  costPrice: z.number().int().nonnegative(),
});

export const saleInputBodySchema = z.object({
  lines: z.array(saleLineInputSchema).min(1),
  discount: z
    .number()
    .int('Amounts are whole pence.')
    .min(0)
    .max(100_000_000, 'That amount is too large.'),
  /** Empty only for a sale discounted to £0; routes/pos/sales.ts refuses it on any other total. */
  payments: z.array(salePaymentBodySchema),
  belowCostReason: z.string().trim().optional(),
  /** One per sale attempt; a repeat returns the sale already made instead of making another (0110). */
  idempotencyKey: z.string().trim().min(8).max(100).optional(),
});

/** What the below-cost check needs of a ticket: its lines and its discount (pence). */
export const ticketCheckBodySchema = saleInputBodySchema.pick({ lines: true, discount: true });

export const returnLineBodySchema = z.object({
  productId: z.string().nullable(),
  // Round 5 Phase 4 #16: which variant, when the original line was one —
  // restocking on refund needs to credit the right shelf, not the parent's.
  variantId: z.string().uuid('One of the items is not valid.').nullable().optional(),
  name: z.string().trim().min(1),
  quantity: z.number().int().positive(),
  unitPrice: z.number(),
});

export const refundInputBodySchema = z.object({
  source: z.enum(['order', 'counter', 'no-receipt']),
  reference: z.string().trim().nullable(),
  lines: z.array(returnLineBodySchema),
  amount: z
    .number()
    .int('Amounts are whole pence.')
    .positive()
    .max(100_000_000, 'That amount is too large.'),
  reason: z.string().trim().min(3),
  tender: z.enum(['cash', 'pos1', 'pos2', 'transfer', 'stripe']),
  restock: z.boolean(),
  override: z.boolean(),
});

export const cashEntryInputBodySchema = z.object({
  kind: z.enum(['float-open', 'petty-in', 'petty-out']),
  amount: z
    .number()
    .int('Amounts are whole pence.')
    .positive()
    .max(100_000_000, 'That amount is too large.'),
  note: z.string().trim().min(2),
});

export const dayCloseBodySchema = z.object({
  // You cannot count negative physical money. `day_close.counted_amount >= 0`
  // enforces this in the database too, but reaching it means a 500 rather
  // than something the till operator can act on.
  countedAmount: z.number().int().nonnegative('Counted cash cannot be negative.'),
  /**
   * What is in the petty cash tin, counted separately from the drawer (0121). Required once petty
   * cash is its own pot; ignored on a day before that.
   */
  pettyCountedAmount: z
    .number()
    .int()
    .nonnegative('Counted petty cash cannot be negative.')
    .max(100_000_000, 'That amount is too large.')
    .optional(),
  /**
   * What each card machine's own end-of-day report says (0132). `expectedAmount` is only the figure the
   * form was showing: the server works it out again and refuses the close if the two differ, so a sale
   * made mid-count is noticed. Optional here so a tab left open from before gets a clear message.
   */
  cardMachines: z
    .array(
      z.object({
        tender: z.enum(['pos1', 'pos2']),
        expectedAmount: z.number().int(),
        // A machine's day can be below zero (only a refund of an earlier sale), so not `nonnegative`.
        countedAmount: z
          .number()
          .int()
          .min(-100_000_000, 'That amount is too large.')
          .max(100_000_000, 'That amount is too large.'),
        reason: z.string().trim().max(500, 'Keep the reason under 500 characters.').optional(),
      }),
    )
    .max(2)
    .optional(),
  note: z.string().trim().optional(),
});

/* ---- B5: repairs & trade-ins ------------------------------------------- */

/**
 * Mirrors apps/web's bookingInputSchema (types/repair.ts) in field names.
 * `address` is one free-text line, same pattern as B3's orders — stored
 * whole in address_line1, no city required (bookings.city was already
 * nullable, unlike orders' original city column — no migration needed here).
 */
export const bookingInputBodySchema = z.object({
  deviceId: z.string().min(1),
  repairId: z.string().min(1),
  /** The sub-type chosen (0109) — null for a Diagnosis-only repair. Priced on the server. */
  subTypeId: z.string().uuid().nullable(),
  name: z.string().trim().min(2),
  phone: z.string().trim().min(1),
  email: z.string().trim().email(),
  address: z.string().trim().min(4),
  postcode: z.string().trim().min(1),
  preferredContact: z.enum(['phone', 'email']),
  notes: z.string().max(1000).optional(),
});

/**
 * Job creation. The frontend's old Job model (4 linear statuses, hyphenated)
 * cannot represent the real, client-confirmed lifecycle (waiting_approval, cancellation with
 * device-held tracking, mail-in-vs-walk-in terminal states) at all. This
 * mirrors the schema's own shape directly.
 */
/** A stocked part, or a miscellaneous one: a name, and a cost only if it is known (0127). */
export const jobPartBodySchema = z.union([
  z.object({
    productId: z.string().uuid('That product is not valid.'),
    variantId: z.string().uuid().nullable().optional(),
    quantity: z.number().int().positive(),
  }),
  z.object({
    name: z.string().trim().min(2, 'Give the part a name').max(200),
    costPrice: z.number().int().nonnegative().nullable().optional(),
    quantity: z.number().int().positive(),
  }),
]);

export const jobCreateBodySchema = z.object({
  source: z.enum(['walk_in', 'mail_in', 'online']),
  bookingId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  customerName: z.string().trim().min(2),
  phone: z.string().trim().optional(),
  email: z.string().trim().email().optional(),
  deviceDescription: z.string().trim().min(2),
  problemDescription: z.string().trim().min(3),
  notes: z.string().max(1000).optional(),
  quotedPrice: z.number().int().nonnegative().nullable().optional(),
  /**
   * Which catalogue repair this job is, when staff picked one: the device,
   * the repair, and the sub-type (null for a Diagnosis-only repair). Never a price — the server
   * reads the device's own price for that choice, refuses one the device doesn't offer, and
   * records it as the quote when none is given.
   */
  repairTypeId: z.string().uuid().nullable().optional(),
  deviceId: z.string().uuid().nullable().optional(),
  subTypeId: z.string().uuid().nullable().optional(),
  /** Parts already known when the job is booked in: added in the same transaction as the job. */
  parts: z.array(jobPartBodySchema).max(50).optional(),
  /** 0105 — text the customer at each stage. Omitted = yes. */
  smsUpdates: z.boolean().optional(),
});

/** PUT /admin/notifications/sms/:status — one stage's text (0105). */
export const smsTemplateBodySchema = z.object({
  enabled: z.boolean(),
  body: z.string().trim().min(1, 'Write the text, or switch this stage off.').max(612),
});

/** PATCH /jobs/:id/sms-updates */
export const jobSmsUpdatesBodySchema = z.object({ smsUpdates: z.boolean() });

export const jobStatusBodySchema = z.object({
  status: z.enum([
    'new',
    'in_progress',
    'waiting_approval',
    'done',
    'sent_back',
    'collected',
    'cancelled',
  ]),
  // waiting_approval
  revisedQuote: z.number().int().nonnegative().optional(),
  // leaving waiting_approval back to in_progress (approving the revised quote)
  approved: z.boolean().optional(),
  // sent_back (mail-in only)
  returnTrackingNumber: z.string().trim().min(1).optional(),
  // Round 3 #2.2: required alongside returnTrackingNumber for sent_back.
  courier: z.string().trim().min(1).optional(),
  // cancelled
  cancellationReason: z.string().trim().min(1).optional(),
  deviceReturned: z.boolean().optional(),
  /**
   * Cancelling gives back what the customer paid (a refund per payment method), so the sale is
   * taken off the day's figures. Send false to keep it — a cancellation fee, a deposit forfeited.
   * Absent means refund.
   */
  refundPayments: z.boolean().optional(),
});

/**
 * Taking money for a repair at the till: the job, how the customer is paying, and what is let off.
 * A discount can come with no payment at all (100% off). `owed` is what the till showed when the
 * ticket was made: if the job owes something else by now, nothing is recorded.
 */
export const jobTillPaymentBodySchema = z
  .object({
    jobId: z.string().uuid(),
    payments: z.array(salePaymentBodySchema),
    discount: z.number().int().nonnegative().default(0),
    owed: z.number().int().optional(),
  })
  .refine((b) => b.payments.length > 0 || b.discount > 0, {
    message: 'Add a payment or a discount.',
  });

export const jobPaymentBodySchema = z.object({
  kind: z.enum(['deposit', 'balance']),
  amount: z.number().int().positive(),
  tender: z.enum(['cash', 'pos1', 'pos2', 'transfer']),
});

/** The job_status enum's own values, in pipeline order (0006 + 0012). */
export const JOB_STATUS_VALUES = [
  'new',
  'in_progress',
  'waiting_approval',
  'done',
  'sent_back',
  'collected',
  'cancelled',
] as const;

/**
 * Board list filters. Param names follow the only other filtered list in this
 * API (`GET /products`: `search`, `sort` with hyphenated sort values); the
 * filter *values* are the schema's own snake_case enums verbatim, so nothing
 * has to be mapped between the board and the database.
 *
 * `status` accepts a comma-separated set — a board renders several columns at
 * once and shouldn't need one request per column.
 */
export const jobListQuerySchema = z.object({
  status: z
    .string()
    .optional()
    .transform((s) =>
      s
        ? s
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined,
    )
    .refine(
      (arr) => !arr || arr.every((v) => (JOB_STATUS_VALUES as readonly string[]).includes(v)),
      { message: `status must be one or more of: ${JOB_STATUS_VALUES.join(', ')}` },
    ),
  source: z.enum(['walk_in', 'mail_in', 'online']).optional(),
  search: z.string().trim().optional(),
  sort: z.enum(['created-desc', 'created-asc', 'updated-desc']).default('created-desc'),
  ...paginationFields,
});

/** The sell_request_status enum's own values, in flow order (0007). */
export const SELL_REQUEST_STATUS_VALUES = [
  'submitted',
  'quoted',
  'accepted',
  'declined',
  'received',
  'paid',
  'rejected',
] as const;

/**
 * Trade-in staff queue filters. Same shape as the job board's: a
 * comma-separated status set so the queue can show several states at once,
 * and the schema's own enum values verbatim.
 */
export const sellRequestListQuerySchema = z.object({
  status: z
    .string()
    .optional()
    .transform((s) =>
      s
        ? s
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean)
        : undefined,
    )
    .refine(
      (arr) =>
        !arr || arr.every((v) => (SELL_REQUEST_STATUS_VALUES as readonly string[]).includes(v)),
      { message: `status must be one or more of: ${SELL_REQUEST_STATUS_VALUES.join(', ')}` },
    ),
  search: z.string().trim().optional(),
  sort: z.enum(['created-desc', 'created-asc', 'updated-desc']).default('created-desc'),
  ...paginationFields,
});

/** Mirrors apps/web's sellRequestInputSchema in field names. */
export const sellRequestBodySchema = z.object({
  deviceId: z.string().min(1).optional(),
  deviceOther: z.string().trim().optional(),
  condition: z.object({
    storage: z.string().min(1),
    // 'other' added — mirrors
    // apps/web's screenConditionSchema/bodyConditionSchema/networkStatusSchema.
    // The customer's own words for it live in `notes`, unconstrained; this
    // enum only needs a value meaning "see notes" instead of forcing one of
    // the fixed grades onto an answer that isn't any of them.
    screen: z.enum(['flawless', 'good', 'cracked', 'other']),
    body: z.enum(['flawless', 'good', 'worn', 'other']),
    powersOn: z.boolean(),
    network: z.enum(['unlocked', 'locked', 'other']),
    accessories: z.array(z.string()),
  }),
  name: z.string().trim().min(2),
  phone: z.string().trim().min(1),
  email: z.string().trim().email(),
  preferredContact: z.enum(['phone', 'email']),
  notes: z.string().max(1000).optional(),
});

export const sellQuoteBodySchema = z.object({
  amount: z.number().int().positive(),
});

// 'paid' deliberately excluded (client-readiness re-run, staging): this endpoint is the generic
// staff-driven move, not the payout flow. 'paid' must only ever be reached as a side effect of a
// real payout being recorded (trade_in_payouts_advance_sell_request, 0007_sell.sql) — allowing it
// here meant a request could be marked paid with no payout row behind it at all (found live:
// FNL-10454, status 'paid', quoted £67, zero matching trade_in_payouts rows).
//
// 'accepted' IS allowed, and dropping it was a real bug (change request item 9, reproduced on
// staging as FNL-10599: quote £100, click "Customer accepted" → 400 "Invalid enum value. Expected
// 'declined' | 'received' | 'rejected', received 'accepted'"). The commit that removed 'paid' took
// 'accepted' with it on the stated grounds that the admin UI never offers it — but
// NEXT_STATUSES.quoted in tradein-detail-view.tsx is ['accepted', 'declined'], so the button was
// right there and had been broken ever since. Two different things reach 'accepted' and both are
// legitimate: the customer's one-time emailed link (redeem_sell_acceptance_token) and a person in
// the shop recording that the customer said yes on the phone or at the counter. The DB's own
// transition guard already agrees — quoted → accepted is legal.
//
// 'submitted' and 'quoted' stay out: they are not forward moves, and a bare status write to
// 'quoted' would leave quoted_amount null and break sell_requests_quote_consistency. Quoting goes
// through POST /sell/requests/:id/quote, which sets the amount and the status together.
export const sellStatusBodySchema = z.object({
  status: z.enum(['accepted', 'declined', 'received', 'rejected']),
});

export const sellPayoutBodySchema = z.object({
  deviceLabel: z.string().trim().min(2),
  customerName: z.string().trim().min(2),
  amount: z.number().int().positive(), // stored negative — see sell.routes.ts
  method: z.enum(['cash', 'bank_transfer']),
  notes: z.string().max(500).optional(),
  /** An authorised person approves paying above the offer or beyond the drawer (returns.override). */
  override: z.boolean().optional(),
});

export const restockBodySchema = z.object({
  /**
   * Change request item 11 — the handset's IMEI.
   *
   * Optional: not every bought-in device is a phone, and a phone whose IMEI
   * is unreadable (smashed screen, no box, won't power on) must still be
   * possible to put on the shelf. No format check for the same reason — see
   * 0087. STAFF-ONLY: no public product response selects this column.
   */
  imei: z.string().trim().max(32).nullable().optional(),
  name: z.string().trim().min(2),
  // categories.id (FEATURE-05) — was a fixed 7-value enum; a restocked
  // device can now be filed under any category that exists, including one
  // an admin only just created. See migration 0045.
  categoryId: z.string().uuid('Choose a category'),
  resalePrice: z.number().int().positive(),
});

/* ---- B6: admin management ------------------------------------------------ */

const productKindEnum = z.enum(['accessory', 'vape', 'plate']);

/* ---- Product variations (0107) --------------------------------------------------------------- */
// Mirrors the frontend's types/variations.ts.

const hexColour = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/, 'Pick a swatch colour')
  .transform((v) => v.toLowerCase());

/** The required trio for a new variation (spec §5.1) — used when variations are generated. */
export const variationStartBodySchema = z.object({
  stockQty: z.number({ required_error: 'Enter a starting stock' }).int().nonnegative(),
  price: z
    .number({ required_error: 'Enter a selling price' })
    .int()
    .positive('Enter a selling price'),
  costPrice: z.number({ required_error: 'Enter a cost price' }).int().nonnegative(),
  /** A mobile phone's new variations each need their own IMEI, keyed by the variation's label. */
  imeis: z.record(z.string()).optional(),
});

/**
 * The whole option structure of a product, as the admin wants it. The server works out the
 * difference from what is saved: values and types without an `id` are new, a saved one missing
 * here is deleted (with its variations), a changed name is a rename. Array order is the
 * storefront order.
 */
export const variationStructureBodySchema = z.object({
  types: z
    .array(
      z.object({
        id: z.string().uuid().optional(),
        name: z.string().trim().min(1, 'Name the option, e.g. Colour').max(40),
        values: z
          .array(
            z.object({
              id: z.string().uuid().optional(),
              value: z.string().trim().min(1, 'An option value is empty').max(60),
              swatchHex: hexColour.nullable().optional(),
            }),
          )
          .min(1, 'Every option needs at least one value')
          .max(50),
      }),
    )
    .min(1, 'Add at least one option, e.g. Colour')
    .max(5, 'Five options at most'),
  /** Starting stock and prices for the variations this change creates. */
  newVariations: variationStartBodySchema.optional(),
  /** For an option type added to a product that already has variations: the value they take. */
  assignExisting: z.record(z.string().trim()).optional(),
  /** The new default, by its options, when this change deletes the current one. */
  newDefaultOptions: z.record(z.string()).optional(),
  /** Work out what would happen and change nothing. */
  dryRun: z.boolean().optional(),
});
export type VariationStructureBody = z.infer<typeof variationStructureBodySchema>;

/** One variation entered by hand: the name is the whole of what tells it apart. */
export const variationRowBodySchema = z.object({
  name: z.string().trim().min(1, 'Name the variation').max(60),
  barcode: z.string().trim().max(64).nullable().optional(),
  stockQty: z.number().int().min(0),
  price: z.number().int().positive('Enter a selling price'),
  costPrice: z.number().int().nonnegative(),
  imei: z.string().trim().max(32).nullable().optional(),
});
export type VariationRowBody = z.infer<typeof variationRowBodySchema>;

export const variationRowsBodySchema = z.object({
  rows: z.array(variationRowBodySchema).min(1).max(100),
});

export const variationRenameBodySchema = z.object({
  name: z.string().trim().min(1, 'Name the variation').max(60),
});

/**
 * Changes to one or many variations. Only the keys present change. For the optional details,
 * `null` means "go back to the parent's". Stock, selling price and cost price can be changed but
 * never blanked (spec §5.2).
 */
export const variationEditSchema = z
  .object({
    price: z.number().int().positive('Enter a selling price').optional(),
    costPrice: z.number().int().nonnegative('Enter a cost price').optional(),
    stockQty: z.number().int().nonnegative('Enter the stock (0 is fine)').optional(),
    isActive: z.boolean().optional(),
    lowStockAlert: z.boolean().optional(),
    lowStockThreshold: z.number().int().min(1).optional(),
    name: z.string().trim().min(1).max(200).nullable().optional(),
    description: z.string().trim().max(20_000).nullable().optional(),
    tag: z.string().trim().min(1).max(60).nullable().optional(),
    compatibility: z.string().trim().min(1).max(500).nullable().optional(),
    supplier: z.string().trim().min(2).max(120).nullable().optional(),
    images: z
      .object({
        mode: z.enum(['add', 'replace', 'inherit']),
        urls: z.array(z.string().url()).max(12),
      })
      .optional(),
  })
  .strict();

export const variationPatchBodySchema = variationEditSchema.extend({
  // What the row or pop-up showed when it opened (lib/stockEdits.ts) — one variation at a time only.
  stockQtyWas: z.number().int().nonnegative().optional(),
  costPriceWas: z.number().int().nonnegative().optional(),
  barcode: z.string().trim().max(64).nullable().optional(),
  // Like the barcode, an IMEI belongs to one handset: never part of a bulk change.
  imei: z.string().trim().max(32).nullable().optional(),
});

export const variationBulkBodySchema = z.object({
  variantIds: z.array(z.string().uuid()).min(1, 'Select at least one variation').max(200),
  // Barcode is left out on purpose: each variation needs its own (spec §6.3).
  set: variationEditSchema.refine((v) => Object.keys(v).length > 0, {
    message: 'Fill in at least one thing to change',
  }),
});

/**
 * Mirrors apps/web's productInputSchema (types/inventory.ts) in field names.
 * `supplier` stays a free-text NAME — resolved to the real `suppliers` table
 * by lookup-or-create in admin.routes.ts, since the schema replaced the old
 * free-typed string with a real FK. `buyInForm`/`images`/`tag`/`compatibility`
 * are accepted for shape compliance; several have no column to persist to.
 *
 * `categoryId` replaces the old fixed 7-value `category` enum (FEATURE-05,
 * migration 0045) — references categories.id, admin-editable rather than
 * fixed at build time.
 */
export const productInputBodySchema = z
  .object({
    name: z.string().trim().min(2),
    sub: z.string().trim().default(''),
    categoryId: z.string().uuid('Choose a category'),
    // Client decision #14 (post-launch): "Kind" is gone from the form —
    // categoryId IS the classification now. The server derives kind from
    // it automatically (derive_product_kind trigger, 0064); accepted here
    // ONLY so an older cached client payload that still sends it doesn't
    // fail validation, and never read again after this point.
    kind: productKindEnum.optional(),
    price: z.number().int().positive(),
    /**
     * The "Add to Master List" box. Absent on create means ticked: a new product joins the
     * master list (and so the website) unless staff untick it for a till-only product. Absent on
     * edit leaves it as it is.
     */
    addToMaster: z.boolean().optional(),
    costPrice: z.number().int().nonnegative(),
    stockQty: z.number().int().nonnegative(),
    /**
     * The stock and cost the edit form showed when it opened (lib/stockEdits.ts). Lets the server tell
     * a box left alone from a box changed, so saving a name fix no longer undoes a sale made meanwhile.
     */
    stockQtyWas: z.number().int().nonnegative().optional(),
    costPriceWas: z.number().int().nonnegative().optional(),
    restocking: z.boolean().optional(),
    supplier: z.string().trim().optional(),
    localBuying: z.boolean(),
    buyInForm: z.string().optional(),
    barcode: z.string().trim().optional(),
    /**
     * Change request item 11 — the handset identifier.
     *
     * Only ever set on a phone bought in through the trade-in flow, where
     * the restock endpoint captures it. Accepted here so a mistyped one can
     * be CORRECTED later; nullable so it can be cleared if it turns out the
     * product is not a phone at all.
     *
     * Staff-only. No public product response selects this column.
     */
    imei: z.string().trim().max(32).nullable().optional(),
    lowStockAlert: z.boolean(),
    lowStockThreshold: z.number().int().min(1),
    // Accepted for older clients and ignored: variations are switched on by sending
    // `variations` on create (or the structure endpoint later) and off by
    // DELETE /admin/products/:id/variations — never by flipping a flag on the product form.
    hasVariants: z.boolean().optional(),
    /** Create only: make this a variation product, generated in the same transaction. */
    variations: variationStructureBodySchema.omit({ dryRun: true }).optional(),
    /** Create only: a variation product entered line by line (client changes v2, 2.6). */
    variationRows: z.array(variationRowBodySchema).min(1).max(100).optional(),
    // Sellable at the till, absent from the storefront (0044, FEATURE-06).
    // Defaults false — same as the column's own default — so older callers
    // that don't send this keep today's behavior exactly.
    inStoreOnly: z.boolean().optional().default(false),
    // Round 5 #13: was an unconditional `.min(10)` — the admin form now hides
    // Description entirely for an in-store-only product (it's never shown
    // anywhere for one), so requiring 10 real characters here would refuse a
    // brand-new in-store-only product with no way to fix it short of
    // unticking the box first. The length check moves into the superRefine
    // below, conditional on inStoreOnly, matching product-dialog.tsx's own
    // client-side relaxation of the same rule.
    description: z.string().trim().max(20_000, 'The description is too long.'),
    tag: z.string().trim().optional(),
    compatibility: z.string().trim().optional(),
    // BUG-01: a bare filename here (the admin Photos field is a UI mock that
    // has never uploaded anything — see UploadField in field.tsx — it just
    // reads File.name off the picker) used to be accepted, written verbatim
    // into product_images.url, and only fail LATER when a client tried to
    // parse it back through productSchema's own `z.string().url()` — by which
    // point it had already taken down the entire catalog list for every
    // caller (storefront, POS, admin), not just this product. Validating it
    // here means a bad value is refused at the door, with a clear 400, before
    // it can ever reach the database at all.
    images: z.array(z.string().url()).optional(),
  })
  .superRefine((v, ctx) => {
    if (!v.inStoreOnly && v.description.length < 10) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A sentence or two for the product page',
        path: ['description'],
      });
    }
  });

export const stockAdjustBodySchema = z.object({ delta: z.number().int() });
export const stockReceiveBodySchema = z.object({
  quantity: z.number().int().positive(),
  unitCost: z.number().int().nonnegative(),
});

/**
 * Category create/edit (FEATURE-05, migration 0045). `slug` is deliberately
 * absent — the server derives it from `label` on create, same pattern as a
 * product's slug in POST /admin/products just below. Not re-derived on
 * rename (see the PUT route): the slug is the customer-facing/URL contract
 * (GET /products?category=<slug>), and changing it under a live filter link
 * would silently break it.
 *
 * `parentId` nests categories to any depth (0125). `showOnWebsite` off hides it, everything under
 * it and their products from the storefront.
 */
export const categoryInputBodySchema = z.object({
  label: z.string().trim().min(1, 'Enter a category name'),
  parentId: z.string().uuid().nullable().optional(),
  showOnWebsite: z.boolean().optional(),
});

// Mirrors the frontend's labelTemplateInputSchema (apps/web/src/lib/data/types/label.ts)
// exactly — no linkedProductId here because nothing in either app sets one yet
// (see the note on label_templates.linked_product_id in 0009_settings.sql).
export const labelTemplateBodySchema = z.object({
  name: z.string().trim().min(2, 'Name the template'),
  lines: z
    .array(
      z.object({
        text: z.string(),
        size: z.enum(['sm', 'md', 'lg']),
        bold: z.boolean(),
      }),
    )
    .min(1)
    .max(6),
  barcode: z.string().trim().nullable(),
});

// Mirrors the frontend's adminReviewInputSchema (apps/web/src/lib/data/types/review.ts).
// `text` here, not `body` — the wire shape matches the public Review type's
// own field name; toApiReview() in admin.routes.ts is what maps it onto the
// `body` column.
export const reviewInputBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a name'),
  device: z.string().trim().optional(),
  text: z.string().trim().min(1, 'Enter the review text'),
  rating: z.number().int().min(1).max(5),
  published: z.boolean(),
  sortOrder: z.number().int(),
});

// Round 5 Phase 4 #21. Deliberately separate from reviewInputBodySchema
// above — that's the client-authored homepage testimonial shape; this is
// what a customer submits about a specific product. product_reviews'
// own CHECK (0062) enforces the same length cap at the database, not just
// here — basic anti-spam per the task, belt and braces.
export const productReviewInputBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().min(1, 'Say a little about the product').max(2000),
});

// Round 4 #FEAT-01: the `devices` table (0006_repairs.sql) already existed
// and already fed both /repair/devices and /repair (via useDevices, also
// used by the sell-in flow) — this is the first admin write path for it.
// Mirrors the frontend's adminDeviceInputSchema (types/repair.ts).
export const deviceInputBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name'),
  brand: z.enum(['apple', 'samsung', 'pixel', 'other']),
  isActive: z.boolean(),
  /**
   * The device's whole price list (0109). Present = replaces what is saved; absent = left as it
   * is. A repair or sub-type left out is not offered on this device.
   */
  prices: z
    .array(
      z.object({
        repairTypeId: z.string().uuid(),
        /** Null for a Diagnosis-only repair's flat price. */
        subTypeId: z.string().uuid().nullable(),
        /** Ignored when a product is linked: the server reads that product's price itself. */
        price: z.number().int().nonnegative('A price cannot be negative'),
        /** The Inventory product (and its variation) this price follows (0134). */
        productId: z.string().uuid().nullish(),
        variantId: z.string().uuid().nullish(),
      }),
    )
    .max(2000)
    .optional(),
});

/** A repair sub-type (0109): Original, OEM, Copy, or a custom one. */
export const repairSubTypeBodySchema = z.object({
  name: z.string().trim().min(1, 'Name the sub-type').max(60),
  strap: z.string().trim().max(200).optional(),
  warranty: z.string().trim().max(60).optional(),
  sortOrder: z.number().int().optional(),
});

/**
 * A repair type — a definition only since 0109: no price. A Diagnosis-only
 * repair has no sub-types (any sent are ignored); every other one names the sub-types it comes in.
 */
export const repairTypeInputBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a repair name'),
  desc: z.string().trim().optional(),
  time: z.string().trim().optional(),
  isActive: z.boolean(),
  diagnosisOnly: z.boolean(),
  subTypeIds: z.array(z.string().uuid()).max(50).default([]),
});

// `promotionInputBodySchema` used to sit here, for the per-row promotion
// writes. Those routes are retired (see admin.routes.ts) because they could
// apply an offer to only some of its products, so the schema has gone with
// them. `unitPrice` was `.positive()` there, which also wrongly rejected a
// valid 0p tier.

/**
 * One promotion across many products, applied in a single transaction.
 * `groupId` absent = create; present = replace that promotion's rows.
 *
 * A tier's `unitPrice` may be 0 (a genuinely free item under a bulk deal) —
 * `promo_tiers.unit_price` allows it. `minQty >= 2` is the client-confirmed
 * rule that bulk pricing starts at two, and tiers always apply to multiples
 * of the SAME product — never a mixed basket.
 */
/**
 * Query for the payout ledger. `restocked` is tri-state on purpose: absent
 * means "all", so the screen can show everything, only the devices still
 * waiting to be priced for the shelf, or only the ones already on it.
 */
export const payoutListQuerySchema = z.object({
  restocked: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => (v === undefined ? undefined : v === 'true')),
  /**
   * The payouts belonging to one sell request.
   *
   * Needed because `search` cannot answer this: it matches a payout's OWN
   * `BUY-` reference, device label and customer name — never the sell
   * request's `FNL-` reference, which appears nowhere on the payout row. A
   * screen filtering by the request's reference would silently find nothing.
   */
  sellRequestId: z.string().uuid().optional(),
  search: z.string().trim().max(120).optional(),
  ...paginationFields,
});

export const promotionGroupBodySchema = z.object({
  groupId: z.string().uuid().optional(),
  label: z.string().trim().optional(),
  productIds: z.array(z.string().uuid()).default([]),
  /** Whole categories it covers, including whatever is under them and products added later (0126). */
  categoryIds: z.array(z.string().uuid()).default([]),
  /** Everything the offer covers counts towards the quantity together. */
  mixMatch: z.boolean().default(false),
  /**
   * The "which shops" boxes: where the offer runs. Absent means the caller's own shop. Each chosen
   * shop gets its OWN copy of the products (found through the master list); a shop that does not
   * stock one is skipped and reported. Only the owner can name shops other than their own.
   */
  shopIds: z.array(z.string().uuid()).min(1, 'Choose at least one shop').optional(),
  tiers: z
    .array(
      z.object({
        minQty: z.number().int().min(2, 'Bulk pricing starts at 2 or more'),
        // What that many cost together. 0 is valid; below 0 would be the shop paying people to
        // take stock away.
        totalPrice: z
          .number()
          .int('A tier price must be a whole number of pence')
          .nonnegative('A tier price cannot be negative'),
      }),
    )
    .min(1, 'Add at least one tier'),
  active: z.boolean().default(true),
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
});

/**
 * Mirrors apps/web's StaffInput (types/staff.ts) exactly — {name, role,
 * phone, email, active} — which has no password field at all (the mock
 * never creates a real account). `password` is accepted but optional; when
 * absent, admin.routes.ts generates a secure temporary one and returns it
 * ONCE in the response, same pattern as the sell-request acceptance token.
 */
export const staffCreateBodySchema = z.object({
  name: z.string().trim().min(2),
  email: z.string().trim().email(),
  password: z.string().min(8).max(200).optional(),
  /** Admin ("owner") or Staff ("employee"); there is no Manager role (client changes Oct 2026 #3). */
  role: z.enum(['owner', 'employee']),
  /** The shop they work in. Employees need one; an owner may have none. */
  shopId: z.string().uuid().nullable().optional(),
  // Required (not optional) — apps/web's Staff schema requires a real,
  // validated phone on every row, matching StaffInput's own ukPhoneSchema.
  phone: z
    .string()
    .trim()
    .regex(/^(?:\+?44|0)[\d\s-]{9,13}$/, 'Enter a valid UK phone number'),
  active: z.boolean().optional(),
});

export const staffUpdateBodySchema = z.object({
  /** Exactly what this person may do from now on. Only an admin may send it, never for themselves. */
  permissions: z.array(z.enum(PERMISSIONS)).optional(),
  name: z.string().trim().min(2).optional(),
  role: z.enum(['owner', 'employee']).optional(),
  /** Reassigning moves the person only: jobs and sales stay with the shop that took them. */
  shopId: z.string().uuid().nullable().optional(),
  phone: z
    .string()
    .trim()
    .regex(/^(?:\+?44|0)[\d\s-]{9,13}$/, 'Enter a valid UK phone number')
    .optional(),
  /**
   * `active` is the field name apps/web uses (and the one POST /admin/staff
   * already accepts on create). Update only ever read `isActive`, so the
   * roster's Active toggle sent `active`, had it silently stripped, and
   * changed nothing — a 200 that did no work. Both are accepted now;
   * `active` wins when both are sent.
   */
  active: z.boolean().optional(),
  isActive: z.boolean().optional(),
});

const goodsInQty = z
  .number({ invalid_type_error: 'Each quantity must be a number.' })
  .int('Each quantity must be a whole number.')
  .positive('Each quantity must be more than 0.')
  .max(100000);
/** Pence per item, as typed. Absent or null = keep the product's current cost. */
const goodsInUnitCost = z
  .number()
  .int('Costs are whole pence.')
  .nonnegative('A cost cannot be negative.')
  .max(100_000_000)
  .nullable()
  .optional();

/** One line of a delivery (0123). */
export const goodsInLineSchema = z.discriminatedUnion('type', [
  /** A product (or one of its variations): its quantity is added to stock. */
  z.object({
    type: z.literal('product'),
    productId: z.string().uuid(),
    variantId: z.string().uuid().nullable().optional(),
    qty: goodsInQty,
    unitCost: goodsInUnitCost,
    /** A barcode scanned that nothing had: it is registered on this product. */
    registerBarcode: z.string().trim().min(1).max(64).optional(),
    /** Several barcodes for this product (0124): each is registered on it (or on the variation). */
    registerBarcodes: z
      .array(z.string().trim().min(1).max(64))
      .max(20, 'Twenty barcodes per line at most.')
      .optional(),
  }),
  /** A barcode whose product isn't known yet: it waits in the "to link" list, no stock moves. */
  z.object({
    type: z.literal('barcode'),
    barcode: z.string().trim().min(1, 'Scan or type the barcode.').max(64),
    name: z.string().trim().max(200).optional(),
    qty: goodsInQty,
    unitCost: goodsInUnitCost,
  }),
  /** A typed note only (0108's kind of line). */
  z.object({
    type: z.literal('item'),
    name: z.string().trim().min(1, 'Every typed item needs a name.').max(200),
    qty: goodsInQty,
  }),
]);

/**
 * POST /pos/stock-intakes — a supplier delivery booked in at the till (0123): product lines that
 * add stock, barcodes waiting to be linked, typed notes; one optional price for the whole
 * delivery; optional supplier / reference / notes.
 */
export const stockIntakeBodySchema = z.object({
  supplierName: z.string().trim().max(120).optional(),
  supplierRef: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(500).optional(),
  lines: z.array(goodsInLineSchema).min(1, 'Add at least one item.').max(100),
  /** Pence, for the whole delivery. Absent or null = not given. */
  price: z.number().int().nonnegative('The price cannot be negative.').nullable().optional(),
});

/** POST /pos/goods-in/products — the quick "new product" form on Goods in (0123). */
export const goodsInProductBodySchema = z.object({
  name: z.string().trim().min(2, 'Give it a name.').max(200),
  categoryId: z.string().uuid('Choose a category.'),
  /** Selling price, pence. */
  price: z.number().int().nonnegative('The price cannot be negative.').max(100_000_000),
  /** The barcode on the box; absent with generateBarcode to mint a shop one. */
  barcode: z.string().trim().min(1).max(64).optional(),
  generateBarcode: z.boolean().optional(),
  /**
   * A mobile phone (Mobiles category or under): one IMEI per handset that arrived (client bug report,
   * 24 Oct 2026, item 3). Each becomes its own variation, named by its IMEI (0117).
   */
  imeis: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[0-9]{15}$/, 'Each IMEI must be 15 digits.'),
    )
    .max(50, 'Fifty handsets at a time at most.')
    .optional(),
});

/** POST /pos/goods-in/to-link/:id/link */
export const goodsInLinkBodySchema = z.object({
  productId: z.string().uuid(),
  variantId: z.string().uuid().nullable().optional(),
});

/** PATCH /admin/delivery/threshold — pence the goods must EXCEED for free mainland standard. */
export const deliveryThresholdBodySchema = z.object({
  freeDeliveryThreshold: z.number().int().nonnegative(),
});

/** PUT /admin/delivery/rates/:id */
export const deliveryRateBodySchema = z.object({
  price: z.number().int().nonnegative(),
  available: z.boolean(),
});

/**
 * POST /admin/delivery/prefixes — a whole area ("BT") or one district ("PH3", "KA27"). Never a
 * full postcode: delivery_zone_for() matches the outward code, its district or its area (0102).
 */
export const deliveryPrefixBodySchema = z.object({
  prefix: z
    .string()
    .trim()
    .transform((s) => s.toUpperCase().replace(/\s+/g, ''))
    .pipe(
      z
        .string()
        .regex(
          /^[A-Z]{1,2}([0-9]{1,2}[A-Z]?)?$/,
          'Enter a postcode area like "BT" or a district like "PH3".',
        ),
    ),
  zoneId: z.string().uuid(),
});

/** Mirrors apps/web's ShopSettings. */
export const settingsPatchBodySchema = z.object({
  // Sane ceilings: a slip like 100000 days or a lock that never fires must be refused, not saved.
  returnWindowDays: z
    .number()
    .int()
    .min(0)
    .max(730, 'The return window can be at most 730 days.')
    .optional(),
  idleLockMinutes: z
    .number()
    .int()
    .min(1)
    .max(1440, 'The idle lock can be at most 1440 minutes (24 hours).')
    .optional(),
  floatTarget: z
    .number()
    .int()
    .min(0)
    .max(1_000_000, 'The float can be at most £10,000.')
    .optional(),
  shopName: z.string().trim().min(1).optional(),
  shopAddress: z.string().trim().optional(),
  shopPhone: z.string().trim().optional(),
  shopEmail: z.string().trim().email().optional(),
  openingHours: z.array(z.record(z.string(), z.unknown())).optional(),
  socialLinks: z.record(z.string(), z.unknown()).optional(),
  nextDayCutoffTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Enter the cut-off as a time, e.g. 14:00.')
    .optional(),
  belowCostPromptsForReason: z.boolean().optional(),
  idDocumentRetentionDays: z
    .number()
    .int()
    .min(1)
    .max(3650, 'Retention can be at most 3650 days.')
    .optional(),
  receiptHeaderText: z.string().trim().nullable().optional(),
  receiptFooterText: z.string().trim().nullable().optional(),
  customerEmailTemplates: z.record(z.string(), z.unknown()).optional(),
  /**
   * Change request item 5 — the six card limits.
   *
   * `.nullable()` as well as `.optional()`, and the two mean different
   * things here: omitted = leave this limit as it is, explicit null = CLEAR
   * it, i.e. no limit. A settings form that only ever omits could never turn
   * a limit back off.
   */
  card1DailyLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
  card1WeeklyLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
  card1MonthlyLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
  card2DailyLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
  card2WeeklyLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
  card2MonthlyLimit: z.number().int().min(0).max(100_000_000).nullable().optional(),
});

/**
 * Item 5 — "would this card payment breach a limit?", asked before the card
 * is run. Only the two card tenders can breach one; anything else is
 * answered "allowed" by card_limit_breach() itself.
 */
/**
 * Change request item 2 — the "1-3 missing details" the pop-up collects.
 *
 * Nothing the booking already carries is here. The customer's name, phone,
 * email, device, repair type, tier and notes are read from the request row
 * by convert_booking_to_job(); a client that could send those could rewrite
 * the customer's own submission on its way to the bench.
 *
 * Which keys are REQUIRED is not decided here either — it is per repair
 * type, in repair_types.conversion_required_fields, and the function
 * enforces it. This schema only says what shape an answer may take.
 */
export const bookingConvertBodySchema = z.object({
  quotedPrice: z.number().int().nonnegative().nullable().optional(),
  intakeDetails: z.record(z.string(), z.string().trim().max(500)).optional(),
  /** 0105 — text the customer at each stage of the new job. Omitted = yes. */
  smsUpdates: z.boolean().optional(),
});

export const cardLimitCheckBodySchema = z.object({
  tender: z.enum(['pos1', 'pos2']),
  amount: z.number().int().positive(),
});

export const analyticsQueryBodySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

/**
 * GET /reports/transactions (FEATURE-13, Counter Sales view). Extends the
 * plain date range with the two extra filters staff asked for. `staffId` is
 * a plain uuid — a transaction with no staff_id (e.g. an unattended online
 * order) simply never matches a staffId filter, which is correct, not a bug.
 */
export const transactionsQueryBodySchema = analyticsQueryBodySchema.extend({
  staffId: z.string().uuid().optional(),
  // The schema's real tender_method enum (0006) — no 'stripe' here. A refund
  // taken back out against an original Stripe payment is always remapped to
  // 'transfer' before it's stored (see pos.routes.ts), so 'stripe' can never
  // actually appear in this column and offering it as a filter would just
  // silently match nothing.
  tender: z.enum(['cash', 'pos1', 'pos2', 'transfer']).optional(),
  /** Paged requests only: matches the reference or the plain-English description. */
  search: z.string().trim().max(100).optional(),
});

/** GET /pos/past-sales: one shop day (or any day) and words to look for on the receipt. */
export const pastSalesQuerySchema = z.object({
  ...paginationFields,
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'The date must be YYYY-MM-DD.')
    .optional(),
  search: z.string().trim().max(100).optional(),
});

/* ---------------------------------------------------------------------------
 * Print queue (0033)
 * ------------------------------------------------------------------------ */

export const printTargetSchema = z.enum(['receipt', 'label']);
export const printJobKindSchema = z.enum([
  'sale_receipt',
  'refund_receipt',
  'payout_receipt',
  // A repair's receipt. Stored and sent to the agent as a sale_receipt (lib/jobReceipt.ts).
  'job_receipt',
  // Change request item 7 — the End Day summary. A receipt-printer job.
  'day_report',
  'job_label',
  'shelf_label',
  'test_print',
]);

/**
 * Enqueue body.
 *
 * Note what is ABSENT: there is no payload field. The caller names a KIND and
 * an entity, and the server loads that entity and renders the snapshot itself.
 * A client that could post a finished payload could print any total it liked
 * onto shop letterhead, which walks straight through the standing rule that
 * the server computes every money figure.
 *
 * `dedupeKey` is caller-supplied and that is fine — it is an idempotency
 * token, not a value anyone is trusted about. Worst case a caller reuses one
 * and gets a no-op.
 */
/**
 * Which diagnostic a `test_print` produces.
 *
 * These are not decorative. Each one is designed so that a PHOTOGRAPH taken in
 * the shop proves or disproves exactly one of the assumptions this build could
 * not verify without the hardware — see the header of lib/printPayloads.ts.
 * A single generic "test page" would prove only that something printed.
 */
export const printTestVariantSchema = z.enum([
  /** Is the paper really 80mm? A right-edge marker that is simply absent at 58mm. */
  'width',
  /** Does the cut land in the right place? Text above and below it. */
  'cut',
  /** Does this clone render the configured codepage? The pound sign is the one that bites. */
  'encoding',
  /** Does a receipt barcode scan back to the right product on the shop's own scanner? */
  'barcode',
  /** The label printer: roll size, alignment and a scannable barcode. */
  'label',
]);
export type PrintTestVariant = z.infer<typeof printTestVariantSchema>;

export const printEnqueueBodySchema = z.object({
  kind: printJobKindSchema,
  /**
   * The sale / refund / payout / job / product this print is about.
   *
   * Never content — an id. A client that could post a finished payload could
   * print any total it liked onto shop letterhead.
   *
   * Optional only because three of the five test variants need no entity. The
   * `barcode` and `label` variants DO need one (a product), and
   * buildPrintPayload refuses them without it.
   */
  entityId: z.string().uuid().optional(),
  /** `test_print` only; ignored for every other kind. Defaults to `width`. */
  variant: printTestVariantSchema.optional(),
  dedupeKey: z.string().trim().min(1).max(200),
});

export const printClaimQuerySchema = z.object({
  target: printTargetSchema.optional(),
  /** Seconds the agent asks to hold the lease for. Server clamps it. */
  leaseSeconds: z.coerce.number().int().min(10).max(300).optional(),
  /** Long-poll budget in seconds. Server clamps it. */
  waitSeconds: z.coerce.number().int().min(0).max(30).optional(),
});

/**
 * `reachedPrinter` is the single most important boolean in this system.
 *
 * false — the agent never got bytes out (printer offline, transport threw
 *         before writing). Safe to requeue: nothing can have printed.
 * true  — bytes were written, or MAY have been. The receipt path must now
 *         stop and ask a human, because nobody can tell from here whether
 *         paper came out.
 *
 * The agent decides this from its own on-disk marker, written immediately
 * before the first byte and cleared after a successful ack.
 */
export const printFailBodySchema = z.object({
  reachedPrinter: z.boolean(),
  error: z.string().trim().max(2000).optional(),
});

export const printResolveBodySchema = z.object({
  /** 'printed' = a human looked at the paper. 'reprint' = send it again. */
  outcome: z.enum(['printed', 'reprint']),
});

export const printHeartbeatBodySchema = z.object({
  agentVersion: z.string().trim().max(50).optional(),
  /**
   * Random per INSTALLATION. Two PCs running a copied token share one agent
   * row but report different instance ids — the only way that case is
   * detectable at all.
   */
  instanceId: z.string().trim().min(1).max(100),
  devices: z
    .array(
      z.object({
        target: printTargetSchema,
        status: z.enum(['ok', 'warning', 'error', 'unknown']),
        detail: z.string().trim().max(500).nullable().optional(),
      }),
    )
    .max(2)
    .optional(),
});

/**
 * The Windows printer names a shop's agent prints to (Admin -> Printers). Exactly as Windows shows
 * them; null = that printer isn't set up yet, and the agent refuses that kind of job.
 */
const windowsPrinterName = z
  .string()
  .trim()
  .max(200)
  .refine(
    (v) =>
      ![...v].some(
        (ch) => ch.charCodeAt(0) < 32 || [',', '!', String.fromCharCode(92)].includes(ch),
      ),
    'That is not a valid Windows printer name.',
  )
  .transform((v) => (v === '' ? null : v))
  .nullable();
export const printerNamesBodySchema = z.object({
  label: windowsPrinterName,
  receipt: windowsPrinterName,
});

export const printAgentCreateBodySchema = z.object({
  name: z.string().trim().min(2).max(80),
  /** Make this the leasing agent. Demotes any existing primary. */
  primary: z.boolean().optional(),
});
