import { z } from 'zod';
import { attempt, db, rpc } from '../lib/db.js';
import { requireStaff, requirePermission } from '../middleware/auth.js';
import { hideCosts } from '../lib/costs.js';
import { staffNamesFor } from '../lib/staffNames.js';
import { analyticsQueryBodySchema, transactionsQueryBodySchema } from '../schemas.js';

import { mondayOf } from '../lib/pettyCash.js';
import { counterSaleDetail, repairDetail } from '../lib/reportDetails.js';
import { shopDayRangeUtc, shopToday } from '../lib/shopDay.js';
import { createRouter } from '../lib/router.js';
import { repairTotals, soldItems } from '../lib/soldItems.js';
import { readShop, seesAllShops } from '../lib/shopScope.js';
import { optionalPaging, pageWithTotals } from '../lib/pagination.js';

export const reportsRouter = createRouter();

// The analytics and shop-comparison figures include cost, profit and margin. analytics.view and
// costs.view travel together in the stock roles, but a per-person permission set can hold one
// without the other, so gate the figures on costs.view rather than trusting the role.
// `prevProfit` is the previous period's profit under a different key name, and zeroKeys matches
// key names exactly — leaving it out would hand back the figure the other three hide.
reportsRouter.use(hideCosts('cost', 'profit', 'margin', 'prevProfit', 'partsCost'));

/**
 * Everything below is gated behind analytics.view — the sensitive half of
 * this phase. Every figure comes from a schema view/function
 * (analytics_totals, analytics_series, busiest_times, revenue_by_category,
 * tender_totals) or a plain COUNT — never a sum of raw pence computed here.
 */
