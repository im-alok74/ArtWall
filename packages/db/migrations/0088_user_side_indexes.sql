-- One pending opening offer per (artwork, buyer). Two concurrent submits used
-- to create two negotiation threads. Retire what already breaks the rule first.
update artwork_offers set status = 'expired'
 where round = 0 and status = 'pending' and expires_at <= now();

update artwork_offers o set status = 'superseded'
 where o.round = 0 and o.status = 'pending'
   and exists (
     select 1 from artwork_offers n
      where n.artwork_id = o.artwork_id and n.buyer_id = o.buyer_id
        and n.round = 0 and n.status = 'pending'
        and (n.created_at, n.id) > (o.created_at, o.id)
   );

create unique index if not exists artwork_offers_one_live_uidx
  on artwork_offers (artwork_id, buyer_id) where round = 0 and status = 'pending';

-- Foreign keys read by artwork, order or user with no covering index.
create index if not exists cart_items_artwork_idx on cart_items (artwork_id);
create index if not exists order_refunds_order_idx on order_refunds (order_id);
create index if not exists artwork_comments_user_idx on artwork_comments (user_id);
create index if not exists artwork_saves_artwork_idx on artwork_saves (artwork_id);

-- Pin search_path on our functions (the append-only guards among them), so a
-- caller's search_path cannot change what they resolve to. Extension-owned
-- functions are left alone.
do $do$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.prokind = 'f'
       and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
       and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end
$do$;

-- Identical to the unique constraint on the same column.
drop index if exists mint_commitments_leaf_uidx;
