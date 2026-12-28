import { sql } from 'kysely';
import { db } from './db.js';

/**
 * The "Details" pop-ups on Counter Sales and on the Overview's repairs: one sale, one refund or one
 * repair in full. The totals are read from the `transactions` view, so a pop-up can never disagree
 * with the row it was opened from. Each function returns null when the shop being viewed has nothing
 * to do with that sale or repair.
 *
 * `cost`, `profit` and `partsCost` are zeroed by hideCosts() in the reports router for staff
 * without `costs.view`.
 */
interface SaleHead {
  kind: 'sale' | 'refund';
  at: string;
  reference: string;
  refundReference: string | null;
  staffName: string | null;
  shopName: string | null;
  total: number;
  cost: number;
  subtotal: number;
  discount: number;
  reason: string | null;
  belowCostReason: string | null;
}

interface SaleLine {
  name: string;
  quantity: number;
  unitPrice: number;
  value: number;
  cost: number;
  costMissing: boolean;
  /** Refunds only: whether the item went back on the shelf. */
  restocked: boolean | null;
}

export async function counterSaleDetail(id: string, shopId: string | null) {
  const head = await sql<SaleHead>`
    select case when r.id is null then 'sale' else 'refund' end as kind,
           t.at, t.reference, r.reference as "refundReference",
           st.name as "staffName", sh.name as "shopName",
           t.amount::integer as total, t.cost::integer as cost,
           coalesce(s.subtotal::integer, 0) as subtotal,
           coalesce(s.discount::integer, 0) as discount,
           r.reason, s.below_cost_reason as "belowCostReason"
    from public.transactions t
    left join public.sales s on s.id = t.id
    left join public.refunds r on r.id = t.id
    left join public.staff st on st.id = t.staff_id
    left join public.shops sh on sh.id = t.shop_id
    where t.id = ${id}::uuid and t.stream = 'shop'
      and (s.id is not null or r.id is not null)
      and (${shopId}::uuid is null or t.shop_id = ${shopId}::uuid)`.execute(db);
  const sale = head.rows[0];
  if (!sale) return null;

  const [lines, payments] = await Promise.all([
    sale.kind === 'sale'
      ? sql<SaleLine>`
          select name, quantity, unit_price::integer as "unitPrice", line_total::integer as value,
                 cost_price::integer * quantity as cost,
                 (cost_price_pending or (product_id is not null and cost_price = 0)) as "costMissing",
                 null::boolean as restocked
          from public.sale_lines where sale_id = ${id}::uuid order by name`.execute(db)
      : sql<SaleLine>`
          select name, quantity, unit_price::integer as "unitPrice",
                 unit_price::integer * quantity as value,
                 0 as cost, false as "costMissing", restocked
          from public.refund_lines where refund_id = ${id}::uuid order by name`.execute(db),
    sale.kind === 'sale'
      ? sql<{ tender: string; amount: number }>`
          select tender, amount::integer as amount from public.sale_payments
          where sale_id = ${id}::uuid and amount > 0 order by amount desc`.execute(db)
      : sql<{ tender: string; amount: number }>`
          select refund_tender::text as tender, amount::integer as amount from public.refunds
          where id = ${id}::uuid and refund_tender is not null`.execute(db),
  ]);

  return {
    id,
    ...sale,
    profit: sale.total - sale.cost,
    costMissing: lines.rows.some((l) => l.costMissing),
    lines: lines.rows.map((l) => ({ ...l, profit: l.value - l.cost })),
    payments: payments.rows,
  };
}

interface RepairHead {
  reference: string;
  at: string;
  status: string;
  shopName: string | null;
  device: string;
  fault: string | null;
  repairType: string | null;
  partGrade: string | null;
  notes: string | null;
  technician: string | null;
  price: number;
  discount: number;
}

