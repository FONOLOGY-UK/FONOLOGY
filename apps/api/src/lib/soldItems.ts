import { sql } from 'kysely';
import { db } from './db.js';

/**
 * Sold Items on the Overview: what sold between two shop days, with the cost and profit of each line.
 *
 * Every total comes from the same records the Overview reads, so the two screens agree:
 *  - the shop and repair totals (money, cost and profit) are the `transactions` view split by
 *    stream, exactly as analytics_totals() and analytics_series() add them up.
 *  - the item rows are everything sold, before any refund. Delivery, discounts and refunds are lines
 *    of their own, so items + delivery - discounts - refunds = the shop total.
 *  - `other` is whatever those lines still cannot explain. It should always be 0; it is sent so a
 *    difference shows on screen instead of being hidden.
 *
 * `cost` and `profit` are zeroed by hideCosts() in the reports router for staff without `costs.view`.
 */
interface Figures {
  value: number;
  cost: number;
  profit: number;
}

export interface SoldItemRow extends Figures {
  name: string;
  units: number;
  /** How many of the units have no cost saved, so the profit cannot be trusted. */
  costMissing: number;
}

export interface SoldExtraRow extends Figures {
  kind: 'delivery' | 'discounts' | 'refunds' | 'other';
  /** Orders with delivery, sales and orders with a discount, or refunds. */
  count: number;
  units: number;
}

export interface SoldOrderRow extends Figures {
  id: string;
  at: string;
  kind: 'sale' | 'online' | 'return';
  reference: string;
  lines: (Figures & { name: string; units: number; costMissing: number })[];
  delivery: number;
  discount: number;
  units: number;
}

export interface SoldRepairRow extends Figures {
  jobId: string;
  kind: 'payment' | 'refund';
  at: string;
  reference: string;
  device: string;
  work: string | null;
  /** The price is not paid in full yet, so the parts have not come off the profit. */
  partPaid: boolean;
  costMissing: number;
}

const withProfit = <T extends { value: number; cost: number }>(row: T): T & { profit: number } => ({
  ...row,
  profit: row.value - row.cost,
});

/**
 * No cost was ever saved. A catalogue product at £0 was never filled in; a misc line at £0 was only
 * filled in if somebody typed the 0, which is what clears `cost_price_pending`.
 */
const noCost = (pending: ReturnType<typeof sql>, cost: ReturnType<typeof sql>) =>
  sql`(${pending} or (l.product_id is not null and ${cost} = 0))`;

