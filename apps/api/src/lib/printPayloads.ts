import { db } from './db.js';
import { findRule } from './promoPricing.js';
import { loadPromoRules } from './promotions.js';
import { isUuid } from './uuid.js';
import type { PrintTestVariant } from '../schemas.js';
import { loadTypes, variationLabel, type Options } from './variations.js';
import { pettyCashDay } from './pettyCash.js';
import { computeExpectedCash } from './cashDrawer.js';
import { cardMachineName, cardMachinesDay, storedCardMachines } from './cardMachines.js';
import { dayReportLines, refundsByMethod, type DayReportLine } from './dayReport.js';
import { todayReport } from './todayReport.js';
import { buildJobReceipt } from './jobReceipt.js';

/**
 * Building the frozen payload for a print job.
 * =========================================================================
 * Two rules, both load-bearing.
 *
 * 1. THE SERVER BUILDS IT. The till asks to print "the receipt for sale X".
 *    It never hands over content. A client that could post a finished payload
 *    could print any total it liked onto shop letterhead, which is the same
 *    class of hole as trusting a client-supplied amount.
 *
 * 2. IT FREEZES DATA, NOT PIXELS. This is a deliberate refinement of "frozen
 *    render snapshot" and worth being explicit about, because the obvious
 *    reading — freeze the finished bytes — is actively wrong here:
 *
 *      - Paper width, cut behaviour and especially CODEPAGE are still
 *        UNVERIFIED and live in shop_settings precisely so they can be
 *        corrected after the first test print. Bytes frozen against a wrong
 *        codepage would be permanently wrong, in every queued job, and
 *        unfixable without re-enqueuing.
 *      - A queued payload would be tens of kilobytes of opaque binary that
 *        nobody can inspect when something goes wrong at 5pm on a Saturday.
 *
 *    So the money, the names and the reference are frozen at enqueue — those
 *    are what a refund dispute turns on, and what must show what the customer
 *    was actually handed. Layout is applied at print time from current
 *    settings. A reprint shows the original figures in today's layout, which
 *    is the correct trade.
 *
 * Money stays integer pence all the way through. Pounds appear only when the
 * agent renders, never in here.
 *
 * NOTE ON SCOPE: the exact receipt LAYOUT (what sits where, the warranty
 * wording, the footer) belongs to the agent's renderers. What is decided here
 * is which facts get frozen.
 *
 * ---------------------------------------------------------------------------
 * WHAT IS DELIBERATELY *NOT* FROZEN, AND WHY
 * ---------------------------------------------------------------------------
 * These are content decisions, made once, here, rather than re-argued in each
 * renderer:
 *
 *   - A REFUND'S `reason` IS NOT PRINTED. It is free text a staff member typed
 *     for the shop's own record ("goodwill", "customer says faulty at 6 weeks").
 *     It is not written for the customer, and a receipt is the one document
 *     they keep and can quote back. The reason stays in `refunds.reason` and
 *     the audit log, where it belongs.
 *
 *   - `outside_window` / `window_override_by` ARE NOT PRINTED. Whether the
 *     owner waived the returns window is an internal control, not something to
 *     hand the customer in writing.
 *
 *   - STOCK, COST AND MARGIN NEVER APPEAR ON A SHELF LABEL. Client rule, and
 *     the shelf label is by definition the most public surface in the shop.
 *     `buildShelfLabel` selects the columns it needs by name and `cost_price`
 *     and `stock_qty` are not among them — the protection is that they are
 *     never loaded, not that a renderer remembers to skip them.
 */

export class PrintPayloadError extends Error {}

export interface SaleReceiptPayload {
  version: 1;
  kind: 'sale_receipt';
  /** Set on a repair's receipt, which prints with this layout (lib/jobReceipt.ts). Agents ignore it. */
  document?: 'job';
  reference: string;
  soldAt: string;
  staffName: string | null;
  lines: {
    name: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    tierApplied: boolean;
  }[];
  subtotal: number;
  discount: number;
  total: number;
  payments: {
    tender: string;
    amount: number;
    /** Frozen by 0032 — the machine's name at the time, not today's. */
    machineLabel: string | null;
    /** The slip reference staff typed in, when they did. */
    reference: string | null;
  }[];
}

