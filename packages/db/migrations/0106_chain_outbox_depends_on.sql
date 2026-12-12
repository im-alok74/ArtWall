-- 0106: chain_outbox rows can wait for other rows (by idempotency key).
--
-- Some chain writes only make sense after another one has landed: a sale's
-- settlement after its artwork_register, an exhibition's schedule after the
-- slot is registered and the artwork attested, its activation after the
-- schedule. Until now a dependent row was simply tried, reverted in
-- simulation (UnknownArtwork, UnknownExhibition, ...) and burned one of its
-- eight attempts per try. Now the claim query skips a row until every row it
-- names here is confirmed, so it spends no attempt waiting.
--
-- A row whose prerequisite is dead stays pending: nothing it would write can
-- succeed until the prerequisite is fixed and retried from /admin/chain.
--
-- No begin/commit: scripts/migrate.mjs wraps each file in one transaction.
-- Safe to run twice (migrations-check.mjs does).

alter table chain_outbox add column if not exists depends_on text[];

-- The claim query looks the prerequisite up by idempotency_key (already unique)
-- and filters the queue by status and due time.
create index if not exists chain_outbox_due_idx
  on chain_outbox (status, next_attempt_at)
  where status = 'pending';
