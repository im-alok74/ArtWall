-- 0096: the artist's declaration, recorded when a work is published.
--
-- One row per artwork and declaration version, so republishing the same version
-- adds nothing. Append-only: a row can only go away with its artwork, and the
-- user link is cleared (not the row) if the user is erased.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create table if not exists artwork_declarations (
  id text primary key,
  artwork_id text not null references artworks(id) on delete cascade,
  user_id text references "user"(id) on delete set null,
  version text not null check (length(btrim(version)) > 0),
  accepted_at timestamptz not null default now(),
  unique (artwork_id, version)
);

create index if not exists artwork_declarations_user_idx on artwork_declarations (user_id);

-- Server-only, as 0089 does for the tables that existed then.
alter table artwork_declarations enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on artwork_declarations;
    create policy artwall_app_all on artwork_declarations for all to artwall_app using (true) with check (true);
  end if;
end
$do$;

create or replace trigger artwork_declarations_append_only
  before update or delete on artwork_declarations
  for each row execute function artwall_append_only('{user_id}', '', 'orphan');
create or replace trigger artwork_declarations_no_truncate
  before truncate on artwork_declarations
  for each statement execute function artwall_append_only();