export interface JobLabelPayload {
  version: 1;
  kind: 'job_label';
  reference: string;
  createdAt: string;
  customerName: string;
  /**
   * Nullable, because `jobs.phone` is (0006_repairs.sql). It was once typed as a plain
   * string while the column allowed null, and the agent's own schema required a string, so a job booked without a
   * phone number produced a label payload the agent could not parse — the
   * bench ticket simply never came out. Nullable here, handled in the renderer.
   */
  phone: string | null;
  deviceDescription: string;
  problemDescription: string;
  quotedPrice: number | null;
  paymentStatus: string;
  /**
   * Change request item 1. Both were already on the row and simply weren't
   * selected — the label has been printing without them since it existed.
   *
   * `source` is the one the bench actually needs: a mail-in device must never
   * be handed to whoever walks up to the counter, and the ticket on the device
   * was the only thing in the room that didn't say so.
   *
   * `notes` is the free-text job note — "back glass too, customer knows",
   * "battery swollen, do not charge". Nullable: most jobs have none.
   */
  source: 'walk_in' | 'mail_in' | 'online';
  notes: string | null;
}

/**
 * A refund. Money going back to a customer.
 *
 * TWO REFERENCES, not one, and they answer different questions:
 *   `reference`         — this refund's own REF- number (migration 0035)
 *   `originalReference` — the sale or order it was taken against
 *
 * Before 0035 only the second existed, so two partial refunds against one sale
 * printed identically and neither the shop nor the customer could say which
 * one they meant.
 *
 * TWO TENDERS, also not one. The client confirmed a refund can go back by a
 * different method than the sale came in on (a card sale refunded as cash).
 * The customer needs to know where their money actually went, and the drawer
 * only balances at close if both sides are on record.
 */
export interface RefundReceiptPayload {
  version: 1;
  kind: 'refund_receipt';
  reference: string;
  originalReference: string | null;
  /** 'sale' | 'order' — what `originalReference` points at, so the paper can say. */
  originalKind: 'sale' | 'order' | null;
  refundedAt: string;
  staffName: string | null;
  lines: {
    name: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }[];
  /** Positive pence. `refunds.amount` has a `> 0` check — this is money returned. */
  amount: number;
  /** How the money actually went back out. */
  refundTender: string;
  /** How the sale was originally paid, where known. Null for online orders. */
  originalTender: string | null;
}

/**
 * A trade-in payout. The shop BUYING a device from a customer.
 *
 * This is not a sale receipt with a minus sign. Nothing was sold, no returns
 * window applies, no repair warranty applies, and the money moved the other
 * way. The document exists so the customer has written proof of what they
 * handed over and what they were paid for it.
 */
export interface PayoutReceiptPayload {
  version: 1;
  kind: 'payout_receipt';
  /** BUY- series. Trade-in payouts have always had their own prefix (0007). */
  reference: string;
  paidAt: string;
  staffName: string | null;
  customerName: string;
  deviceLabel: string;
  /**
   * NEGATIVE, exactly as stored. Money out.
   *
   * Deliberately not flipped to a friendly positive here — `toApiPayout` in
   * sell.routes.ts made the same call for the same reason. The renderer takes
   * the absolute value and labels the direction in words, so the sign
   * convention is stated in exactly one place instead of being quietly lost
   * somewhere between the ledger and the paper.
   */
  amount: number;
  method: string;
  /** The online sell request this settles, when there was one. */
  sellRequestReference: string | null;
}

/**
 * A shelf label. The most public surface in the shop.
 *
 * `price` is the EFFECTIVE single-unit price from `resolve_sale_unit_price` —
 * the same function the till charges by — not `products.price`. A shelf label
 * showing £10 while the till rings £8 because a promotion is running is a
 * wrong-price complaint at the counter, and the shelf is where the customer
 * makes their decision.
 *
 * `bulkTiers` exists for the same reason: if the till WILL apply "3 for £24",
 * a label that only says "£10" understates the offer the shop is running.
 */
export interface ShelfLabelPayload {
  version: 1;
  kind: 'shelf_label';
  name: string;
  sub: string | null;
  /** Effective single-unit price, integer pence. */
  price: number;
  /** Manufacturer EAN/UPC. Null when the product has none — no barcode is drawn. */
  barcode: string | null;
  bulkTiers: { minQty: number; unitPrice: number }[];
  issuedAt: string;
  /**
   * A label template's own lines (Admin -> Labels), printed as designed: centred, the price line
   * large. Only on a template label; an agent that predates it ignores it and prints the fields
   * above (filled from the same template) in the shelf-label layout.
   */
  lines?: { text: string; size: 'sm' | 'md' | 'lg'; bold: boolean }[];
}

