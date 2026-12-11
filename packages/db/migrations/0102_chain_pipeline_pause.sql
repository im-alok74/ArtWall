-- 0102: an admin switch that pauses the app's chain pipeline.
--
-- Paused, the chain-outbox worker sends nothing and the merkle-root cron
-- anchors nothing new (it still confirms roots already sent). Writes keep
-- being queued, so nothing is lost; resuming sends them. This is the app's
-- own brake. Stopping the contracts themselves is the Safe's pause() on each
-- proxy: the app never holds the pauser key.
--
-- No begin/commit: scripts/migrate.mjs wraps each file. Safe to run twice.

create table if not exists chain_pipeline_state (
  id          smallint    primary key default 1 check (id = 1),
  paused      boolean     not null default false,
  reason      text        check (reason is null or char_length(reason) <= 500),
  changed_by  text        references "user"(id) on delete set null,
  changed_at  timestamptz not null default now()
);

insert into chain_pipeline_state (id) values (1) on conflict (id) do nothing;
