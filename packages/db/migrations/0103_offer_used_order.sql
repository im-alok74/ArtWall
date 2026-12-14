-- 0103: an accepted offer can be paid for once. used_order_id on the thread's head row names the
-- checkout that took it. Checkout sets it in the same transaction that creates the order, and
-- clears it again if that unpaid order is released, so a lapsed hold does not burn the deal.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table artwork_offers add column if not exists used_order_id text references orders (id) on delete set null;

-- A paid or pending order can hold at most one offer thread.
create unique index if not exists artwork_offers_one_thread_per_order
  on artwork_offers (used_order_id) where used_order_id is not null;