export interface TestPrintPayload {
  version: 1;
  kind: 'test_print';
  target: 'receipt' | 'label';
  variant: PrintTestVariant;
  issuedAt: string;
  /**
   * Set for the `barcode` and `label` variants only.
   *
   * The point of that test is not that bars appear — it is that the shop's own
   * Eyoyo EY-7130 reads them back as a REAL product. So the payload carries a
   * real product's name and barcode, and "pass" means the scanner finds that
   * product on the till. Machine-checked, not eyeballed.
   */
  product: { name: string; barcode: string } | null;
}

/**
 * The end-of-day summary staff print off the till (change request item 7).
 *
 * NOT a day close. `day_closes` is a locking, blind-count cash
 * reconciliation that ends the trading day; this ends nothing. The doc is
 * explicit that "End Day" must not lock the till, that staff keep selling
 * afterwards, and that printing again later gives an updated version — so
 * this is a snapshot of pos_today_report() at the moment the button was
 * pressed, and pressing it twice legitimately produces two different
 * documents. Frozen the same way every other payload is: the figures are
 * fixed at enqueue so the paper shows what was on screen, even if a sale
 * lands while the job is still in the queue.
 */
export interface DayReportPayload {
  version: 1;
  kind: 'day_report';
  /** The shop's trading day, from shop_day() — never the device's clock. */
  date: string;
  /** When the button was pressed. Two prints of one day differ by this. */
  issuedAt: string;
  staffName: string | null;
  total: number;
  salesCount: number;
  averageSale: number;
  /** Units, not lines — three of the same case is three items sold. */
  itemsSold: number;
  /**
   * Approximate. Nothing timestamps a job status change in this schema, so
   * this counts jobs in a finished state last touched today. The renderer
   * says so on the paper rather than presenting it as exact.
   */
  jobsCompleted: number;
  /** Repair money taken at the counter today, called out on its own. */
  repairTakings: number;
  /** Every payment method — sale payments AND job payments. See 0084. */
  byTender: { tender: string; count: number; total: number }[];
  /**
   * Petty cash, its own section apart from the takings (client changes Oct 2026 #7, 0121). Absent
   * before the cut-over day or for a report with no shop. Optional, so an older print agent that
   * doesn't know it still prints the rest.
   */
  pettyCash?: {
    opening: number;
    cashIn: number;
    cashOut: number;
    balance: number;
    /** What the day close counted in the tin; null while the day is still open. */
    counted: number | null;
  };
  /**
   * The cash drawer so far today, from the same calculation as the day close (lib/cashDrawer.ts):
   * the float, cash in and out, what should be there, and the count once the day is closed
   * (client bug report, 24 Oct 2026, item 5.2). Optional, like pettyCash, for older agents.
   */
  onlineOrdersWaiting?: number;
  cashDrawer?: {
    float: number;
    cashSales: number;
    cashRepairs: number;
    cashRefunds: number;
    cashPayouts: number;
    /** Petty cash in minus out, only before the petty-cash cut-over (0121); 0 after it. */
    pettyNet: number;
    expected: number;
    /** What the day close counted; null while the day is still open. */
    counted: number | null;
  };
  /**
   * Each card machine (0132): the live figure while the day is open, the close's own snapshot after.
   * Optional, like the sections above, for older agents.
   */
  cardMachines?: {
    name: string;
    sales: number;
    repairs: number;
    refunds: number;
    expected: number;
    /** What the machine said; null while the day is still open. */
    counted: number | null;
    reason: string | null;
  }[];
  /**
   * The whole paper below the heading, ready to print (lib/dayReport.ts). An agent from before it exists
   * ignores this and lays out the figures above itself, so both have to be sent.
   */
  lines?: DayReportLine[];
}

export type PrintPayload =
  | SaleReceiptPayload
  | RefundReceiptPayload
  | PayoutReceiptPayload
  | JobLabelPayload
  | ShelfLabelPayload
  | DayReportPayload
  | TestPrintPayload;

