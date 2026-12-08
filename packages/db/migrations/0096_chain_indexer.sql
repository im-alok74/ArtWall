-- 0096: on-chain event indexer (audit Phase 6).
--
-- chain_index_cursor remembers the last block the indexer has fully processed, so a
-- run resumes where the last one stopped. provenance_events gains log_index; together
-- with tx_hash it identifies one on-chain log, and the partial unique index makes
-- re-reading a block range a no-op (rows written before the indexer have no log_index
-- and are outside the index).

create table if not exists chain_index_cursor (
  name        text primary key,
  last_block  bigint not null check (last_block >= 0),
  updated_at  timestamptz not null default now()
);

alter table provenance_events add column if not exists log_index integer;

create unique index if not exists provenance_events_chain_log_uq
  on provenance_events (tx_hash, log_index)
  where tx_hash is not null and log_index is not null;

-- The indexer writes four new kinds of event; widen the 0013 check to allow them
-- (the existing seven are unchanged, so every existing row still satisfies it).
alter table provenance_events drop constraint if exists provenance_events_event_type_check;
alter table provenance_events add constraint provenance_events_event_type_check
  check (event_type in ('created','certified','bound','exhibited','sold','transferred','minted',
                        'registered','metadata_updated','status_changed','settled'));

alter table chain_index_cursor enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on chain_index_cursor;
    create policy artwall_app_all on chain_index_cursor for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
