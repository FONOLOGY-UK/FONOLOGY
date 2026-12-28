import { db, rpc } from './db.js';
import { shopDayRangeUtc } from './shopDay.js';

/** What pos_today_report() sends that the API itself reads; the rest goes through untouched. */
export interface TodayReport {
  date: string;
  total: number;
  salesCount: number;
  averageSale: number;
  itemsSold?: number;
  jobsCompleted?: number;
  repairTakings?: number;
  byTender?: { tender: string; count: number; total: number }[];
}

/**
 * The day so far, for both the till's My Day and the printed End Day summary, so the two can't disagree.
 *
 * A sale discounted to £0 is stored with a £0 cash payment (routes/pos/sales.ts). The database function
 * counts that as a cash payment, but nobody paid anything, so it is taken back out of the count here.
 */
export async function todayReport(shopId: string | null): Promise<TodayReport | null> {
  const report = await rpc<TodayReport | null>('pos_today_report', { p_shop_id: shopId });
  if (!report?.byTender?.length) return report;

  const { start, endExclusive } = shopDayRangeUtc(report.date, report.date);
  let query = db
    .selectFrom('sale_payments as sp')
    .innerJoin('sales as s', 's.id', 'sp.sale_id')
    .select((eb) => ['sp.tender', eb.fn.countAll<number>().as('n')])
    .where('sp.amount', '=', 0)
    .where('s.created_at', '>=', start)
    .where('s.created_at', '<', endExclusive)
    .groupBy('sp.tender');
  if (shopId) query = query.where('s.shop_id', '=', shopId);
  const free = new Map((await query.execute()).map((r) => [r.tender as string, Number(r.n)]));

  return {
    ...report,
    byTender: report.byTender
      .map((t) => ({ ...t, count: t.count - (free.get(t.tender) ?? 0) }))
      .filter((t) => t.count > 0),
  };
}