/** Which physical printer a kind belongs on. Not caller-supplied. */
export const TARGET_FOR_KIND = {
  sale_receipt: 'receipt',
  refund_receipt: 'receipt',
  payout_receipt: 'receipt',
  job_receipt: 'receipt',
  // Item 7 — a summary off the receipt printer, not the label roll.
  day_report: 'receipt',
  job_label: 'label',
  shelf_label: 'label',
  test_print: 'receipt',
} as const;

async function buildSaleReceipt(saleId: string): Promise<SaleReceiptPayload> {
  const sale = isUuid(saleId)
    ? await db
        .selectFrom('sales')
        .leftJoin('staff', 'staff.id', 'sales.staff_id')
        .select([
          'sales.reference',
          'sales.subtotal',
          'sales.discount',
          'sales.total',
          'sales.created_at',
          'staff.name as staff_name',
        ])
        .where('sales.id', '=', saleId)
        .executeTakeFirst()
    : undefined;
  if (!sale) throw new PrintPayloadError('That sale no longer exists.');

  const [lines, payments] = await Promise.all([
    db
      .selectFrom('sale_lines')
      .select(['name', 'quantity', 'unit_price', 'line_total', 'tier_applied'])
      .where('sale_id', '=', saleId)
      .orderBy('created_at')
      .execute(),
    db
      .selectFrom('sale_payments')
      .select(['tender', 'amount', 'machine_label', 'provider_reference'])
      .where('sale_id', '=', saleId)
      // A sale discounted to £0 is stored with a £0 cash row; "Cash £0.00" has no place on a receipt.
      .where('amount', '>', 0)
      .orderBy('created_at')
      .execute(),
  ]);

  return {
    version: 1,
    kind: 'sale_receipt',
    reference: sale.reference,
    soldAt: sale.created_at,
    staffName: sale.staff_name ?? null,
    lines: lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPrice: l.unit_price,
      lineTotal: l.line_total,
      tierApplied: l.tier_applied ?? false,
    })),
    subtotal: sale.subtotal,
    discount: sale.discount,
    total: sale.total,
    payments: payments.map((p) => ({
      tender: p.tender,
      amount: p.amount,
      machineLabel: p.machine_label ?? null,
      reference: p.provider_reference ?? null,
    })),
  };
}

async function buildJobLabel(jobId: string): Promise<JobLabelPayload> {
  const job = isUuid(jobId)
    ? await db
        .selectFrom('jobs')
        .select([
          'reference',
          'created_at',
          'customer_name',
          'phone',
          'device_description',
          'problem_description',
          'quoted_price',
          'payment_status',
          'source',
          'notes',
        ])
        .where('id', '=', jobId)
        .executeTakeFirst()
    : undefined;
  if (!job) throw new PrintPayloadError('That job no longer exists.');

  return {
    version: 1,
    kind: 'job_label',
    reference: job.reference,
    createdAt: job.created_at,
    customerName: job.customer_name,
    phone: job.phone ?? null,
    deviceDescription: job.device_description,
    problemDescription: job.problem_description,
    quotedPrice: job.quoted_price ?? null,
    paymentStatus: job.payment_status,
    // Item 1. Frozen here with everything else — a note edited after the label
    // was queued must not change what the printed ticket says it said.
    source: job.source,
    notes: job.notes ?? null,
  };
}

async function buildRefundReceipt(refundId: string): Promise<RefundReceiptPayload> {
  const refund = isUuid(refundId)
    ? await db
        .selectFrom('refunds')
        .leftJoin('staff', 'staff.id', 'refunds.staff_id')
        .leftJoin('sales', 'sales.id', 'refunds.sale_id')
        .leftJoin('orders', 'orders.id', 'refunds.order_id')
        .select([
          'refunds.reference',
          'refunds.amount',
          'refunds.refund_tender',
          'refunds.original_tender',
          'refunds.sale_id',
          'refunds.order_id',
          'refunds.created_at',
          'staff.name as staff_name',
          'sales.reference as sale_reference',
          'orders.reference as order_reference',
        ])
        .where('refunds.id', '=', refundId)
        .executeTakeFirst()
    : undefined;
  if (!refund) throw new PrintPayloadError('That refund no longer exists.');

  const lines = await db
    .selectFrom('refund_lines')
    .select(['name', 'quantity', 'unit_price'])
    .where('refund_id', '=', refundId)
    .orderBy('created_at')
    .execute();

  // The sale or order this came back against. One of the two, or neither.
  let originalReference: string | null = null;
  let originalKind: 'sale' | 'order' | null = null;
  if (refund.sale_id) {
    originalKind = 'sale';
    originalReference = refund.sale_reference ?? null;
  } else if (refund.order_id) {
    originalKind = 'order';
    originalReference = refund.order_reference ?? null;
  }

  return {
    version: 1,
    kind: 'refund_receipt',
    reference: refund.reference,
    originalReference,
    originalKind,
    refundedAt: refund.created_at,
    staffName: refund.staff_name ?? null,
    lines: lines.map((l) => ({
      name: l.name,
      quantity: l.quantity,
      unitPrice: l.unit_price,
      // Computed here rather than trusted from anywhere: the server computes
      // every money figure, and refund_lines stores only the unit price.
      lineTotal: l.unit_price * l.quantity,
    })),
    amount: refund.amount,
    refundTender: refund.refund_tender,
    originalTender: refund.original_tender ?? null,
  };
}

