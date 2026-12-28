import { z } from 'zod';
import { idSchema, isoDateSchema } from './common';
import { moneySchema } from './pricing';
import { productCategoryIdSchema } from './product';
import { tenderSchema } from './finance';
import { jobStatusSchema } from './job';

/**
 * Analytics (item 7, Analytics module + Reports). Everything here is DERIVED —
 * the backend aggregates settled transactions into this
 * summary for a date range. The UI never aggregates raw rows itself, so
 * they are computed server-side without touching a component.
 */

/** Inclusive date range the dashboard is looking at. */
export const analyticsQuerySchema = z.object({
  from: isoDateSchema,
  to: isoDateSchema,
});
export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

/**
 * `GET /reports/transactions`'s query — the date range plus the two filters
 * FEATURE-13 (Counter Sales view) asked for. Distinct from `AnalyticsQuery`
 * because `/reports/analytics` doesn't take either of these.
 */
export const transactionsQuerySchema = analyticsQuerySchema.extend({
  staffId: z.string().optional(),
  tender: tenderSchema.exclude(['stripe']).optional(),
});
export type TransactionsQuery = z.infer<typeof transactionsQuerySchema>;

/** One bucket of the revenue series. Bucket size is the adapter's choice —
 *  daily for short ranges, monthly for long ones (`bucket` says which). */
export const revenuePointSchema = z.object({
  /** Bucket start date. */
  date: isoDateSchema,
  /** Short axis label, e.g. "Mon 14" or "Mar". */
  label: z.string(),
  shop: moneySchema,
  repair: moneySchema,
});
export type RevenuePoint = z.infer<typeof revenuePointSchema>;

export const categoryRevenueSchema = z.object({
  // categories.id (FEATURE-05) — a real uuid here, not a slug, since
  // revenue_by_category() (migration 0045) groups by id and this is only
  // ever used as a list key + paired with its own `label` for display.
  category: productCategoryIdSchema,
  label: z.string(),
  revenue: moneySchema,
  units: z.number().int(),
});
export type CategoryRevenue = z.infer<typeof categoryRevenueSchema>;

/** Footfall cell for the busiest-periods heatmap. day: 0 = Monday. */
export const busyCellSchema = z.object({
  day: z.number().int().min(0).max(6),
  hour: z.number().int().min(0).max(23),
  count: z.number().int(),
});
export type BusyCell = z.infer<typeof busyCellSchema>;

export const tenderTotalSchema = z.object({
  tender: tenderSchema,
  total: moneySchema,
  count: z.number().int(),
});
export type TenderTotal = z.infer<typeof tenderTotalSchema>;

export const analyticsSummarySchema = z.object({
  range: analyticsQuerySchema,
  bucket: z.enum(['day', 'month']),

  /** Headlines for the range. Money in pence, margin as a 0–1 fraction. */
  revenue: moneySchema,
  cost: moneySchema,
  profit: moneySchema,
  margin: z.number(),
  sales: z.number().int(),
  avgSale: moneySchema,

  /** Same-length window immediately before the range, for deltas. */
  prevRevenue: moneySchema,
  prevProfit: moneySchema,

  series: z.array(revenuePointSchema),
  byCategory: z.array(categoryRevenueSchema),
  /** Repair income over the range, net of repair refunds; `jobs` = repairs that took a payment. */
  repairs: z.object({ revenue: moneySchema, jobs: z.number().int() }),
  /** Always this week, Monday to today, whatever `range` is. */
  busiest: z.array(busyCellSchema),
  busiestWeek: analyticsQuerySchema,
  byTender: z.array(tenderTotalSchema),
});
export type AnalyticsSummary = z.infer<typeof analyticsSummarySchema>;

/** What came in, what it cost, and the difference. */
const soldFigures = { value: moneySchema, cost: moneySchema, profit: moneySchema };

/**
 * `GET /reports/sold-items` — what sold in the range. Item lines plus the extras add up to `shop`,
 * the Overview's shop income; the repair lines add up to `repair`. `orders` is filled for a single
 * day only; a longer range reads `items`. Costs and profit arrive as 0 without `costs.view`.
 */
