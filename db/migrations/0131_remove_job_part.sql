-- 0131 — Remove a fitted part from a job (client priority changes, December 2026).
--
-- One step under one lock: the stock goes back to the product or variation it came from, the part's
-- row goes (so its cost leaves the job's profit), and a copy of the row is kept with who removed it.
--
-- HOW MUCH GOES BACK is worked out from the stock movements, not read off the row: what this job has
-- taken of that product/variation, less what removals and refunds have already returned. A refund that
-- restocked the part leaves nothing to return, so the same item can never come back twice.
--
-- The movement is a 'correction' (it needs a reason, and it shows in the inventory change log with the
-- person's name). It carries no unit cost, so the product's own cost price is not touched.

create table public.job_part_removals (
  id             uuid primary key default gen_random_uuid(),
  part_id        uuid not null unique,
  job_id         uuid not null references public.jobs (id),
  product_id     uuid references public.products (id),
  variant_id     uuid references public.product_variants (id),
  name           text not null,
  quantity       integer not null,
  unit_cost      pence not null,
  cost_pending   boolean not null,
  stock_returned integer not null check (stock_returned >= 0),
  added_by       uuid references public.staff (id),
  added_at       timestamptz not null,
  removed_by     uuid references public.staff (id),
  removed_at     timestamptz not null default now()
);

create index job_part_removals_job_idx on public.job_part_removals (job_id);

alter table public.job_part_removals enable row level security;
alter table public.job_part_removals force row level security;

comment on table public.job_part_removals is
  'Every part taken off a job (0131): what it was, what it cost, how many went back to stock, and who removed it.';

create function public.remove_job_part(p_job_id uuid, p_part_id uuid, p_staff_id uuid)
returns integer
language plpgsql
as $function$
declare
  v_job public.jobs;
  v_part public.job_parts;
  v_product public.products;
  v_variant public.product_variants;
  v_name text;
  v_out integer;
  v_return integer := 0;
begin
  -- The job is locked first, as create_refund does, so a refund, a status move and a second press of
  -- Remove all wait their turn.
  select * into v_job from public.jobs where id = p_job_id for update;
  if not found then
    raise exception 'Job not found.';
  end if;
  if v_job.status in ('collected', 'sent_back', 'cancelled') then
    raise exception 'The job is closed — parts can’t be removed.';
  end if;

  select * into v_part from public.job_parts
   where id = p_part_id and job_id = p_job_id for update;
  if not found then
    raise exception 'That part has already been removed.';
  end if;

  v_name := v_part.name;

  if v_part.product_id is not null then
    select * into v_product from public.products where id = v_part.product_id;
    v_name := v_product.name;
    if v_part.variant_id is not null then
      select * into v_variant from public.product_variants where id = v_part.variant_id;
      v_name := concat_ws(' — ', v_name,
        (select string_agg(value, ' – ') from jsonb_each_text(v_variant.options)));
    end if;

    select coalesce(-sum(m.qty_delta), 0) into v_out
      from public.stock_movements m
     where m.source_type = 'job' and m.source_id = p_job_id
       and m.product_id = v_part.product_id
       and m.variant_id is not distinct from v_part.variant_id;

    select v_out - coalesce(sum(rl.quantity), 0) into v_out
      from public.refund_lines rl
      join public.refunds r on r.id = rl.refund_id
     where r.job_id = p_job_id and rl.restocked
       and rl.product_id = v_part.product_id
       and rl.variant_id is not distinct from v_part.variant_id;

    v_return := least(v_part.quantity, greatest(v_out, 0));

    -- Nowhere to put it: the variation was deleted, or the product has been split into variations since.
    if (v_part.variant_id is not null and v_variant.removed_at is not null)
       or (v_part.variant_id is null and v_product.has_variants) then
      v_return := 0;
    end if;

    if v_return > 0 then
      perform public.stock_receive(
        v_part.product_id, v_return, null, 'correction', 'job', p_job_id, p_staff_id,
        'Part removed from job ' || v_job.reference, v_part.variant_id
      );
    end if;
  end if;

  insert into public.job_part_removals
    (part_id, job_id, product_id, variant_id, name, quantity, unit_cost, cost_pending,
     stock_returned, added_by, added_at, removed_by)
  values
    (v_part.id, p_job_id, v_part.product_id, v_part.variant_id, v_name, v_part.quantity,
     v_part.unit_cost, v_part.cost_pending, v_return, v_part.added_by, v_part.added_at, p_staff_id);

  delete from public.job_parts where id = v_part.id;

  return v_return;
end;
$function$;

comment on function public.remove_job_part is
  'The one correct way to take a part off a job (0131). Returns how many went back to stock.';
