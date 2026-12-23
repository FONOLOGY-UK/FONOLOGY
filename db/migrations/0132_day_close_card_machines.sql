-- 0132 — Card machines at End of Day (client priority changes, December 2026).
--
-- A day close now also records, for each card machine the shop has, what the system expected on it
-- and what the machine's own end-of-day report said. A difference needs a reason. One row per
-- machine per close, a snapshot like the drawer's breakdown (0024): never recomputed afterwards.
--
-- A close made before this has no rows here. That reads as "not recorded", never as zero.
--
-- `counted` may be negative: a day whose only card activity is refunding an earlier day's sale leaves
-- the machine below zero.

create table public.day_close_card_machines (
  id            uuid primary key default gen_random_uuid(),
  day_close_id  uuid not null references public.day_close (id),
  tender        tender_method not null check (tender in ('pos1', 'pos2')),
  /** The shop's own name for the machine on the day, if it had one. */
  machine_label text,
  sales         pence not null,
  repairs       pence not null,
  refunds       pence not null,
  expected      pence not null,
  counted       pence not null,
  variance      pence generated always as (counted - expected) stored,
  reason        text,
  created_at    timestamptz not null default now(),
  unique (day_close_id, tender),
  constraint day_close_card_machines_adds_up check (expected = sales + repairs - refunds),
  constraint day_close_card_machines_reason
    check (counted = expected or length(btrim(coalesce(reason, ''))) >= 2)
);

alter table public.day_close_card_machines enable row level security;
alter table public.day_close_card_machines force row level security;

comment on table public.day_close_card_machines is
  'What each card machine should have shown and did show at a day close (0132). No rows = closed before this was recorded.';