reportsRouter.get(
  '/analytics',
  requireStaff,
  requirePermission('analytics.view'),
  async (req, res) => {
    const parsed = analyticsQueryBodySchema.safeParse(req.query);
    if (!parsed.success)
      return res.status(400).json({ error: 'from and to (YYYY-MM-DD) are required.' });
    const { from, to } = parsed.data;
    // One shop, or (owner, ?shop=all) every shop combined.
    const shopId = readShop(req);

    // analytics_totals buckets by shop_day() (Europe/London). This count has
    // to use the same window or `revenue / count` averages two different sets
    // of transactions for an hour a day through BST — and `transactions`
    // includes online orders, which are paid at any hour.
    const countWindow = shopDayRangeUtc(from, to);

    // Exclusive day diff — matches analytics_series' own `(p_to - p_from) <= 62`
    // threshold exactly, so this label can never disagree with the actual
    // granularity of the series rows it's describing.
    const bucketDiffDays = Math.round(
      (new Date(to).getTime() - new Date(from).getTime()) / 86400000,
    );
    const rangeDays = bucketDiffDays + 1;
    const prevTo = new Date(new Date(from).getTime() - 86400000).toISOString().slice(0, 10);
    const prevFrom = new Date(new Date(from).getTime() - rangeDays * 86400000)
      .toISOString()
      .slice(0, 10);

    // The heat map is always the week in progress, whatever dates the rest of the page is on: Monday
    // starts it empty again and it fills up to Sunday.
    const weekTo = shopToday();
    const weekFrom = mondayOf(weekTo);

    type Row = Record<string, unknown>;
    const rows = (name: string, args: Record<string, unknown>) =>
      attempt(() => rpc<Row[]>(name, args, { returnsSet: true }));
    const [totals, prevTotals, series, byCategory, busiest, byTender, salesCount, repairs] =
      await Promise.all([
        rows('analytics_totals', { p_from: from, p_to: to, p_shop_id: shopId }),
        rows('analytics_totals', { p_from: prevFrom, p_to: prevTo, p_shop_id: shopId }),
        rows('analytics_series', { p_from: from, p_to: to, p_shop_id: shopId }),
        rows('revenue_by_category', { p_from: from, p_to: to, p_shop_id: shopId }),
        rows('busiest_times', { p_from: weekFrom, p_to: weekTo, p_shop_id: shopId }),
        rows('tender_totals', { p_from: from, p_to: to, p_shop_id: shopId }),
        // A row count, not a money sum — the one thing analytics_totals doesn't
        // already give back. Filtered exactly like the view (amount > 0, the
        // trading-day range) so it can never disagree with `totals` above.
        attempt(() =>
          db
            .selectFrom('transactions')
            .select((eb) => eb.fn.countAll<number>().as('count'))
            .where('amount', '>', 0)
            .$if(!!shopId, (qb) => qb.where('shop_id', '=', shopId!))
            .where('at', '>=', countWindow.start)
            .where('at', '<', countWindow.endExclusive)
            .executeTakeFirstOrThrow(),
        ),
        attempt(() => repairTotals(from, to, shopId)),
      ]);

    if (totals.error) return res.status(500).json({ error: totals.error.message });
    const totalsRow = totals.data[0] ?? null;
    if (!totalsRow) {
      // Reported once as an unreproducible empty response (8/8 manual checks
      // returned data) — this log is evidence-gathering only, not a fix. If it
      // fires again, the timestamp/range here is the reproduction case we need.
      console.error('[reports/analytics] analytics_totals returned no row', {
        from,
        to,
        at: new Date().toISOString(),
      });
    }

    const t = (totalsRow ?? { revenue: 0, cost: 0, profit: 0, margin: 0 }) as {
      revenue: number;
      cost: number;
      profit: number;
      margin: number;
    };
    const pt = (prevTotals.data?.[0] as { revenue: number; profit: number } | undefined) ?? {
      revenue: 0,
      profit: 0,
    };
    const count = salesCount.data?.count ?? 0;

    return res.json({
      range: { from, to },
      bucket: bucketDiffDays <= 62 ? 'day' : 'month',
      revenue: t.revenue,
      cost: t.cost,
      profit: t.profit,
      margin: t.margin,
      sales: count,
      avgSale: count > 0 ? Math.round(t.revenue / count) : 0,
      prevRevenue: pt.revenue,
      prevProfit: pt.profit,
      series: (series.data ?? []).map((r) => ({
        date: r.bucket_date,
        label: r.bucket_label,
        shop: r.shop_revenue ?? 0,
        repair: r.repair_revenue ?? 0,
      })),
      byCategory: (byCategory.data ?? []).map((r) => ({
        // revenue_by_category() (migration 0045) returns category_id and its
        // label directly, joined from categories — no more hand-maintained
        // second copy of the same 7 labels to fall out of sync with it.
        category: r.category_id,
        label: r.category_label,
        revenue: r.revenue,
        units: r.units,
      })),
      // The "Repairs" row of What sells: the chart's repair income for the whole range, so the row
      // and the chart always agree.
      repairs: repairs.data ?? { revenue: 0, jobs: 0 },
      busiestWeek: { from: weekFrom, to: weekTo },
      busiest: (busiest.data ?? []).map((r) => ({
        day: r.weekday,
        hour: r.hour,
        count: r.sale_count,
      })),
      byTender: (byTender.data ?? []).map((r) => ({
        tender: r.tender,
        total: r.total,
        count: r.payment_count,
      })),
    });
  },
);

/**
 * Sold Items (Overview): one day order by order, or a longer range item by item, with each line's
 * cost and profit (hidden without `costs.view`, like every report here).
 */
reportsRouter.get(
  '/sold-items',
  requireStaff,
  requirePermission('analytics.view'),
  async (req, res) => {
    const parsed = analyticsQueryBodySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'from and to (YYYY-MM-DD) are required.' });
    }
    const { from, to } = parsed.data;
    const { data, error } = await attempt(() => soldItems(from, to, readShop(req)));
    if (error) return res.status(500).json({ error: 'Could not load the sold items.' });
    return res.json({ range: { from, to }, ...data });
  },
);

const idParam = z.string().uuid();

/** One till sale or refund in full, opened from its row on Counter Sales. */
reportsRouter.get(
  '/counter-sales/:id',
  requireStaff,
  requirePermission('payments.view'),
  async (req, res) => {
    const id = idParam.safeParse(req.params.id);
    if (!id.success) return res.status(404).json({ error: 'That sale was not found.' });
    const { data, error } = await attempt(() => counterSaleDetail(id.data, readShop(req)));
    if (error) return res.status(500).json({ error: 'Could not load that sale.' });
    if (!data) return res.status(404).json({ error: 'That sale was not found.' });
    return res.json(data);
  },
);

