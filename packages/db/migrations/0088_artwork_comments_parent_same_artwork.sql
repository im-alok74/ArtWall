-- 0088: a reply may only point at a comment on the SAME artwork.
--
-- 0075 created artwork_comments with a plain self-FK on parent_id and said so
-- in its own comment:
--
--   -- A reply to another comment on the SAME artwork. Not enforced across
--   -- artworks by a constraint (that needs a composite FK); the insert path
--   -- checks it, because a cross-artwork reply is a bug, not an attack.
--
-- postComment() does check it, but a check-then-insert in application code is
-- the only thing holding the invariant: it is not held against a concurrent
-- insert, a backfill, an admin query, a future write path that forgets, or a
-- PATCH through the Data API. And the consequence is not cosmetic — the thread
-- is assembled by nesting rows on parentId (features/social/actions.ts
-- listComments), so a reply whose parent lives on another artwork is a node
-- with no parent in the list: it silently disappears from both artworks'
-- threads while still counting towards the comment count.
--
-- The composite FK 0075 named is the whole fix, and it needs a unique key on
-- (id, artwork_id) to point at. `id` is already the primary key, so that
-- unique is redundant for uniqueness and exists only as the FK target.
--
-- No begin/commit here on purpose: scripts/migrate.mjs already runs each file
-- inside one transaction together with its ledger insert, and a file that
-- commits for itself ends that transaction early — leaving the ledger write
-- outside it.

-- Any reply that already breaks the rule becomes top-level rather than being
-- deleted. It is already invisible in every thread (see above), so this loses
-- no comment text and changes no count; it just makes the row describable.
update artwork_comments c
   set parent_id = null
  from artwork_comments p
 where c.parent_id = p.id
   and c.artwork_id <> p.artwork_id;

-- Both FKs go first. The composite one depends on the unique key below, so
-- dropping the unique while the FK still references it fails -- which is what
-- a second run of this file would do (migrations-check.mjs applies every file
-- twice for exactly this reason).
alter table artwork_comments
  drop constraint if exists artwork_comments_parent_same_artwork;
-- 0075's single-column parent FK; the composite one replaces it.
alter table artwork_comments
  drop constraint if exists artwork_comments_parent_id_fkey;

alter table artwork_comments
  drop constraint if exists artwork_comments_id_artwork_key;
alter table artwork_comments
  add constraint artwork_comments_id_artwork_key unique (id, artwork_id);

-- `on delete cascade` is carried over from 0075 unchanged, so hard-deleting a
-- comment still takes its replies with it.
alter table artwork_comments
  add constraint artwork_comments_parent_same_artwork
  foreign key (parent_id, artwork_id)
  references artwork_comments (id, artwork_id)
  on delete cascade;