async function buildPayoutReceipt(payoutId: string): Promise<PayoutReceiptPayload> {
  // sell_request_reference is the customer's own online quote reference, when
  // this settles one. Lets them match the paper in their hand to the email
  // they were sent.
  const payout = isUuid(payoutId)
    ? await db
        .selectFrom('trade_in_payouts')
        .leftJoin('staff', 'staff.id', 'trade_in_payouts.staff_id')
        .leftJoin('sell_requests', 'sell_requests.id', 'trade_in_payouts.sell_request_id')
        .select([
          'trade_in_payouts.reference',
          'trade_in_payouts.created_at',
          'trade_in_payouts.customer_name',
          'trade_in_payouts.device_label',
          'trade_in_payouts.amount',
          'trade_in_payouts.method',
          'staff.name as staff_name',
          'sell_requests.reference as sell_request_reference',
        ])
        .where('trade_in_payouts.id', '=', payoutId)
        .executeTakeFirst()
    : undefined;
  if (!payout) throw new PrintPayloadError('That trade-in payout no longer exists.');

  return {
    version: 1,
    kind: 'payout_receipt',
    reference: payout.reference,
    paidAt: payout.created_at,
    staffName: payout.staff_name ?? null,
    customerName: payout.customer_name,
    deviceLabel: payout.device_label,
    amount: payout.amount,
    method: payout.method,
    sellRequestReference: payout.sell_request_reference ?? null,
  };
}

/**
 * A shelf label from a product — or, since Round 5 Phase 4 #16, from a
 * specific VARIANT of one. `entityId` is looked up against product_variants
 * first (same disambiguation-by-lookup pattern as the barcode-scan route in
 * admin.routes.ts) and falls back to products — no separate parameter was
 * worth adding to printEnqueueBodySchema for this, since a variant id and a
 * product id can never collide (both gen_random_uuid()).
 *
 * NOTE THE SELECT LISTS. `cost_price` and `stock_qty` are not in either one,
 * and that is the entire protection: they are never loaded, so no renderer
 * can leak them by forgetting to skip them. If you add a column here, ask
 * whether a customer standing in the shop may read it.
 */
/** A price line on a template: "£799", "£1,299.99". */
const PRICE_LINE = /^£\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?$/;

const lineSize = (v: unknown): 'sm' | 'md' | 'lg' => (v === 'sm' || v === 'md' ? v : 'lg');

/** A saved label template as a shelf-label payload, or null when the id is not a template. */
async function buildTemplateLabel(id: string): Promise<ShelfLabelPayload | null> {
  if (!isUuid(id)) return null;
  const row = await db
    .selectFrom('label_templates')
    .select(['lines', 'barcode_value'])
    .where('id', '=', id)
    .executeTakeFirst();
  if (!row) return null;
  const raw = Array.isArray(row.lines) ? (row.lines as unknown[]) : [];
  const lines = raw
    .map((l) => l as { text?: unknown; size?: unknown; bold?: unknown })
    .map((l) => ({
      text: typeof l.text === 'string' ? l.text.trim() : '',
      size: lineSize(l.size),
      bold: l.bold === true,
    }))
    .filter((l) => l.text);
  const barcode = row.barcode_value?.trim() || null;
  if (lines.length === 0 && !barcode) throw new PrintPayloadError('That label is empty.');

  // The same template as shelf-label fields, for an agent that doesn't know `lines` yet.
  const priceLine = lines.find((l) => PRICE_LINE.test(l.text));
  const m = priceLine ? PRICE_LINE.exec(priceLine.text) : null;
  const price = m
    ? Number(m[1]!.replace(/,/g, '')) * 100 + Number((m[2] ?? '0').padEnd(2, '0'))
    : 0;
  const others = lines.filter((l) => l !== priceLine);
  return {
    version: 1,
    kind: 'shelf_label',
    name: others[0]?.text ?? '',
    sub:
      others
        .slice(1)
        .map((l) => l.text)
        .join(' · ') || null,
    price,
    barcode,
    bulkTiers: [],
    issuedAt: new Date().toISOString(),
    lines,
  };
}