export async function repairTotals(from: string, to: string, shopId: string | null) {
  const { rows } = await sql<{ revenue: number; cost: number; jobs: number }>`
    select coalesce(sum(amount), 0)::integer as revenue,
           coalesce(sum(cost), 0)::integer as cost,
           -- £0 is a repair a discount settled (0133).
           (count(distinct reference) filter (where amount >= 0))::integer as jobs
    from public.transactions
    where stream = 'repair'
      and public.shop_day(at) between ${from}::date and ${to}::date
      and (${shopId}::uuid is null or shop_id = ${shopId}::uuid)`.execute(db);
  return rows[0] ?? { revenue: 0, cost: 0, jobs: 0 };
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

  const saleLineNoCost = noCost(sql`l.cost_price_pending`, sql`l.cost_price`);
  const orderLineNoCost = noCost(sql`false`, sql`l.cost_price`);

  const [items, extras, shop, repairs, repairRows] = await Promise.all([
    sql<Omit<SoldItemRow, 'profit'>>`
      select name, sum(units)::integer as units, sum(value)::integer as value,
             sum(cost)::integer as cost, sum(missing)::integer as "costMissing"
      from (
        select ${itemName} as name, l.quantity as units, l.line_total::integer as value,
               l.cost_price::integer * l.quantity as cost,
               case when ${saleLineNoCost} then l.quantity else 0 end as missing
        from public.sale_lines l
        join public.sales s on s.id = l.sale_id
        left join public.products p on p.id = l.product_id
        left join public.product_variants v on v.id = l.variant_id
        where ${inRange('s.created_at', 's.shop_id')}
        union all
        select ${itemName}, l.quantity, l.line_total::integer,
               l.cost_price::integer * l.quantity,
               case when ${orderLineNoCost} then l.quantity else 0 end
        from public.order_lines l
        join public.orders o on o.id = l.order_id and o.paid_at is not null
        left join public.products p on p.id = l.product_id
        left join public.product_variants v on v.id = l.variant_id
        where ${inRange('o.paid_at', 'o.fulfilment_shop_id')}
      ) lines
      group by name
      order by 2 desc, 3 desc, 1`.execute(db),
    sql<{ deliveries: number; delivery: number; discounts: number; discount: number }>`
      select (count(*) filter (where delivery > 0))::integer as deliveries,
             coalesce(sum(delivery), 0)::integer as delivery,
             (count(*) filter (where discount > 0))::integer as discounts,
             coalesce(sum(discount), 0)::integer as discount
      from (
        select 0 as delivery, s.discount::integer as discount
        from public.sales s where ${inRange('s.created_at', 's.shop_id')}
        union all
        select o.delivery_fee::integer, o.discount::integer
        from public.orders o
        where o.paid_at is not null and ${inRange('o.paid_at', 'o.fulfilment_shop_id')}
      ) sold`.execute(db),
    // The view's own rows, with its refunds picked out: money back, less the cost of what was put
    // back on the shelf.
    sql<{
      value: number;
      cost: number;
      refunds: number;
      refundValue: number;
      refundCost: number;
      refundUnits: number;
    }>`
      select coalesce(sum(t.amount), 0)::integer as value,
             coalesce(sum(t.cost), 0)::integer as cost,
             count(r.id)::integer as refunds,
             coalesce(sum(t.amount) filter (where r.id is not null), 0)::integer as "refundValue",
             coalesce(sum(t.cost) filter (where r.id is not null), 0)::integer as "refundCost",
             coalesce(sum(back.units), 0)::integer as "refundUnits"
      from public.transactions t
      left join public.refunds r on r.id = t.id
      left join lateral (
        select -sum(quantity) as units from public.refund_lines where refund_id = r.id
      ) back on true
      where t.stream = 'shop' and ${inRange('t.at', 't.shop_id')}`.execute(db),
    repairTotals(from, to, shopId),
    // One row for each repair paid in the range, and one for its refunds.
    sql<Omit<SoldRepairRow, 'profit'>>`
      select j.id as "jobId", x.kind, x.at, j.reference, x.value, x.cost,
             j.device_description as device,
             nullif(concat_ws(' · ', rt.name, st.name), '') as work,
             (x.kind = 'payment' and (
               coalesce(j.revised_quote::integer, j.quoted_price::integer, 0) = 0
               or coalesce((
                 select sum(amount::integer) from (
                   select job_id, amount, at from public.job_payments
                   union all
                   select job_id, amount, at from public.job_discounts
                 ) settled
                 where job_id = j.id and public.shop_day(at) <= ${to}::date
               ), 0) < coalesce(j.revised_quote::integer, j.quoted_price::integer, 0)
             )) as "partPaid",
             case when x.kind = 'payment' then coalesce((
               select sum(l.quantity) from public.job_parts l
               where l.job_id = j.id and ${noCost(sql`l.cost_pending`, sql`l.unit_cost`)}
             ), 0)::integer else 0 end as "costMissing"
      from (
        select coalesce(jp.job_id, d.job_id, r.job_id) as job_id,
               case when r.id is null then 'payment' else 'refund' end as kind,
               max(t.at) as at, sum(t.amount)::integer as value, sum(t.cost)::integer as cost
        from public.transactions t
        left join public.job_payments jp on jp.id = t.id
        left join public.job_discounts d on d.id = t.id
        left join public.refunds r on r.id = t.id
        where t.stream = 'repair' and ${inRange('t.at', 't.shop_id')}
        group by 1, 2
      ) x
      join public.jobs j on j.id = x.job_id
      left join public.repair_types rt on rt.id = j.repair_type_id
      left join public.repair_sub_types st on st.id = j.sub_type_id
      order by x.at, j.reference, x.kind`.execute(db),
  ]);

  const itemRows = items.rows.map(withProfit);
  const add = (pick: (r: SoldItemRow) => number) => itemRows.reduce((sum, r) => sum + pick(r), 0);
  const money = extras.rows[0] ?? { deliveries: 0, delivery: 0, discounts: 0, discount: 0 };
  const total = shop.rows[0] ?? {
    value: 0,
    cost: 0,
    refunds: 0,
    refundValue: 0,
    refundCost: 0,
    refundUnits: 0,
  };

  const extraRows: SoldExtraRow[] = [
    withProfit({
      kind: 'delivery' as const,
      count: money.deliveries,
      units: 0,
      value: money.delivery,
      cost: 0,
    }),
    withProfit({
      kind: 'discounts' as const,
      count: money.discounts,
      units: 0,
      value: -money.discount,
      cost: 0,
    }),
    withProfit({
      kind: 'refunds' as const,
      count: total.refunds,
      units: total.refundUnits,
      value: total.refundValue,
      cost: total.refundCost,
    }),
  ];
  const otherValue =
    total.value - add((r) => r.value) - extraRows.reduce((sum, r) => sum + r.value, 0);
  const otherCost = total.cost - add((r) => r.cost) - extraRows.reduce((sum, r) => sum + r.cost, 0);
  if (otherValue !== 0 || otherCost !== 0) {
    extraRows.push(
      withProfit({
        kind: 'other' as const,
        count: 0,
        units: 0,
        value: otherValue,
        cost: otherCost,
      }),
    );
  }

  const summary = {
    items: itemRows,
    extras: extraRows,
    shop: withProfit({
      units: add((r) => r.units) + total.refundUnits,
      value: total.value,
      cost: total.cost,
      costMissing: add((r) => r.costMissing),
    }),
    repairs: repairRows.rows.map(withProfit),
    repair: withProfit({
      jobs: repairs.jobs,
      value: repairs.revenue,
      cost: repairs.cost,
      costMissing: repairRows.rows.reduce((sum, r) => sum + r.costMissing, 0),
    }),
  };

  // The order-by-order list is for one day only; a longer range shows the item rows.
  if (from !== to) return { ...summary, orders: null };

  const orders = await sql<Omit<SoldOrderRow, 'profit'>>`
    select x.id, x.at, x.kind, x.reference, x.value, x.cost, x.delivery, x.discount,
           coalesce(sum(l.units), 0)::integer as units,
           coalesce(
             jsonb_agg(jsonb_build_object('name', l.name, 'units', l.units, 'value', l.value,
                                          'cost', l.cost, 'profit', l.value - l.cost,
                                          'costMissing', l.missing)
                       order by l.name) filter (where l.name is not null),
             '[]'::jsonb) as lines
    from (
      select t.id, t.at, t.amount as value, t.cost,
             case when s.id is not null then 'sale' when o.id is not null then 'online'
                  else 'return' end as kind,
             case when t.reference = 'NO-RECEIPT' then coalesce(r.reference, 'No receipt')
                  else t.reference end as reference,
             coalesce(o.delivery_fee::integer, 0) as delivery,
             coalesce(s.discount::integer, o.discount::integer, 0) as discount
      from public.transactions t
      left join public.sales s on s.id = t.id
      left join public.orders o on o.id = t.id
      left join public.refunds r on r.id = t.id
      where t.stream = 'shop' and ${inRange('t.at', 't.shop_id')}
    ) x
    left join lateral (
      select l.name, l.quantity as units, l.line_total::integer as value,
             l.cost_price::integer * l.quantity as cost,
             case when ${saleLineNoCost} then l.quantity else 0 end as missing
      from public.sale_lines l where x.kind = 'sale' and l.sale_id = x.id
      union all
      select l.name, l.quantity, l.line_total::integer, l.cost_price::integer * l.quantity,
             case when ${orderLineNoCost} then l.quantity else 0 end
      from public.order_lines l where x.kind = 'online' and l.order_id = x.id
      union all
      -- A return's money and cost are only right for the whole refund, so its lines carry neither.
      select l.name, -l.quantity, 0, 0, 0
      from public.refund_lines l where x.kind = 'return' and l.refund_id = x.id
    ) l on true
    group by x.id, x.at, x.kind, x.reference, x.value, x.cost, x.delivery, x.discount
    order by x.at, x.id`.execute(db);
  return { ...summary, orders: orders.rows.map(withProfit) };
}