/** One repair in full, opened from its row in Sold items. */
reportsRouter.get(
  '/repairs/:jobId',
  requireStaff,
  requirePermission('analytics.view'),
  async (req, res) => {
    const id = idParam.safeParse(req.params.jobId);
    if (!id.success) return res.status(404).json({ error: 'That repair was not found.' });
    const { data, error } = await attempt(() => repairDetail(id.data, readShop(req)));
    if (error) return res.status(500).json({ error: 'Could not load that repair.' });
    if (!data) return res.status(404).json({ error: 'That repair was not found.' });
    return res.json(data);
  },
);

/**
 * Side-by-side: every open shop's figures for a date range, plus the combined total, in one call.
 *
 * The other two views of the same numbers are `GET /reports/analytics?shop=<id>` (one shop) and
 * `?shop=all` (combined); this is the third. Owners only — an employee's reports
 * are always their own shop's, so there is nothing to compare.
 */
reportsRouter.get(
  '/analytics/compare',
  requireStaff,
  requirePermission('analytics.view'),
  async (req, res) => {
    if (!seesAllShops(req)) {
      return res.status(403).json({ error: 'Comparing shops is for admins.' });
    }
    const parsed = analyticsQueryBodySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'from and to (YYYY-MM-DD) are required.' });
    }
    const { from, to } = parsed.data;
    const window = shopDayRangeUtc(from, to);

    const shops = await db
      .selectFrom('shops')
      .select(['id', 'code', 'name', 'is_fulfilment_hub', 'is_active'])
      .orderBy('sort_order')
      .execute();

    type Figures = { revenue: number; cost: number; profit: number; margin: number };
    const figuresFor = async (shopId: string | null) => {
      const [totals, byTender, sales] = await Promise.all([
        rpc<Figures[]>(
          'analytics_totals',
          { p_from: from, p_to: to, p_shop_id: shopId },
          { returnsSet: true },
        ),
        rpc<{ tender: string; payment_count: number; total: number }[]>(
          'tender_totals',
          { p_from: from, p_to: to, p_shop_id: shopId },
          { returnsSet: true },
        ),
        db
          .selectFrom('transactions')
          .select((eb) => eb.fn.countAll<number>().as('count'))
          .where('amount', '>', 0)
          .$if(!!shopId, (qb) => qb.where('shop_id', '=', shopId!))
          .where('at', '>=', window.start)
          .where('at', '<', window.endExclusive)
          .executeTakeFirstOrThrow(),
      ]);
      const t = totals[0] ?? { revenue: 0, cost: 0, profit: 0, margin: 0 };
      const count = Number(sales.count);
      return {
        revenue: t.revenue,
        cost: t.cost,
        profit: t.profit,
        margin: t.margin,
        sales: count,
        avgSale: count > 0 ? Math.round(t.revenue / count) : 0,
        byTender: byTender.map((r) => ({
          tender: r.tender,
          total: r.total,
          count: r.payment_count,
        })),
      };
    };

    const [combined, ...perShop] = await Promise.all([
      figuresFor(null),
      ...shops.map((shop) => figuresFor(shop.id)),
    ]);

    // Every open shop, plus any CLOSED shop that traded in the range — so the rows always add up to
    // the combined total instead of leaving a closed shop's takings unexplained.
    const rows = shops
      .map((shop, i) => ({
        shopId: shop.id,
        code: shop.code,
        name: shop.name,
        isHub: shop.is_fulfilment_hub,
        isActive: shop.is_active,
        ...perShop[i]!,
      }))
      .filter((r) => r.isActive || r.revenue !== 0 || r.sales > 0);

    return res.json({ range: { from, to }, combined, shops: rows });
  },
);

/**
 * Human summary derived from real columns only (stream + sign of amount) —
 * there is no `description` column on `transactions`. Same pattern as B2's
 * `art` field: presentation text synthesised from real data, never invented.
 */
// trade_in_payouts.method allows 'bank_transfer' (its own, narrower CHECK) —
// the till's tender_method enum only has 'transfer'. Same concept, relabelled
// to the one the frontend's Tender enum already knows, never fabricated.
function mapTender(raw: string | null): string | null {
  return raw === 'bank_transfer' ? 'transfer' : raw;
}

function describeTransaction(stream: string, amount: number): string {
  const out = amount < 0;
  if (stream === 'trade-in') return 'Trade-in payout';
  if (stream === 'repair') return out ? 'Repair refund' : 'Repair payment';
  return out ? 'Refund' : 'Sale';
}

