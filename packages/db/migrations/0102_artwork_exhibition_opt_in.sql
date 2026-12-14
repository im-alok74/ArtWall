-- 0102: per-artwork exhibition opt-in. The artist can say a work is not to be exhibited.
--
-- Default true so every existing work keeps working. Enforced where a work is added to an
-- exhibition, when an exhibition is published and when it is placed on a virtual wall.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table artworks add column if not exists exhibition_opt_in boolean not null default true;
