-- 0091: the foreign keys the checkout tables never got.
--
-- 0066/0067 built orders, seller_orders, order_items and cart_items with FKs
-- on the structural columns (order_id, seller_order_id, artwork_id) but left
-- every reference to a PERSON or a COLLECTION as a bare text column:
--
--   orders.buyer_id                  -> "user".id
--   seller_orders.seller_id          -> "user".id
--   order_items.seller_id            -> "user".id
--   order_items.curator_user_id      -> "user".id
--   cart_items.curator_user_id       -> "user".id
--   cart_items.source_collection_id  -> collections.id
--   collections.cover_artwork_id     -> artworks.id
--
-- So nothing stops an order row naming a user id that does not exist, and
-- nothing stops a user or collection disappearing from under rows that name
-- it. These are the rows that decide who gets paid: order_items.seller_id and
-- .curator_user_id are what the payout batch reads (0067's payouts table), and
-- a dangling id there is money with no payee.
--
-- ON DELETE: restrict for every reference to a person. That is already this
-- schema's rule for money (escrow_holds, payouts and order_items all restrict)
-- and it is already what the erasure path assumes — eraseUserIn does not
-- delete the "user" row, it rewrites it into a tombstone precisely so that
-- "the retained records can point at" it (features/physical-wall/data-rights.ts,
-- step 7). Restrict therefore forbids nothing the application does today; it
-- forbids the one thing that would silently destroy an audit trail, which is
-- a user row vanishing underneath a paid order. Note 0074 cascades
-- public."user" from auth.users, so deleting an auth user used to orphan the
-- profile and its orders; it now fails loudly instead.
--
-- set null for the two references to a thing rather than a person. A
-- collection and an artwork can legitimately be deleted, and when one is, a
-- cart line should lose its attribution and a collection should lose its cover
-- image -- not keep pointing at a row that is gone.
--
-- No begin/commit here on purpose: scripts/migrate.mjs already runs each file
-- inside one transaction together with its ledger insert, and a file that
-- commits for itself ends that transaction early.

-- Clear references that are already dangling, so adding the constraint cannot
-- fail on existing data. Only the nullable ones can be cleared; a dangling
-- NOT NULL buyer_id/seller_id would be a genuine corruption that a human has
-- to look at, and is what the constraint is here to prevent in the first place.
update cart_items set curator_user_id = null
 where curator_user_id is not null
   and not exists (select 1 from "user" u where u.id = curator_user_id);
update cart_items set source_collection_id = null
 where source_collection_id is not null
   and not exists (select 1 from collections c where c.id = source_collection_id);
update order_items set curator_user_id = null
 where curator_user_id is not null
   and not exists (select 1 from "user" u where u.id = curator_user_id);
update collections set cover_artwork_id = null
 where cover_artwork_id is not null
   and not exists (select 1 from artworks a where a.id = cover_artwork_id);

alter table orders drop constraint if exists orders_buyer_id_fkey;
alter table orders add constraint orders_buyer_id_fkey
  foreign key (buyer_id) references "user" (id) on delete restrict;

alter table seller_orders drop constraint if exists seller_orders_seller_id_fkey;
alter table seller_orders add constraint seller_orders_seller_id_fkey
  foreign key (seller_id) references "user" (id) on delete restrict;

alter table order_items drop constraint if exists order_items_seller_id_fkey;
alter table order_items add constraint order_items_seller_id_fkey
  foreign key (seller_id) references "user" (id) on delete restrict;

alter table order_items drop constraint if exists order_items_curator_user_id_fkey;
alter table order_items add constraint order_items_curator_user_id_fkey
  foreign key (curator_user_id) references "user" (id) on delete restrict;

alter table cart_items drop constraint if exists cart_items_curator_user_id_fkey;
alter table cart_items add constraint cart_items_curator_user_id_fkey
  foreign key (curator_user_id) references "user" (id) on delete restrict;

alter table cart_items drop constraint if exists cart_items_source_collection_id_fkey;
alter table cart_items add constraint cart_items_source_collection_id_fkey
  foreign key (source_collection_id) references collections (id) on delete set null;

alter table collections drop constraint if exists collections_cover_artwork_id_fkey;
alter table collections add constraint collections_cover_artwork_id_fkey
  foreign key (cover_artwork_id) references artworks (id) on delete set null;

-- D15/D16: a FK with no covering index makes every parent delete (and every
-- join from the parent side) scan the child table. The structural columns got
-- their indexes in 0066/0067; these did not.
create index if not exists orders_buyer_idx on orders (buyer_id);
create index if not exists seller_orders_seller_idx on seller_orders (seller_id);
create index if not exists order_items_seller_idx on order_items (seller_id);
create index if not exists order_items_curator_idx on order_items (curator_user_id)
  where curator_user_id is not null;
create index if not exists cart_items_curator_idx on cart_items (curator_user_id)
  where curator_user_id is not null;
create index if not exists cart_items_source_collection_idx on cart_items (source_collection_id)
  where source_collection_id is not null;
create index if not exists collections_cover_artwork_idx on collections (cover_artwork_id)
  where cover_artwork_id is not null;
