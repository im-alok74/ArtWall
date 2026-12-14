-- 0112: the indexer reads every contract, not only the registry and distributor.
--
-- chain_security_events keeps the logs that change who controls a contract or
-- how it behaves: roles granted or revoked, pause and unpause, upgrades
-- scheduled, cancelled or done, the daily write cap, and the wiring between
-- contracts. Each one also raises an admin alert, so a change nobody in the
-- team made is seen the next time the indexer runs. Rows are keyed by
-- (tx_hash, log_index) like provenance_events, so re-reading a range is a no-op.
--
-- provenance_events gains one kind, 'royalty_updated', for setRoyalty. The NFC
-- bind and the exhibition events use the existing 'bound' and 'exhibited'.
--
-- No begin/commit: scripts/migrate.mjs wraps each file. Safe to run twice.

create table if not exists chain_security_events (
  id            text        primary key,
  contract      text        not null,
  address       text        not null check (address ~ '^0x[0-9a-f]{40}$'),
  event_name    text        not null,
  args          jsonb       not null default '{}'::jsonb,
  tx_hash       text        not null check (tx_hash ~ '^0x[0-9a-f]{64}$'),
  log_index     integer     not null check (log_index >= 0),
  block_number  bigint      not null check (block_number >= 0),
  created_at    timestamptz not null default now(),
  unique (tx_hash, log_index)
);

create index if not exists chain_security_events_block_idx on chain_security_events (block_number desc);

alter table provenance_events drop constraint if exists provenance_events_event_type_check;
alter table provenance_events add constraint provenance_events_event_type_check
  check (event_type in ('created','certified','bound','exhibited','sold','transferred','minted',
                        'registered','metadata_updated','status_changed','settled','royalty_updated'));

alter table chain_security_events enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on chain_security_events;
    create policy artwall_app_all on chain_security_events for all to artwall_app using (true) with check (true);
    -- A record of what happened on chain: the app adds rows and never changes them.
    revoke update, delete, truncate on chain_security_events from artwall_app;
  end if;
end
$do$;