async function buildShelfLabel(entityId: string): Promise<ShelfLabelPayload> {
  if (!isUuid(entityId)) throw new PrintPayloadError('That product no longer exists.');
  const variant = await db
    .selectFrom('product_variants')
    .select(['product_id', 'options', 'barcode', 'price', 'name'])
    .where('id', '=', entityId)
    .executeTakeFirst();

  const productId = variant ? variant.product_id : entityId;

  const product = await db
    .selectFrom('products')
    .select(['name', 'sub', 'barcode', 'price', 'shop_id', 'category_id'])
    .where('id', '=', productId)
    .executeTakeFirst();
  if (!product) throw new PrintPayloadError('That product no longer exists.');

  // One costs its own price: a deal starts at two or more.
  const effectivePrice = variant ? variant.price : product.price;

  // The deal the till would apply. A label that says only "£10" while the till rings "3 for £24"
  // understates the shop's own offer. Two tiers is what fits legibly on 62mm.
  const rule = findRule(
    { productId, categoryId: product.category_id, quantity: 1, listPrice: effectivePrice },
    await loadPromoRules(product.shop_id),
  );
  const bulkTiers = [...(rule?.tiers ?? [])]
    .sort((x, y) => x.minQty - y.minQty)
    .slice(0, 2)
    .map((t) => ({ minQty: t.minQty, unitPrice: Math.round(t.totalPrice / t.minQty) }));

  const name = variant
    ? `${variant.name ?? product.name} — ${variationLabel(
        variant.options as Options,
        (await loadTypes(productId)).map((t) => t.name),
      )}`
    : product.name;

  return {
    version: 1,
    kind: 'shelf_label',
    name,
    sub: product.sub ?? null,
    price: effectivePrice,
    barcode: (variant ? variant.barcode : product.barcode) ?? null,
    bulkTiers,
    issuedAt: new Date().toISOString(),
  };
}

/** Which printer each test variant belongs on. */
const TARGET_FOR_TEST_VARIANT: Record<PrintTestVariant, 'receipt' | 'label'> = {
  width: 'receipt',
  cut: 'receipt',
  encoding: 'receipt',
  barcode: 'receipt',
  label: 'label',
};

/**
 * Which printer a job goes to.
 *
 * `test_print` is the only kind whose target is not fixed by the kind alone —
 * it can exercise either printer, which is the whole point of it. Everything
 * else is a lookup.
 */
export function resolveTarget(
  kind: keyof typeof TARGET_FOR_KIND,
  variant: PrintTestVariant | undefined,
): 'receipt' | 'label' {
  if (kind === 'test_print') return TARGET_FOR_TEST_VARIANT[variant ?? 'width'];
  return TARGET_FOR_KIND[kind];
}

/**
 * Change request item 7 — freeze today's figures for the printed End Day
 * report.
 *
 * Reads todayReport(), the SAME figures the "My day" panel on screen
 * reads. That is the whole design: the panel and the paper cannot disagree
 * about the day's takings, because there is one definition of them. The
 * doc's requirement that a later reprint show newer transactions comes free —
 * each press reads the function again.
 *
 * `staffId` is who pressed the button, resolved to a name here rather than
 * taken from the request, like every other staff attribution in this
 * codebase. Null is fine and prints nothing.
 */
