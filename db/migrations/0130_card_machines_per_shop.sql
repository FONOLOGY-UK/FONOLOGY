-- 0130: card machines per shop.
--
-- Thornliebank keeps Card Machine 1 and 2. Erskine (shop code F02) has one machine, so it only
-- ever shows and takes Card Machine 1. Its past Card Machine 2 payments are rewritten to Card
-- Machine 1 so reports read as if it had always had one. The old values are copied to
-- card_machine_rewrite_0130 first, so this can be undone.
--
-- The tender enum keeps 'pos2' (other shops use it). The limit trigger runs on INSERT only, so
-- the rewrite below is not re-checked against Machine 1's limits; past spending simply counts
-- toward Machine 1 from now on.

alter table public.shops
  add column has_card_machine_2 boolean not null default true;

comment on column public.shops.has_card_machine_2 is
  'False: the shop has one card machine; Card 2 is hidden at the till and refused by card_limit_breach.';

create table public.card_machine_rewrite_0130 (
  source_table text not null,
  row_id       uuid not null,
  column_name  text not null,
  old_tender   tender_method not null,
  old_machine_label text,
  rewritten_at timestamptz not null default now(),
  primary key (source_table, row_id, column_name)
);
alter table public.card_machine_rewrite_0130 enable row level security;
alter table public.card_machine_rewrite_0130 force row level security;

update public.shops set has_card_machine_2 = false where code = 'F02';

-- Back up, then rewrite, Erskine's Card Machine 2 payments.
insert into public.card_machine_rewrite_0130 (source_table, row_id, column_name, old_tender, old_machine_label)
select 'sale_payments', p.id, 'tender', p.tender, p.machine_label
  from public.sale_payments p
  join public.sales s on s.id = p.sale_id
  join public.shops sh on sh.id = s.shop_id and sh.code = 'F02'
 where p.tender = 'pos2';

update public.sale_payments p
   set tender = 'pos1',
       machine_label = sh.card_machine_labels ->> 'pos1'
  from public.sales s, public.shops sh
 where s.id = p.sale_id and sh.id = s.shop_id and sh.code = 'F02' and p.tender = 'pos2';

insert into public.card_machine_rewrite_0130 (source_table, row_id, column_name, old_tender)
select 'job_payments', p.id, 'tender', p.tender
  from public.job_payments p
  join public.shops sh on sh.id = p.shop_id and sh.code = 'F02'
 where p.tender = 'pos2';

update public.job_payments p set tender = 'pos1'
  from public.shops sh
 where sh.id = p.shop_id and sh.code = 'F02' and p.tender = 'pos2';

insert into public.card_machine_rewrite_0130 (source_table, row_id, column_name, old_tender)
select 'refunds', r.id, c.col, case c.col when 'original_tender' then r.original_tender else r.refund_tender end
  from public.refunds r
  join public.shops sh on sh.id = r.shop_id and sh.code = 'F02'
  cross join (values ('original_tender'), ('refund_tender')) as c(col)
 where (c.col = 'original_tender' and r.original_tender = 'pos2')
    or (c.col = 'refund_tender' and r.refund_tender = 'pos2');

update public.refunds r
   set original_tender = case when r.original_tender = 'pos2' then 'pos1'::tender_method else r.original_tender end,
       refund_tender   = case when r.refund_tender   = 'pos2' then 'pos1'::tender_method else r.refund_tender end
  from public.shops sh
 where sh.id = r.shop_id and sh.code = 'F02'
   and (r.original_tender = 'pos2' or r.refund_tender = 'pos2');

create or replace function public.card_limit_breach(p_tender tender_method, p_amount pence, p_shop_id uuid)
returns text
language plpgsql stable
as $function$
declare
  s public.shops;
  u record;
  v_daily   pence;
  v_weekly  pence;
  v_monthly pence;
begin
  if p_tender not in ('pos1', 'pos2') then
    return null;
  end if;

  select * into s from public.shops where id = p_shop_id;
  if not found then
    return null;
  end if;

  -- A shop with one machine cannot take Card 2 at all (0130). Checked here because this one
  -- function runs for every card payment a sale or a repair takes, and for the till's pre-check.
  if p_tender = 'pos2' and not s.has_card_machine_2 then
    return 'This shop has one card machine. Use Card 1.';
  end if;

  if p_tender = 'pos1' then
    v_daily := s.card1_daily_limit;
    v_weekly := s.card1_weekly_limit;
    v_monthly := s.card1_monthly_limit;
  else
    v_daily := s.card2_daily_limit;
    v_weekly := s.card2_weekly_limit;
    v_monthly := s.card2_monthly_limit;
  end if;

  if v_daily is null and v_weekly is null and v_monthly is null then
    return null;
  end if;

  select * into u from public.card_payment_usage(p_tender, p_shop_id);

  if v_daily is not null and u.daily + p_amount > v_daily then
    return format(
      '%s is over its daily limit. %s already taken today, limit %s, this payment %s.',
      case p_tender when 'pos1' then 'Card 1' else 'Card 2' end,
      trim(to_char(u.daily / 100.0, 'FM£999999990.00')),
      trim(to_char(v_daily / 100.0, 'FM£999999990.00')),
      trim(to_char(p_amount / 100.0, 'FM£999999990.00'))
    );
  end if;

  if v_weekly is not null and u.weekly + p_amount > v_weekly then
    return format(
      '%s is over its weekly limit. %s already taken this week, limit %s, this payment %s.',
      case p_tender when 'pos1' then 'Card 1' else 'Card 2' end,
      trim(to_char(u.weekly / 100.0, 'FM£999999990.00')),
      trim(to_char(v_weekly / 100.0, 'FM£999999990.00')),
      trim(to_char(p_amount / 100.0, 'FM£999999990.00'))
    );
  end if;

  if v_monthly is not null and u.monthly + p_amount > v_monthly then
    return format(
      '%s is over its monthly limit. %s already taken this month, limit %s, this payment %s.',
      case p_tender when 'pos1' then 'Card 1' else 'Card 2' end,
      trim(to_char(u.monthly / 100.0, 'FM£999999990.00')),
      trim(to_char(v_monthly / 100.0, 'FM£999999990.00')),
      trim(to_char(p_amount / 100.0, 'FM£999999990.00'))
    );
  end if;

  return null;
end;
$function$;
