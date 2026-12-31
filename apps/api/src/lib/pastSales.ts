import { sql } from 'kysely';
import { db } from './db.js';
import { shopDayRangeUtc } from './shopDay.js';

/**
 * The till's Past sales tab: finding any old receipt so it can be printed again.
 *
 * It carries only what is already on the paper. No cost, no profit and no total for the day: whoever can
 * use the till can open it, and takings over time belong to `analytics.view`.
 */
export interface PastSale {
  id: string;
  kind: 'sale' | 'refund';
  reference: string;
  at: string;
  staffName: string | null;
  /** Pence. A refund is negative. */
  total: number;
  items: { name: string; quantity: number }[];
  tenders: string[];
}

export interface PastSalesQuery {
  /** Null: every shop (an owner looking at All shops). */
  shopId: string | null;
  /** One shop day, YYYY-MM-DD. Unset: any day. */
  date?: string;
  search?: string;
  includeRefunds: boolean;
  limit: number;
  offset: number;
}

/**
 * Every word has to be somewhere on the receipt, in any order: "case sarah" finds Sarah's sale of a case.
 * The ILIKE wildcards are escaped so a word is only ever itself.
 */
function searchWords(search: string | undefined): string[] | null {
  const words = (search ?? '')
    .replace(/[%_\\]/g, '\\$&')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 10)
    .map((word) => `%${word}%`);
  return words.length > 0 ? words : null;
}

export async function pastSales(query: PastSalesQuery): Promise<{
  items: PastSale[];
  total: number;
}> {
  const { shopId, includeRefunds, limit, offset } = query;
  const range = query.date ? shopDayRangeUtc(query.date, query.date) : null;
  const words = searchWords(query.search);

  // The page and its count must read the same rows, so they share this.
  const found = sql`
    from (
      select id, 'sale' as kind, created_at as at, reference, total::integer as total, staff_id, shop_id
        from public.sales
      union all
      select id, 'refund', created_at, reference, -(amount::integer), staff_id, shop_id
        from public.refunds
       where ${includeRefunds}::boolean
    ) r
    left join public.staff st on st.id = r.staff_id
    where (${shopId}::uuid is null or r.shop_id = ${shopId}::uuid)
      and (${range?.start ?? null}::timestamptz is null or r.at >= ${range?.start ?? null}::timestamptz)
      and (${range?.endExclusive ?? null}::timestamptz is null
           or r.at < ${range?.endExclusive ?? null}::timestamptz)
      and (${words}::text[] is null
           or concat_ws(' ', r.reference, st.name, '£' || to_char(abs(r.total) / 100.0, 'FM999999990.00'),
                (select string_agg(l.name, ' ') from public.sale_lines l where l.sale_id = r.id),
                (select string_agg(l.name, ' ') from public.refund_lines l where l.refund_id = r.id))
              ilike all (${words}::text[]))`;

  const [rows, count] = await Promise.all([
    sql<PastSale>`
      select p.id, p.kind, p.reference, p.at, p."staffName", p.total,
             coalesce(
               (select json_agg(json_build_object('name', l.name, 'quantity', l.quantity)
                                order by l.created_at, l.name)
                  from (select name, quantity, created_at from public.sale_lines where sale_id = p.id
                        union all
                        select name, quantity, created_at from public.refund_lines where refund_id = p.id) l),
               '[]'::json) as items,
             case when p.kind = 'sale'
               then array(select sp.tender::text from public.sale_payments sp
                           where sp.sale_id = p.id and sp.amount > 0 order by sp.created_at, sp.tender)
               else array(select rf.refund_tender::text from public.refunds rf
                           where rf.id = p.id and rf.refund_tender is not null)
             end as tenders
        from (select r.id, r.kind, r.reference, r.at, st.name as "staffName", r.total
              ${found}
              order by r.at desc, r.id
              limit ${limit} offset ${offset}) p
       order by p.at desc, p.id`.execute(db),
    sql<{ count: number }>`select count(*)::integer as count ${found}`.execute(db),
  ]);

  return { items: rows.rows, total: count.rows[0]?.count ?? 0 };
}