async function buildDayReport(
  staffId: string | undefined,
  shopId: string | null,
): Promise<DayReportPayload> {
  const report = await todayReport(shopId).catch(() => null);
  if (!report) throw new PrintPayloadError('Could not read the day’s figures.');

  let staffName: string | null = null;
  if (staffId) {
    const staff = isUuid(staffId)
      ? await db.selectFrom('staff').select('name').where('id', '=', staffId).executeTakeFirst()
      : undefined;
    staffName = staff?.name ?? null;
  }

  const petty = shopId ? await pettyCashDay(shopId, report.date) : null;
  const drawer = shopId ? await computeExpectedCash(report.date, shopId) : null;
  const waiting = shopId
    ? await db
        .selectFrom('orders')
        .select((eb) => eb.fn.countAll<number>().as('n'))
        .where('fulfilment_shop_id', '=', shopId)
        .where('status', 'in', ['paid', 'ready'])
        .executeTakeFirst()
    : undefined;
  const closed = shopId
    ? await db
        .selectFrom('day_close')
        .select(['id', 'counted_amount', 'petty_cash_counted'])
        .where('shop_id', '=', shopId)
        .where('trading_day', '=', report.date)
        .executeTakeFirst()
    : undefined;
  const closedCards = closed ? (await storedCardMachines([closed.id])).get(closed.id) : undefined;
  const cards =
    closedCards ??
    (shopId
      ? (await cardMachinesDay(shopId, report.date)).map((m) => ({
          ...m,
          counted: null,
          reason: null,
        }))
      : []);

  const payload: DayReportPayload = {
    version: 1,
    kind: 'day_report',
    date: report.date,
    issuedAt: new Date().toISOString(),
    staffName,
    total: report.total,
    salesCount: report.salesCount,
    averageSale: report.averageSale,
    // Defaulted rather than required: these three arrive with 0084, and a
    // report printed against an older function body should still print.
    itemsSold: report.itemsSold ?? 0,
    jobsCompleted: report.jobsCompleted ?? 0,
    repairTakings: report.repairTakings ?? 0,
    byTender: report.byTender ?? [],
    ...(petty
      ? {
          pettyCash: {
            opening: petty.opening,
            cashIn: petty.cashIn,
            cashOut: petty.cashOut,
            balance: petty.expected,
            counted: closed?.petty_cash_counted ?? null,
          },
        }
      : {}),
    onlineOrdersWaiting: Number(waiting?.n ?? 0),
    ...(drawer
      ? {
          cashDrawer: {
            float: drawer.breakdown.floatOpen,
            cashSales: drawer.breakdown.cashSales,
            cashRepairs: drawer.breakdown.cashRepairs,
            cashRefunds: drawer.breakdown.cashRefunds,
            cashPayouts: drawer.breakdown.cashPayouts,
            pettyNet: drawer.breakdown.pettyIn - drawer.breakdown.pettyOut,
            expected: drawer.total,
            counted: closed?.counted_amount ?? null,
          },
        }
      : {}),
    ...(cards.length > 0
      ? {
          cardMachines: cards.map((m) => ({
            name: cardMachineName(m),
            sales: m.sales,
            repairs: m.repairs,
            refunds: m.refunds,
            expected: m.expected,
            counted: m.counted,
            reason: m.reason,
          })),
        }
      : {}),
  };
  const refunds = await refundsByMethod(shopId, report.date);
  return { ...payload, lines: dayReportLines(payload, cards, refunds) };
}

async function buildTestPrint(
  variant: PrintTestVariant,
  entityId: string | undefined,
): Promise<TestPrintPayload> {
  let product: { name: string; barcode: string } | null = null;

  // The two scannable variants need a real product, because the test is
  // "does the shop's scanner read this back as the right item", not "did bars
  // appear". Refused rather than degraded: a barcode test that silently prints
  // no barcode is a test that always passes.
  if (variant === 'barcode' || variant === 'label') {
    if (!entityId) {
      throw new PrintPayloadError(
        "Pick a product for this test — it prints that product's barcode so it can be scanned back on the till.",
      );
    }
    const data = isUuid(entityId)
      ? await db
          .selectFrom('products')
          .select(['name', 'barcode'])
          .where('id', '=', entityId)
          .executeTakeFirst()
      : undefined;
    if (!data) throw new PrintPayloadError('That product no longer exists.');
    if (!data.barcode) {
      throw new PrintPayloadError(
        `"${data.name}" has no barcode saved, so there is nothing to scan back. Pick a product with a barcode.`,
      );
    }
    product = { name: data.name, barcode: data.barcode };
  }

  return {
    version: 1,
    kind: 'test_print',
    target: TARGET_FOR_TEST_VARIANT[variant],
    variant,
    issuedAt: new Date().toISOString(),
    product,
  };
}

