-- 0092: blocked artworks, which no exhibition or virtual wall may show.
--
-- A separate table rather than columns on artworks: the reason is staff-only,
-- and rows are kept after a block is lifted so the history stays readable.

begin;

create table if not exists artwork_blocks (
  id text primary key,
  artwork_id text not null references artworks(id) on delete cascade,
  reason text not null check (length(btrim(reason)) > 0),
  blocked_by text references "user"(id) on delete set null,
  blocked_at timestamptz not null default now(),
  lifted_by text references "user"(id) on delete set null,
  lifted_at timestamptz
);

-- At most one live block per artwork.
create unique index if not exists artwork_blocks_live_uniq on artwork_blocks (artwork_id) where lifted_at is null;
create index if not exists artwork_blocks_blocked_by_idx on artwork_blocks (blocked_by);
create index if not exists artwork_blocks_lifted_by_idx on artwork_blocks (lifted_by);

-- Server-only, as 0089 does for the tables that existed then.
alter table artwork_blocks enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on artwork_blocks;
    create policy artwall_app_all on artwork_blocks for all to artwall_app using (true) with check (true);
  end if;
end
$do$;

create or replace function refuse_blocked_artwork() returns trigger
language plpgsql set search_path = public, pg_temp as $fn$
begin
  if exists (select 1 from artwork_blocks where artwork_id = new.artwork_id and lifted_at is null) then
    raise exception 'ARTWORK_BLOCKED' using errcode = 'check_violation';
  end if;
  return new;
end
$fn$;

drop trigger if exists exhibition_artworks_refuse_blocked on exhibition_artworks;
create trigger exhibition_artworks_refuse_blocked
  before insert or update of artwork_id on exhibition_artworks
  for each row execute function refuse_blocked_artwork();

drop trigger if exists virtual_wall_placements_refuse_blocked on virtual_wall_placements;
create trigger virtual_wall_placements_refuse_blocked
  before insert or update of artwork_id on virtual_wall_placements
  for each row execute function refuse_blocked_artwork();

commit;
