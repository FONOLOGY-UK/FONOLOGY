import { z } from 'zod';
import { isoDateSchema } from './common';
import { moneySchema } from './pricing';
import { productCategoryIdSchema } from './product';
import { tenderSchema } from './finance';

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
  busiest: z.array(busyCellSchema),
  byTender: z.array(tenderTotalSchema),
});
export type AnalyticsSummary = z.infer<typeof analyticsSummarySchema>;

/**
 * `GET /reports/sold-items` — what sold in the range. `orders` and `repairs` are filled for a
 * single day only; a longer range reads `items`. itemsTotal + otherTotal = shopTotal, the
 * Overview's shop income.
 */
export const soldItemsSchema = z.object({
  range: analyticsQuerySchema,
  items: z.array(z.object({ name: z.string(), units: z.number().int(), value: moneySchema })),
  units: z.number().int(),
  itemsTotal: moneySchema,
  otherTotal: moneySchema,
  shopTotal: moneySchema,
  repairTotal: moneySchema,
  repairJobs: z.number().int(),
  orders: z
    .array(
      z.object({
        id: z.string(),
        at: z.string(),
        kind: z.enum(['sale', 'online', 'return']),
        reference: z.string(),
        items: z.array(z.object({ name: z.string(), quantity: z.number().int() })),
        units: z.number().int(),
        total: moneySchema,
      }),
    )
    .nullable(),
  repairs: z
    .array(z.object({ id: z.string(), at: z.string(), reference: z.string(), amount: moneySchema }))
    .nullable(),
});
export type SoldItems = z.infer<typeof soldItemsSchema>;