/**
 * A print payload is built from an id the caller names, so the record must belong to the shop the print
 * is for. Without this a member of one shop's staff who learned another shop's record id could print its
 * contents. A foreign record answers exactly like a missing one, so the check is not an existence oracle.
 */
const SHOP_TABLE_FOR_KIND = {
  sale_receipt: 'sales',
  refund_receipt: 'refunds',
  payout_receipt: 'trade_in_payouts',
  job_receipt: 'jobs',
  job_label: 'jobs',
} as const;

async function assertRecordInShop(
  kind: keyof typeof SHOP_TABLE_FOR_KIND | 'shelf_label',
  entityId: string,
  shopId: string | null,
): Promise<void> {
  if (!shopId || !isUuid(entityId)) return; // an unknown id fails in the builder with its own message
  const table = kind === 'shelf_label' ? 'products' : SHOP_TABLE_FOR_KIND[kind];
  const row =
    kind === 'shelf_label'
      ? // a shelf label can name a product or one of its variants
        await db
          .selectFrom('products')
          .select('shop_id')
          .where((eb) =>
            eb.or([
              eb('id', '=', entityId),
              eb(
                'id',
                'in',
                eb.selectFrom('product_variants').select('product_id').where('id', '=', entityId),
              ),
            ]),
          )
          .executeTakeFirst()
      : await db
          .selectFrom(table as 'sales')
          .select('shop_id')
          .where('id', '=', entityId)
          .executeTakeFirst();
  if (row && row.shop_id !== shopId) {
    throw new PrintPayloadError(
      kind === 'shelf_label' ? 'That product no longer exists.' : 'That record no longer exists.',
    );
  }
}

/** Build the frozen payload for a kind + entity. */
export async function buildPrintPayload(
  kind: keyof typeof TARGET_FOR_KIND,
  entityId: string | undefined,
  variant?: PrintTestVariant,
  /** The shop the print is for — a day report is that shop's figures. */
  shopId: string | null = null,
): Promise<PrintPayload> {
  switch (kind) {
    case 'sale_receipt':
      if (!entityId) throw new PrintPayloadError('A sale id is required for a sale receipt.');
      await assertRecordInShop('sale_receipt', entityId, shopId);
      return buildSaleReceipt(entityId);
    case 'refund_receipt':
      if (!entityId) throw new PrintPayloadError('A refund id is required for a refund receipt.');
      await assertRecordInShop('refund_receipt', entityId, shopId);
      return buildRefundReceipt(entityId);
    case 'payout_receipt':
      if (!entityId) throw new PrintPayloadError('A payout id is required for a payout receipt.');
      await assertRecordInShop('payout_receipt', entityId, shopId);
      return buildPayoutReceipt(entityId);
    case 'job_receipt': {
      if (!entityId) throw new PrintPayloadError('A job id is required for a job receipt.');
      await assertRecordInShop('job_receipt', entityId, shopId);
      const receipt = await buildJobReceipt(entityId);
      if (!receipt) throw new PrintPayloadError('That job no longer exists.');
      return receipt;
    }
    case 'job_label':
      if (!entityId) throw new PrintPayloadError('A job id is required for a job label.');
      await assertRecordInShop('job_label', entityId, shopId);
      return buildJobLabel(entityId);
    case 'shelf_label': {
      if (!entityId) throw new PrintPayloadError('A product id is required for a shelf label.');
      // A saved label template prints through the same kind (no new print_kind value, so no
      // migration). Templates belong to no shop; the job prints at the caller's shop.
      const template = await buildTemplateLabel(entityId);
      if (template) return template;
      await assertRecordInShop('shelf_label', entityId, shopId);
      return buildShelfLabel(entityId);
    }
    case 'day_report':
      // No entity id: the day is not a row, it is whatever shop_day() says
      // now. entityId is used here for the STAFF member whose name goes on
      // the paper — see buildDayReport.
      return buildDayReport(entityId, shopId);
    case 'test_print':
      return buildTestPrint(variant ?? 'width', entityId);
    default: {
      // Exhaustive: adding a kind to TARGET_FOR_KIND without a builder is a
      // compile error here rather than a 400 discovered at the counter.
      const unreachable: never = kind;
      throw new PrintPayloadError(`Print kind "${String(unreachable)}" has no payload builder.`);
    }
  }
}
