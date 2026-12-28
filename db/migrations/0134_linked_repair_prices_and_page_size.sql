-- 0134: a repair price can follow an Inventory product, and the Inventory page size is remembered.
-- (Client changes 28 Dec 2026, #12 and #11.) Additive only: the previous API runs on this unchanged.

-- ---------------------------------------------------------------------------
-- #12 A repair price linked to a product
-- ---------------------------------------------------------------------------

-- The link is to one shop's copy (and one of its variations). What it means is "this product, in
-- every shop": the master is looked up through the product each time, so joining two masters
-- (Matching barcodes) never breaks a link.
alter table public.device_repair_prices
  add column product_id uuid references public.products (id),
  add column variant_id uuid references public.product_variants (id);
create index device_repair_prices_product_idx
  on public.device_repair_prices (product_id) where product_id is not null;
create index device_repair_prices_variant_idx
  on public.device_repair_prices (variant_id) where variant_id is not null;
comment on column public.device_repair_prices.product_id is
  'Set = the price is this product''s selling price (linked_selling_price), read each time it is needed; `price` is then only the last price known when the device was saved.';

-- What a linked product sells for: the highest price among the shops that sell it. If every shop has
-- retired it, the highest of those, so the repair keeps its price. NULL = nothing to go by (no link,
-- or no price above 0), and the caller uses the price kept on the row. A variation is matched in the
-- other shop by its options, as online_unit_price does.
create function public.linked_selling_price(p_product_id uuid, p_variant_id uuid)
returns pence
language sql
stable
as $$
  with copies as (
    select case when p_variant_id is null then p.price else v.price end as price,
           p.is_active and (p_variant_id is null or v.is_active) as live
      from public.products linked
      join public.products p
        on p.id = linked.id or p.master_product_id = linked.master_product_id
      left join public.product_variants wanted on wanted.id = p_variant_id
      left join public.product_variants v
        on v.product_id = p.id
       and (v.id = wanted.id or (v.options = wanted.options and v.removed_at is null))
     where linked.id = p_product_id
       and (p_variant_id is null or v.id is not null)
  )
  select nullif(
           coalesce(max(price::integer) filter (where live), max(price::integer)), 0
         )::pence
    from copies;
$$;

-- Same function as 0109, reading the linked price first.
create or replace function public.repair_price(
  p_device_id uuid, p_repair_type_id uuid, p_sub_type_id uuid
)
returns pence
language sql
stable
as $$
  select coalesce(public.linked_selling_price(p.product_id, p.variant_id), p.price)
    from public.device_repair_prices p
    join public.repair_types rt on rt.id = p.repair_type_id
   where p.device_id = p_device_id
     and p.repair_type_id = p_repair_type_id
     and case when rt.diagnosis_only
              then p.sub_type_id is null and p_sub_type_id is null
              else p.sub_type_id = p_sub_type_id
         end;
$$;

-- ---------------------------------------------------------------------------
-- #11 Rows per page in Inventory, per person
-- ---------------------------------------------------------------------------

alter table public.staff
  add column inventory_page_size integer
    constraint staff_inventory_page_size_check
    check (inventory_page_size in (0, 10, 25, 50, 100));
comment on column public.staff.inventory_page_size is
  'Rows per page this person chose in Inventory; 0 = All, NULL = never chosen.';
