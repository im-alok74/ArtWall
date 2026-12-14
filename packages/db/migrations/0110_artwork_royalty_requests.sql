-- 0110: per-artwork royalty.
--
-- Until now every artwork registered on chain with one default royalty
-- (CHAIN_DEFAULT_ROYALTY_BPS, 400 bps). An artist now changes the rate within
-- 0 to 10% and it applies at once (Bible §A2); a new receiver waits for a
-- Blockchain Admin, who can also set any royalty. Every change is a row here,
-- and the approved value is what the next on-chain registration (or mint
-- commitment) uses. The contract's hard cap stays 10% (ArtworkRegistry.MAX_ROYALTY_BPS =
-- 1000), so the database refuses more too. An artwork already on chain keeps
-- its registered royalty until the Safe calls setRoyalty (admin-only on chain):
-- the admin page shows that call ready to paste.
--
-- No begin/commit: scripts/migrate.mjs wraps each file. Safe to run twice.

create table if not exists artwork_royalty_requests (
  id               text        primary key,
  artwork_id       text        not null references artworks(id) on delete cascade,
  requested_by     text        not null references "user"(id) on delete cascade,
  royalty_bps      integer     not null check (royalty_bps between 0 and 1000),
  receiver_address text        check (receiver_address is null or receiver_address ~ '^0x[0-9a-fA-F]{40}$'),
  reason           text        not null check (char_length(reason) between 1 and 500),
  status           text        not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  reviewed_by      text        references "user"(id) on delete set null,
  reviewed_at      timestamptz,
  review_note      text        check (review_note is null or char_length(review_note) <= 500),
  created_at       timestamptz not null default now(),
  -- A decided request records who decided and when.
  constraint artwork_royalty_requests_review_check check (status = 'pending' or (reviewed_at is not null))
);

-- One open request per artwork at a time.
create unique index if not exists artwork_royalty_requests_open_uidx
  on artwork_royalty_requests (artwork_id) where status = 'pending';

create index if not exists artwork_royalty_requests_status_idx
  on artwork_royalty_requests (status, created_at);

-- The approved royalty per artwork (absent = the default).
create table if not exists artwork_royalties (
  artwork_id       text        primary key references artworks(id) on delete cascade,
  royalty_bps      integer     not null check (royalty_bps between 0 and 1000),
  receiver_address text        check (receiver_address is null or receiver_address ~ '^0x[0-9a-fA-F]{40}$'),
  request_id       text        not null references artwork_royalty_requests(id) on delete cascade,
  updated_at       timestamptz not null default now()
);

-- A lazy-mint commitment carries the royalty receiver it was made with: the
-- approved receiver when one exists, otherwise the artist's wallet (null on
-- rows made before this, which used the wallet).
alter table mint_commitments add column if not exists royalty_receiver text
  check (royalty_receiver is null or royalty_receiver ~ '^0x[0-9a-fA-F]{40}$');

-- Closed to the browser roles like every other table (0089): the app reads and
-- writes through its own connection, and the least-privilege role sees every row.
alter table artwork_royalty_requests enable row level security;
alter table artwork_royalties enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on artwork_royalty_requests;
    create policy artwall_app_all on artwork_royalty_requests for all to artwall_app using (true) with check (true);
    drop policy if exists artwall_app_all on artwork_royalties;
    create policy artwall_app_all on artwork_royalties for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
