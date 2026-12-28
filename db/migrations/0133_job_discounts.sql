-- 0133 — Discounts on repairs, given at the till (client changes 28 December 2026, item 3).
--
-- A discount is its own row: who gave it, how much and when. It is NOT a payment (no money came in, so
-- the drawer, the card machines and the payment reports never see it) and it does NOT lower the quoted
-- price (which has a floor of its own, 0112, and is what the customer was told).
--
--   what a job owes = price - discounts - payments
--
-- jobs.discount_amount is the running total of the rows, kept by record_job_discount() alone.
--
-- PROFIT. The parts' cost counts once, on whatever settles the job. When a discount is what settles it
-- (a deposit was taken last week, the rest is let off today) there is no payment to carry that cost, so
-- the transactions view shows the discount as a GBP 0 row with the cost. A discount that doesn't settle
-- the job adds no row. With no discounts the view gives exactly the rows it gave before.

create table public.job_discounts (
  id        uuid primary key default gen_random_uuid(),
  job_id    uuid not null references public.jobs (id),
  shop_id   uuid not null references public.shops (id),
  amount    pence not null check (amount > 0),
  staff_id  uuid references public.staff (id),
  at        timestamptz not null default now()
);

create index job_discounts_job_idx on public.job_discounts (job_id);

alter table public.job_discounts enable row level security;
alter table public.job_discounts force row level security;

comment on table public.job_discounts is
  'Money let off a repair at the till (0133). Written only by record_job_discount().';

alter table public.jobs add column discount_amount pence not null default 0;
comment on column public.jobs.discount_amount is
  'Sum of this job''s job_discounts (0133). Kept by record_job_discount(); never set by hand.';

create function public.record_job_discount(p_job_id uuid, p_amount pence, p_staff_id uuid)
returns uuid
language plpgsql
as $function$
declare
  v_job public.jobs;
  v_staff_shop uuid := public.staff_shop(p_staff_id);
  v_price pence;
  v_paid bigint;
  v_id uuid;
begin
  -- The job is locked first, so two tills on one job take turns.
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then
    raise exception 'Job not found.';
  end if;
  if v_staff_shop is not null and v_staff_shop <> v_job.shop_id then
    raise exception 'That job belongs to another shop.';
  end if;
  if v_job.status in ('collected', 'sent_back', 'cancelled') then
    raise exception 'The job is closed, so it can’t be discounted.';
  end if;
  if p_amount <= 0 then
    raise exception 'A discount must be more than nothing.';
  end if;

  v_price := coalesce(v_job.revised_quote, v_job.quoted_price, 0);
  if v_price <= 0 then
    raise exception 'The job has no price yet, so there is nothing to discount.';
  end if;

  select coalesce(sum(amount), 0) into v_paid from public.job_payments where job_id = p_job_id;

  if v_job.discount_amount::bigint + v_paid + p_amount > v_price then
    raise exception 'That discount is more than the job still owes. Refresh and try again.';
  end if;

  insert into public.job_discounts (job_id, shop_id, amount, staff_id)
  values (p_job_id, v_job.shop_id, p_amount, p_staff_id)
  returning id into v_id;

  update public.jobs
     set discount_amount = v_job.discount_amount + p_amount,
         payment_status = case
           when v_job.discount_amount::bigint + v_paid + p_amount >= v_price
             then 'paid'::job_payment_status
           else payment_status
         end
   where id = p_job_id;

  return v_id;
end;
$function$;

comment on function public.record_job_discount is
  'The one correct way to discount a repair (0133). Refuses more than the job still owes.';

-- The same function as 0101's, with two differences: the job is locked before anything is added up, and
-- what can be paid is the price less the discounts.
create or replace function public.record_job_payment(p_job_id uuid, p_kind text, p_amount pence, p_tender tender_method, p_staff_id uuid default null::uuid)
returns uuid
language plpgsql
as $function$
declare
  v_id uuid;
  v_paid_total pence;
  v_price pence;
  v_discount pence;
  v_target bigint;
  v_settled boolean;
  v_job_shop uuid;
  v_staff_shop uuid := public.staff_shop(p_staff_id);
begin
  select shop_id, coalesce(revised_quote, quoted_price, 0), discount_amount
    into v_job_shop, v_price, v_discount
  from public.jobs where id = p_job_id for update;
  if v_job_shop is null then
    raise exception 'Job % not found', p_job_id;
  end if;
  if v_staff_shop is not null and v_staff_shop <> v_job_shop then
    raise exception 'Job % belongs to another shop', p_job_id;
  end if;

  insert into public.job_payments (job_id, kind, amount, tender, staff_id, shop_id)
  values (p_job_id, p_kind, p_amount, p_tender, p_staff_id, v_job_shop)
  returning id into v_id;

  select coalesce(sum(amount), 0) into v_paid_total
  from public.job_payments where job_id = p_job_id;

  v_target := v_price::bigint - v_discount;

  if v_price > 0 and v_paid_total > v_target then
    raise exception 'Payment of % would bring the total paid on job % to %, more than its price of %',
      p_amount, p_job_id, v_paid_total, v_target;
  end if;

  v_settled := v_price > 0 and v_paid_total >= v_target;

  -- The 'paid'::job_payment_status cast is load-bearing (see 0013).
  update public.jobs
     set payment_status = case
           when v_settled then 'paid'::job_payment_status
           when v_paid_total > 0 then 'deposit_paid'
           else 'unpaid'
         end,
         deposit_amount = case when v_settled then deposit_amount else v_paid_total end
   where id = p_job_id;

  return v_id;
end;
$function$;

-- 0081's rule, unchanged except that a discount counts towards what is owed.
create or replace function public.validate_job_handover_is_paid()
returns trigger
language plpgsql
as $function$
declare
  v_target pence;
  v_paid   pence;
  v_owed   bigint;