reportsRouter.get(
  '/transactions',
  requireStaff,
  requirePermission('payments.view'),
  async (req, res) => {
    const parsed = transactionsQueryBodySchema.safeParse(req.query);
    if (!parsed.success)
      return res.status(400).json({ error: 'from and to (YYYY-MM-DD) are required.' });
    const { from, to, staffId, tender, search } = parsed.data;

    // Same London-anchored window as /analytics, for the same reason.
    const txWindow = shopDayRangeUtc(from, to);
    const txShop = readShop(req);

    const { data, error } = await attempt(() =>
      db
        .selectFrom('transactions')
        .selectAll()
        .$if(!!txShop, (qb) => qb.where('shop_id', '=', txShop!))
        .where('at', '>=', txWindow.start)
        .where('at', '<', txWindow.endExclusive)
        .orderBy('at', 'desc')
        .execute(),
    );
    if (error) return res.status(500).json({ error: 'Could not load transactions.' });
    let rows = data;

    // A split-tender till sale has no single tender at the transactions-view
    // level (tender is null there — see 0013's `shop` branch from `sales`).
    // Every OTHER stream (repair, trade-in, refund, and shop rows sourced
    // from `orders`) already carries a real single tender or a real null, so
    // this join only ever matters for sale_payments legs specifically.
    const shopRowIds = rows
      .filter((t) => t.stream === 'shop' && t.tender === null)
      .map((t) => t.id as string);
    const legsBySaleId = new Map<string, string[]>();
    if (shopRowIds.length > 0) {
      const legs = await db
        .selectFrom('sale_payments')
        .select(['sale_id', 'tender'])
        .where('sale_id', 'in', shopRowIds)
        // A sale that came to nothing keeps one £0 payment row; no method was really used.
        .where('amount', '>', 0)
        .execute();
      for (const leg of legs) {
        const list = legsBySaleId.get(leg.sale_id) ?? [];
        list.push(leg.tender);
        legsBySaleId.set(leg.sale_id, list);
      }
    }

    if (tender) {
      rows = rows.filter((t) => {
        if (t.tender === tender) return true;
        // Split-tender sale: matches if ANY leg was paid this way. A row
        // with no sale_payments legs at all (an order, not a sale — orders
        // never write to sale_payments) correctly matches nothing here.
        return (legsBySaleId.get(t.id as string) ?? []).includes(tender);
      });
    }
    if (staffId) {
      rows = rows.filter((t) => t.staff_id === staffId);
    }
    if (search) {
      const needle = search.toLowerCase();
      rows = rows.filter(
        (t) =>
          String(t.reference ?? '')
            .toLowerCase()
            .includes(needle) ||
          describeTransaction(t.stream as string, t.amount as number)
            .toLowerCase()
            .includes(needle),
      );
    }

    // Opt-in paging: the page is cut from the filtered ledger, but the figures describe ALL of it.
    const paging = optionalPaging(req);
    const pageRows = paging ? rows.slice(paging.offset, paging.offset + paging.limit) : rows;
    let moneyIn = 0;
    let moneyOut = 0;
    for (const t of rows) {
      const amount = t.amount as number;
      if (amount >= 0) moneyIn += amount;
      else moneyOut += -amount;
    }

    const names = await staffNamesFor(pageRows.map((t) => t.staff_id));

    const shaped = pageRows.map((t) => {
      const legs = legsBySaleId.get(t.id as string);
      return {
        id: t.id,
        at: t.at,
        stream: t.stream,
        reference: t.reference,
        description: describeTransaction(t.stream as string, t.amount as number),
        amount: t.amount,
        cost: t.cost,
        tender: mapTender(t.tender),
        // Only set for a split-tender till sale (tender itself is null in
        // that case) — the distinct methods it was actually paid across,
        // so the screen has something to show instead of a blank cell.
        tenders: legs ? [...new Set(legs.map((l) => mapTender(l)))] : null,
        staffId: t.staff_id ?? null,
        staffName: t.staff_id ? (names.get(t.staff_id) ?? null) : null,
        // No single category fits a multi-line basket transaction honestly —
        // see revenue_by_category (used by /reports/analytics) for the real
        // per-category breakdown. Always null here, never guessed.
        category: null,
      };
    });
    if (!paging) return res.json(shaped);
    return res.json(
      pageWithTotals(shaped, rows.length, paging, {
        count: rows.length,
        in: moneyIn,
        out: moneyOut,
        net: moneyIn - moneyOut,
      }),
    );
  },
);