export const soldItemsSchema = z.object({
  range: analyticsQuerySchema,
  items: z.array(
    z.object({
      name: z.string(),
      units: z.number().int(),
      ...soldFigures,
      /** How many of the units have no cost filled in. */
      costMissing: z.number().int(),
    }),
  ),
  extras: z.array(
    z.object({
      kind: z.enum(['delivery', 'discounts', 'refunds', 'other']),
      count: z.number().int(),
      units: z.number().int(),
      ...soldFigures,
    }),
  ),
  shop: z.object({ units: z.number().int(), ...soldFigures, costMissing: z.number().int() }),
  repair: z.object({ jobs: z.number().int(), ...soldFigures, costMissing: z.number().int() }),
  repairs: z.array(
    z.object({
      jobId: idSchema,
      kind: z.enum(['payment', 'refund']),
      at: z.string(),
      reference: z.string(),
      ...soldFigures,
      device: z.string(),
      work: z.string().nullable(),
      /** Money is still owed, so the parts have not come off the profit yet. */
      partPaid: z.boolean(),
      costMissing: z.number().int(),
    }),
  ),
  orders: z
    .array(
      z.object({
        id: idSchema,
        at: z.string(),
        kind: z.enum(['sale', 'online', 'return']),
        reference: z.string(),
        ...soldFigures,
        delivery: moneySchema,
        discount: moneySchema,
        units: z.number().int(),
        lines: z.array(
          z.object({
            name: z.string(),
            units: z.number().int(),
            ...soldFigures,
            costMissing: z.number().int(),
          }),
        ),
      }),
    )
    .nullable(),
});
export type SoldItems = z.infer<typeof soldItemsSchema>;

/** `GET /reports/counter-sales/:id` — one till sale or one refund in full. */
export const counterSaleDetailSchema = z.object({
  id: idSchema,
  kind: z.enum(['sale', 'refund']),
  at: z.string(),
  reference: z.string(),
  refundReference: z.string().nullable(),
  staffName: z.string().nullable(),
  shopName: z.string().nullable(),
  total: moneySchema,
  cost: moneySchema,
  profit: moneySchema,
  subtotal: moneySchema,
  discount: moneySchema,
  reason: z.string().nullable(),
  belowCostReason: z.string().nullable(),
  costMissing: z.boolean(),
  lines: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().int(),
      unitPrice: moneySchema,
      ...soldFigures,
      costMissing: z.boolean(),
      restocked: z.boolean().nullable(),
    }),
  ),
  payments: z.array(z.object({ tender: tenderSchema, amount: moneySchema })),
});
export type CounterSaleDetail = z.infer<typeof counterSaleDetailSchema>;

/** `GET /reports/repairs/:jobId` — one repair in full. Never carries the customer's details. */
export const repairDetailSchema = z.object({
  id: idSchema,
  reference: z.string(),
  at: z.string(),
  status: jobStatusSchema,
  shopName: z.string().nullable(),
  device: z.string(),
  fault: z.string().nullable(),
  repairType: z.string().nullable(),
  partGrade: z.string().nullable(),
  notes: z.string().nullable(),
  technician: z.string().nullable(),
  price: moneySchema,
  /** Let off at the till (0133). */
  discount: moneySchema.default(0),
  parts: z.array(
    z.object({
      name: z.string(),
      quantity: z.number().int(),
      cost: moneySchema,
      costMissing: z.boolean(),
    }),
  ),
  partsCost: moneySchema,
  costMissing: z.boolean(),
  payments: z.array(
    z.object({
      kind: z.enum(['deposit', 'balance', 'refund', 'discount']),
      at: z.string(),
      tender: tenderSchema.nullable(),
      amount: moneySchema,
      /** Who gave it — sent for a discount. */
      by: z.string().nullable().default(null),
    }),
  ),
  paid: moneySchema,
  refunded: moneySchema,
  paidInFull: z.boolean(),
  cost: moneySchema,
  profit: moneySchema,
});
export type RepairDetail = z.infer<typeof repairDetailSchema>;
