-- 0090: transactional outbox for on-chain writes (audit Phase 3).
--
-- A chain write is a row created in the SAME database transaction as the business
-- change that needs it, so "the sale committed but the chain write was lost" cannot
-- happen. A worker submits the rows, tracks them to confirmation, retries with
-- backoff and dead-letters after max attempts.
--
--   pending    queued or waiting for its next retry (next_attempt_at)
--   submitted  broadcast, tx_hash known, waiting for confirmations
--   confirmed  mined and past the confirmation depth (or already applied on chain)
--   dead       gave up (max attempts or a revert); stays for an admin to look at
--
-- idempotency_key is the on-chain id of the thing being written (saleId,
-- exhibition id, token id), so enqueueing the same write twice is a no-op and a
-- re-submission after a crash hits the contract's own single-use check.
-- claimed_at marks a row a worker has taken; it is stale after 10 minutes and
-- re-claimable, exactly like the notification outbox (0052).

create table if not exists chain_outbox (
  id               text primary key,
  idempotency_key  text not null unique,
  kind             text not null,
  payload          jsonb not null,
  status           text not null default 'pending'
                   check (status in ('pending', 'submitted', 'confirmed', 'dead')),
  attempts         integer not null default 0 check (attempts >= 0),
  next_attempt_at  timestamptz not null default now(),
  claimed_at       timestamptz,
  tx_hash          text,
  block_number     bigint,
  last_error       text,
  submitted_at     timestamptz,
  confirmed_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists chain_outbox_due_idx
  on chain_outbox (next_attempt_at)
  where status = 'pending';
create index if not exists chain_outbox_submitted_idx
  on chain_outbox (submitted_at)
  where status = 'submitted';

-- Closed by default like every other public table (0089): the app uses the owner
-- connection (bypasses RLS); browser roles get no policy, so no access.
alter table chain_outbox enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on chain_outbox;
    create policy artwall_app_all on chain_outbox for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
