-- 0115: Rang, ArtWall's in-app token wallet (1 Rang = ₹1).
--
-- Alok (2026-12-11): earners (artists, galleries, curators) get their earnings as
-- Rang, and can withdraw them to a bank or spend them on ArtWall. Rang is a
-- balance in ArtWall's own books, not a crypto token: a payout ArtWall already owes
-- becomes Rang the moment it is created, and a withdrawal is paid by Finance to the
-- earner's bank, exactly like a payout used to be.
--
--   rang_accounts   one row per user; balance_paise can never go below zero
--   rang_entries    append-only movements (earning, withdrawal, reversal, spend, refund)
--   rang_withdrawals a request to pay the balance out to the bank; Finance pays or rejects
--   payouts.settled_via  'rang' when a payout was credited to the wallet instead of paid by bank
--   marketplace_settings.rang_payouts  the switch (on, as Alok asked)
--
-- Amounts are in paise, so 1 Rang = 100 paise and a balance like 1,234.56 Rang is exact.

alter table marketplace_settings add column if not exists rang_payouts boolean not null default true;

alter table payouts add column if not exists settled_via text;
alter table payouts drop constraint if exists payouts_settled_via_check;
alter table payouts add constraint payouts_settled_via_check check (settled_via is null or settled_via in ('bank', 'rang'));

create table if not exists rang_accounts (
  user_id text primary key references "user" (id) on delete restrict,
  balance_paise bigint not null default 0 check (balance_paise >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists rang_entries (
  id text primary key,
  user_id text not null references rang_accounts (user_id) on delete restrict,
  -- Money is never negative (DB-2.08): the amount is positive and the direction says which way it moved.
  direction text not null check (direction in ('credit', 'debit')),
  amount_paise bigint not null check (amount_paise > 0),
  kind text not null check (kind in ('earning', 'withdrawal', 'withdrawal_reversed', 'spend', 'spend_refunded')),
  -- What caused it (payout:<id>, withdrawal:<id>, ...): written once per source.
  source_ref text not null unique,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists rang_entries_user_idx on rang_entries (user_id, created_at desc);

-- A movement is a record of what happened: never edited or deleted.
create or replace function rang_entries_append_only() returns trigger
language plpgsql as $$
begin
  raise exception 'rang_entries is append-only: % not permitted', tg_op using errcode = 'restrict_violation';
end;
$$;
drop trigger if exists rang_entries_no_mutate on rang_entries;
create trigger rang_entries_no_mutate before update or delete on rang_entries
  for each row execute function rang_entries_append_only();

create table if not exists rang_withdrawals (
  id text primary key,
  user_id text not null references rang_accounts (user_id) on delete restrict,
  amount_paise bigint not null check (amount_paise > 0),
  status text not null default 'requested' check (status in ('requested', 'paid', 'rejected')),
  utr text,
  decided_by text,
  decided_at timestamptz,
  note text,
  created_at timestamptz not null default now(),
  constraint rang_withdrawals_paid_utr check (status <> 'paid' or (utr is not null and decided_at is not null)),
  constraint rang_withdrawals_rejected_note check (status <> 'rejected' or (note is not null and decided_at is not null))
);
create index if not exists rang_withdrawals_open_idx on rang_withdrawals (created_at) where status = 'requested';
-- One open withdrawal per earner, enforced by the database (two requests at once make one).
create unique index if not exists rang_withdrawals_one_open_per_user on rang_withdrawals (user_id) where status = 'requested';
create index if not exists rang_withdrawals_user_idx on rang_withdrawals (user_id, created_at desc);

alter table rang_accounts enable row level security;
alter table rang_entries enable row level security;
alter table rang_withdrawals enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on rang_accounts;
    create policy artwall_app_all on rang_accounts for all to artwall_app using (true) with check (true);
    drop policy if exists artwall_app_all on rang_entries;
    create policy artwall_app_all on rang_entries for all to artwall_app using (true) with check (true);
    drop policy if exists artwall_app_all on rang_withdrawals;
    create policy artwall_app_all on rang_withdrawals for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