begin
  if new.status not in ('collected', 'sent_back') or new.status = old.status then
    return new;
  end if;

  -- Posting a cancelled repair's device back owes nothing.
  if old.status = 'cancelled' then
    return new;
  end if;

  v_target := coalesce(new.revised_quote, new.quoted_price);

  -- Never quoted, nothing to check against.
  if v_target is null then
    return new;
  end if;

  select coalesce(sum(amount), 0) into v_paid
  from public.job_payments
  where job_id = new.id;

  v_owed := v_target::bigint - new.discount_amount::bigint - v_paid::bigint;

  if v_owed > 0 then
    raise exception
      'Job % still owes £%. Take the remaining payment before marking it %.',
      new.reference,
      trim(to_char(v_owed / 100.0, 'FM9999990.00')),
      case new.status when 'collected' then 'collected' else 'posted back' end
      using errcode = 'check_violation';
  end if;

  return new;
end;
$function$;

create or replace view public.transactions as
 WITH job_events AS (
         SELECT jp.id, jp.at, jp.job_id, jp.amount::integer AS amount, jp.tender::text AS tender,
            jp.staff_id, false AS is_discount
           FROM job_payments jp
        UNION ALL
         SELECT d.id, d.at, d.job_id, d.amount::integer, NULL::text, d.staff_id, true
           FROM job_discounts d
        ), job_running AS (
         SELECT e.*,
            sum(e.amount) OVER (PARTITION BY e.job_id ORDER BY e.at, e.is_discount DESC, e.id) AS cum_through
           FROM job_events e
        ), refund_restock_cost AS (
         SELECT rl.refund_id,
            sum(rl.quantity * COALESCE((( SELECT sl.cost_price
                   FROM sale_lines sl
                  WHERE sl.sale_id = r.sale_id AND sl.product_id = rl.product_id AND NOT sl.variant_id IS DISTINCT FROM rl.variant_id
                  ORDER BY sl.created_at
                 LIMIT 1))::integer, (( SELECT ol.cost_price
                   FROM order_lines ol
                  WHERE ol.order_id = r.order_id AND ol.product_id = rl.product_id AND NOT ol.variant_id IS DISTINCT FROM rl.variant_id
                  ORDER BY ol.created_at
                 LIMIT 1))::integer, (( SELECT jp.unit_cost
                   FROM job_parts jp
                  WHERE jp.job_id = r.job_id AND jp.product_id = rl.product_id
                  ORDER BY jp.added_at
                 LIMIT 1))::integer, 0)) AS cost
           FROM refund_lines rl
             JOIN refunds r ON r.id = rl.refund_id
          WHERE rl.restocked
          GROUP BY rl.refund_id
        )
 SELECT s.id,
    s.created_at AS at,
    'shop'::text AS stream,
    s.reference,
    s.total::integer AS amount,
    s.cost::integer AS cost,
    NULL::text AS tender,
    s.staff_id,
    s.shop_id
   FROM sales s
UNION ALL
 SELECT o.id,
    o.paid_at AS at,
    'shop'::text AS stream,
    o.reference,
    o.total::integer AS amount,
    COALESCE(( SELECT sum(ol.cost_price::integer * ol.quantity) AS sum
           FROM order_lines ol
          WHERE ol.order_id = o.id), 0::bigint)::integer AS cost,
    NULL::text AS tender,
    NULL::uuid AS staff_id,
    o.fulfilment_shop_id AS shop_id
   FROM orders o
  WHERE o.paid_at IS NOT NULL
UNION ALL
 SELECT x.id,
    x.at,
    'repair'::text AS stream,
    x.reference,
        CASE WHEN x.is_discount THEN 0 ELSE x.amount END AS amount,
        CASE
            WHEN x.settles THEN COALESCE(( SELECT sum(part.unit_cost::integer * part.quantity) AS sum
               FROM job_parts part
              WHERE part.job_id = x.job_id), 0::bigint)::integer
            ELSE 0
        END AS cost,
    x.tender,
    x.staff_id,
    x.shop_id
   FROM ( SELECT jr.*, j.reference, j.shop_id,
            COALESCE(j.revised_quote::integer, j.quoted_price::integer, 0) > 0
              AND jr.cum_through >= COALESCE(j.revised_quote::integer, j.quoted_price::integer, 0)
              AND (jr.cum_through - jr.amount) < COALESCE(j.revised_quote::integer, j.quoted_price::integer, 0) AS settles
           FROM job_running jr
             JOIN jobs j ON j.id = jr.job_id) x
  WHERE NOT x.is_discount OR x.settles
UNION ALL
 SELECT t.id,
    t.created_at AS at,
    'trade-in'::text AS stream,
    t.reference,
    t.amount::integer AS amount,
    0 AS cost,
    t.method AS tender,
    t.staff_id,
    t.shop_id
   FROM trade_in_payouts t
UNION ALL
 SELECT r.id,
    r.created_at AS at,
        CASE
            WHEN r.job_id IS NOT NULL THEN 'repair'::text
            ELSE 'shop'::text
        END AS stream,
    COALESCE(s.reference, o.reference, jb.reference, 'NO-RECEIPT'::text) AS reference,
    - r.amount::integer AS amount,
    (- COALESCE(rrc.cost, 0::bigint))::integer AS cost,
    r.refund_tender::text AS tender,
    r.staff_id,
    r.shop_id
   FROM refunds r
     LEFT JOIN sales s ON s.id = r.sale_id
     LEFT JOIN orders o ON o.id = r.order_id
     LEFT JOIN jobs jb ON jb.id = r.job_id
     LEFT JOIN refund_restock_cost rrc ON rrc.refund_id = r.id;
