-- 0114: gallery commission on certificate transfer (Bible §A15).
--
-- A gallery (an active curator) earns commission on a sale only when it is
-- recorded as the facilitator AND the certificate actually transfers to the
-- buyer on chain. The facilitator comes from a consignment the gallery
-- recorded and the artist confirmed, never from the path the buyer took.
--
--   consignments             : gallery proposes, artist confirms; one live per artwork
--   order_items / seller_orders.facilitator_fee_paise : snapshot taken at checkout
--   facilitator_commissions  : held at escrow release, paid once the
--                              `transfer:<order_item_id>` chain write confirms,
--                              or resolved by a Finance Admin (paid or returned)
--   payouts.payee_kind       : widened with 'gallery' and 'artist_return' (a held
--                              commission Finance gave back to the artist)
--
-- Rates come from commission_policies (never from code, §91): the Bible's
-- 15% consignment and 5% gallery figures are seeded as the active caps.
-- An agreement fixes its rate when the artist confirms it; a later policy
-- change does not re-price it (not retroactive).

insert into commission_policies (id, kind, rate_bps, active, note)
values
  ('cpol_consignment_v1', 'consignment_commission', 1500, true, 'Bible §12/§A15: primary sale, consignment 15% (the most a consignment may take).'),
  ('cpol_gallery_v1', 'gallery_commission', 500, true, 'Bible §12/§A15: primary sale, gallery 5% (the most a gallery representation may take).')
on conflict (id) do nothing;

create table if not exists consignments (
  id text primary key,
  artwork_id text not null references artworks (id) on delete restrict,
  -- The gallery: a user with an active curators row when it was proposed.
  gallery_user_id text not null,
  -- The artwork's artist when it was proposed; only they can confirm it.
  artist_user_id text not null,
  kind text not null check (kind in ('consignment', 'gallery')),
  commission_bps integer not null check (commission_bps between 1 and 10000),
  -- The commission_policies row whose rate capped this agreement.
  commission_policy_id text not null references commission_policies (id) on delete restrict,
  status text not null default 'proposed' check (status in ('proposed', 'active', 'rejected', 'ended')),
  note text,
  proposed_at timestamptz not null default now(),
  confirmed_at timestamptz,
  ended_at timestamptz,
  ended_by text,
  constraint consignments_gallery_not_artist check (gallery_user_id <> artist_user_id),
  constraint consignments_active_confirmed check (status <> 'active' or confirmed_at is not null),
  constraint consignments_ended_dated check (status <> 'ended' or ended_at is not null)
);

-- One live agreement (proposed or active) per artwork.
create unique index if not exists consignments_one_live_per_artwork
  on consignments (artwork_id) where status in ('proposed', 'active');
create index if not exists consignments_gallery_idx on consignments (gallery_user_id, status);
create index if not exists consignments_artist_idx on consignments (artist_user_id, status);

alter table order_items add column if not exists facilitator_user_id text;
alter table order_items add column if not exists consignment_id text references consignments (id) on delete restrict;
alter table order_items add column if not exists facilitator_fee_paise integer not null default 0;
alter table order_items drop constraint if exists order_items_facilitator_fee_nonneg;
alter table order_items add constraint order_items_facilitator_fee_nonneg check (facilitator_fee_paise >= 0);
alter table order_items drop constraint if exists order_items_facilitator_set;
alter table order_items add constraint order_items_facilitator_set
  check (facilitator_fee_paise = 0 or (facilitator_user_id is not null and consignment_id is not null));

alter table seller_orders add column if not exists facilitator_fee_paise integer not null default 0;
alter table seller_orders drop constraint if exists seller_orders_facilitator_fee_nonneg;
alter table seller_orders add constraint seller_orders_facilitator_fee_nonneg check (facilitator_fee_paise >= 0);

-- The split still sums to the price, now with the facilitator's part in it.
alter table order_items drop constraint if exists order_items_split_sum;
alter table order_items add constraint order_items_split_sum
  check (platform_fee_paise + curator_fee_paise + facilitator_fee_paise + seller_net_paise = unit_price_paise);
alter table seller_orders drop constraint if exists seller_orders_split_sum;
alter table seller_orders add constraint seller_orders_split_sum
  check (platform_fee_paise + curator_fee_paise + facilitator_fee_paise + seller_net_paise = subtotal_paise);

create table if not exists facilitator_commissions (
  id text primary key,
  order_item_id text not null unique references order_items (id) on delete restrict,
  seller_order_id text not null references seller_orders (id) on delete restrict,
  consignment_id text not null references consignments (id) on delete restrict,
  facilitator_user_id text not null,
  seller_id text not null,
  -- What escrow release set aside for the gallery (pro-rata after any partial refund).
  amount_paise integer not null check (amount_paise > 0),
  status text not null default 'held' check (status in ('held', 'paid', 'returned')),
  -- 'transfer' = the certificate transfer confirmed on chain; 'admin' = a Finance Admin decided.
  resolved_via text check (resolved_via in ('transfer', 'admin')),
  resolved_by text,
  resolved_at timestamptz,
  resolution_note text,
  commission_policy_version_id text not null references commission_policy_versions (id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint facilitator_commissions_resolved check (
    (status = 'held' and resolved_at is null)
    or (status <> 'held' and resolved_at is not null and resolved_via is not null)
  ),
  constraint facilitator_commissions_admin_note check (resolved_via is distinct from 'admin' or (resolved_by is not null and resolution_note is not null))
);
create index if not exists facilitator_commissions_held_idx on facilitator_commissions (created_at) where status = 'held';
create index if not exists facilitator_commissions_facilitator_idx on facilitator_commissions (facilitator_user_id, status);

alter table payouts drop constraint if exists payouts_payee_kind_check;
alter table payouts add constraint payouts_payee_kind_check check (payee_kind in ('artist', 'curator', 'gallery', 'artist_return'));

-- Closed to the browser roles like every other table (0089).
alter table consignments enable row level security;
alter table facilitator_commissions enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on consignments;
    create policy artwall_app_all on consignments for all to artwall_app using (true) with check (true);
    drop policy if exists artwall_app_all on facilitator_commissions;
    create policy artwall_app_all on facilitator_commissions for all to artwall_app using (true) with check (true);
  end if;
end
$do$;

-- 0097 froze an order line's price and split. The facilitator's part is part of
-- that split now, so it is frozen with it (same function, three more columns).
create or replace function order_items_freeze_money() returns trigger
language plpgsql as $fn$
begin
  if new.unit_price_paise is distinct from old.unit_price_paise
     or new.platform_fee_paise is distinct from old.platform_fee_paise
     or new.curator_fee_paise is distinct from old.curator_fee_paise
     or new.seller_net_paise is distinct from old.seller_net_paise
     or new.facilitator_fee_paise is distinct from old.facilitator_fee_paise
     or new.facilitator_user_id is distinct from old.facilitator_user_id
     or new.consignment_id is distinct from old.consignment_id
     or new.seller_id is distinct from old.seller_id
     or new.order_id is distinct from old.order_id
     or new.seller_order_id is distinct from old.seller_order_id then
    raise exception 'order_items price and split are immutable'
      using errcode = 'restrict_violation';
  end if;
  return new;
end
$fn$;
