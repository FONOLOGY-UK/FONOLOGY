-- 0129 — "Unreviewed" products (client changes, December 2026, section 02).
--
-- Adding several products from the master list at once skips the edit pop-up, so those products
-- go straight into inventory (live for sale) flagged needs_review = true. Inventory shows them in
-- an Unreviewed tab; ticking one clears the flag and it joins the normal list. The flag changes
-- nothing about selling or the website: it is only a to-do marker for staff.
--
-- Additive: default false, so every existing product is unchanged.

alter table public.products
  add column needs_review boolean not null default false;

comment on column public.products.needs_review is
  'True = bulk-added from the master list and not yet checked by staff (Inventory > Unreviewed). Display marker only: the product is live for sale either way. Cleared by the tick button (PATCH /admin/products/:id/reviewed).';
