-- 0097: an order line's price and split cannot change after it is written.
--
-- The split (platform, curator, seller) is the revenue attribution for a sale.
-- 0066 checks that it sums to the price; this stops anything rewriting it later.
-- Only the money and ownership columns are frozen: `active` is still cleared on
-- release, and artwork_id / curator_user_id keep their existing foreign-key and
-- clean-up behaviour. Applies to future updates only, so existing rows cannot violate it.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create or replace function order_items_freeze_money() returns trigger
language plpgsql as $fn$
begin
  if new.unit_price_paise is distinct from old.unit_price_paise
     or new.platform_fee_paise is distinct from old.platform_fee_paise
     or new.curator_fee_paise is distinct from old.curator_fee_paise
     or new.seller_net_paise is distinct from old.seller_net_paise
     or new.seller_id is distinct from old.seller_id
     or new.order_id is distinct from old.order_id
     or new.seller_order_id is distinct from old.seller_order_id then
    raise exception 'order_items price and split are immutable'
      using errcode = 'restrict_violation';
  end if;
  return new;
end
$fn$;

create or replace trigger order_items_freeze_money
  before update on order_items
  for each row execute function order_items_freeze_money();