export async function repairDetail(jobId: string, shopId: string | null) {
  const head = await sql<RepairHead>`
    select j.reference, j.created_at as at, j.status::text as status, sh.name as "shopName",
           j.device_description as device, j.problem_description as fault,
           rt.name as "repairType", st.name as "partGrade", j.notes, tech.name as technician,
           coalesce(j.revised_quote::integer, j.quoted_price::integer, 0) as price,
           j.discount_amount::integer as discount
    from public.jobs j
    left join public.repair_types rt on rt.id = j.repair_type_id
    left join public.repair_sub_types st on st.id = j.sub_type_id
    left join public.staff tech on tech.id = j.assigned_staff_id
    left join public.shops sh on sh.id = j.shop_id
    where j.id = ${jobId}::uuid
      -- Seen by the job's own shop, and by a shop that took or gave back money for it.
      and (${shopId}::uuid is null or j.shop_id = ${shopId}::uuid
        or exists (select 1 from public.job_payments p
                   where p.job_id = j.id and p.shop_id = ${shopId}::uuid)
        or exists (select 1 from public.refunds r
                   where r.job_id = j.id and r.shop_id = ${shopId}::uuid))`.execute(db);
  const job = head.rows[0];
  if (!job) return null;

  const [parts, payments, totals] = await Promise.all([
    sql<{ name: string; quantity: number; cost: number; costMissing: boolean }>`
      select coalesce(
               p.name || coalesce(' — ' || (
                 select nullif(string_agg(o.value, ', '), '') from jsonb_each_text(v.options) o
               ), ''),
               l.name, 'Part') as name,
             l.quantity, l.unit_cost::integer * l.quantity as cost,
             (l.cost_pending or (l.product_id is not null and l.unit_cost = 0)) as "costMissing"
      from public.job_parts l
      left join public.products p on p.id = l.product_id
      left join public.product_variants v on v.id = l.variant_id
      where l.job_id = ${jobId}::uuid order by l.added_at`.execute(db),
    sql<{ kind: string; at: string; tender: string | null; amount: number; by: string | null }>`
      select kind::text as kind, at, tender::text as tender, amount::integer as amount,
             null::text as by
      from public.job_payments where job_id = ${jobId}::uuid
      union all
      select 'discount', d.at, null, -d.amount::integer, s.name
      from public.job_discounts d left join public.staff s on s.id = d.staff_id
      where d.job_id = ${jobId}::uuid
      union all
      select 'refund', created_at, refund_tender::text, -amount::integer, null
      from public.refunds where job_id = ${jobId}::uuid
      order by 2`.execute(db),
    sql<{ paid: number; refunded: number; value: number; cost: number }>`
      select coalesce(sum(t.amount) filter (where r.id is null), 0)::integer as paid,
             coalesce(-sum(t.amount) filter (where r.id is not null), 0)::integer as refunded,
             coalesce(sum(t.amount), 0)::integer as value,
             coalesce(sum(t.cost), 0)::integer as cost
      from public.transactions t
      left join public.refunds r on r.id = t.id
      where t.stream = 'repair'
        and (r.job_id = ${jobId}::uuid
          or t.id in (select id from public.job_payments where job_id = ${jobId}::uuid
                   union all
                   select id from public.job_discounts where job_id = ${jobId}::uuid))`.execute(db),
  ]);

  const total = totals.rows[0] ?? { paid: 0, refunded: 0, value: 0, cost: 0 };
  return {
    id: jobId,
    ...job,
    parts: parts.rows,
    partsCost: parts.rows.reduce((sum, p) => sum + p.cost, 0),
    costMissing: parts.rows.some((p) => p.costMissing),
    payments: payments.rows,
    paid: total.paid,
    refunded: total.refunded,
    // The parts come off the profit on the payment (or discount) that settles the bill, so until then there is
    // no profit to show.
    paidInFull: job.price > 0 && total.paid + job.discount >= job.price,
    cost: total.cost,
    profit: total.value - total.cost,
  };
}
