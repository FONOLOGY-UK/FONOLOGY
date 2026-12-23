import { sql } from 'kysely';
import { db } from './db.js';

/**
 * Sold Items on the Overview: what left the shelf between two shop days.
 *
 * Every total comes from the same records the Overview reads, so the two screens agree:
 *  - `shopTotal` and `repairTotal` are the `transactions` view split by stream, exactly as
 *    analytics_totals() and analytics_series() add them up.
 *  - the item rows follow revenue_by_category(): a returned item counts against the day it came
 *    back, in the shop that sold it.
 * What the item rows cannot explain (delivery, order discounts, a refund typed as an amount with no
 * items ticked, a return taken at the other shop) is `otherTotal`, so items + other = shopTotal.
 */
export interface SoldItemRow {
  name: string;
  units: number;
  value: number;
}

export interface SoldOrderRow {
  id: string;
  at: string;
  kind: 'sale' | 'online' | 'return';
  reference: string;
  items: { name: string; quantity: number }[];
  units: number;
  total: number;
}

export interface SoldRepairRow {
  id: string;
  at: string;
  reference: string;
  amount: number;
}

export async function repairTotals(from: string, to: string, shopId: string | null) {
  const { rows } = await sql<{ revenue: number; jobs: number }>`
    select coalesce(sum(amount), 0)::integer as revenue,
           (count(distinct reference) filter (where amount > 0))::integer as jobs
    from public.transactions
    where stream = 'repair'
      and public.shop_day(at) between ${from}::date and ${to}::date
      and (${shopId}::uuid is null or shop_id = ${shopId}::uuid)`.execute(db);
  return rows[0] ?? { revenue: 0, jobs: 0 };
}

/** The product's name now, with the variation after a dash, as 0114 writes it on a sale line. */
const itemName = sql`
  coalesce(
    p.name || coalesce(' — ' || (
      select nullif(string_agg(o.value, ', '), '') from jsonb_each_text(v.options) o
    ), ''),
    l.name
  )`;

export async function soldItems(from: string, to: string, shopId: string | null) {
  const inRange = (at: string, shop: string) => sql`
    public.shop_day(${sql.ref(at)}) between ${from}::date and ${to}::date
    and (${shopId}::uuid is null or ${sql.ref(shop)} = ${shopId}::uuid)`;

  const [items, shop, repairs] = await Promise.all([
    sql<SoldItemRow>`
      select name, sum(units)::integer as units, sum(value)::integer as value
      from (
        select ${itemName} as name, l.quantity as units, l.line_total::integer as value
        from public.sale_lines l
        join public.sales s on s.id = l.sale_id
        left join public.products p on p.id = l.product_id
        left join public.product_variants v on v.id = l.variant_id
        where ${inRange('s.created_at', 's.shop_id')}
        union all
        select ${itemName}, l.quantity, l.line_total::integer
        from public.order_lines l
        join public.orders o on o.id = l.order_id and o.paid_at is not null
        left join public.products p on p.id = l.product_id
        left join public.product_variants v on v.id = l.variant_id
        where ${inRange('o.paid_at', 'o.fulfilment_shop_id')}
        union all
        select ${itemName}, -l.quantity, -(l.unit_price::integer * l.quantity)
        from public.refund_lines l
        join public.refunds r on r.id = l.refund_id and r.job_id is null
        left join public.products p on p.id = l.product_id
        left join public.product_variants v on v.id = l.variant_id
        where ${inRange('r.created_at', 'r.original_shop_id')}
      ) lines
      group by name
      having sum(units) <> 0 or sum(value) <> 0
      order by 2 desc, 3 desc, 1`.execute(db),
    sql<{ total: number }>`
      select coalesce(sum(t.amount), 0)::integer as total
      from public.transactions t
      where t.stream = 'shop' and ${inRange('t.at', 't.shop_id')}`.execute(db),
    repairTotals(from, to, shopId),
  ]);

  const itemsTotal = items.rows.reduce((sum, r) => sum + r.value, 0);
  const units = items.rows.reduce((sum, r) => sum + r.units, 0);
  const shopTotal = shop.rows[0]?.total ?? 0;
  const summary = {
    items: items.rows,
    units,
    itemsTotal,
    otherTotal: shopTotal - itemsTotal,
    shopTotal,
    repairTotal: repairs.revenue,
    repairJobs: repairs.jobs,
  };

  // The order-by-order list is for one day only; a longer range shows the item rows.
  if (from !== to) return { ...summary, orders: null, repairs: null };

  const [orders, repairRows] = await Promise.all([
    sql<SoldOrderRow>`
      select x.id, x.at, x.kind, x.reference, x.total,
             coalesce(sum(l.quantity), 0)::integer as units,
             coalesce(
               jsonb_agg(jsonb_build_object('name', l.name, 'quantity', l.quantity)
                         order by l.name) filter (where l.name is not null),
               '[]'::jsonb) as items
      from (
        select s.id, s.created_at as at, 'sale' as kind, s.reference, s.total::integer as total
        from public.sales s where ${inRange('s.created_at', 's.shop_id')}
        union all
        select o.id, o.paid_at, 'online', o.reference, o.total::integer
        from public.orders o
        where o.paid_at is not null and ${inRange('o.paid_at', 'o.fulfilment_shop_id')}
        union all
        select r.id, r.created_at, 'return',
               coalesce(s.reference, o.reference, r.reference, 'No receipt'), -r.amount::integer
        from public.refunds r
        left join public.sales s on s.id = r.sale_id
        left join public.orders o on o.id = r.order_id
        where r.job_id is null and ${inRange('r.created_at', 'r.shop_id')}
      ) x
      left join lateral (
        select name, quantity from public.sale_lines where x.kind = 'sale' and sale_id = x.id
        union all
        select name, quantity from public.order_lines where x.kind = 'online' and order_id = x.id
        union all
        select name, -quantity from public.refund_lines where x.kind = 'return' and refund_id = x.id
      ) l on true
      group by x.id, x.at, x.kind, x.reference, x.total
      order by x.at, x.id`.execute(db),
    sql<SoldRepairRow>`
      select t.id, t.at, t.reference, t.amount
      from public.transactions t
      where t.stream = 'repair' and ${inRange('t.at', 't.shop_id')}
      order by t.at, t.id`.execute(db),
  ]);
  return { ...summary, orders: orders.rows, repairs: repairRows.rows };
}
