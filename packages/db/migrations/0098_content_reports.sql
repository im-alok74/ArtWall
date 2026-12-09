-- 0098: visitor reports on an artwork, exhibition or profile (first slice).
--
-- Append-only except `status`: a report's subject, reason, note and reporter
-- never change. The reporter link is cleared (not the row) if the user is
-- erased. subject_id is a plain id, not a foreign key, so a report outlives
-- the thing it was about. One open report per reporter and subject.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create table if not exists content_reports (
  id text primary key,
  subject_type text not null check (subject_type in ('artwork', 'exhibition', 'profile')),
  subject_id text not null check (length(btrim(subject_id)) > 0),
  reporter_user_id text references "user"(id) on delete set null,
  reason text not null check (reason in ('stolen_copied', 'offensive', 'misleading', 'impersonation', 'spam', 'ip_violation', 'other')),
  note text check (note is null or length(note) <= 1000),
  status text not null default 'open' check (status in ('open', 'reviewing', 'actioned', 'dismissed')),
  created_at timestamptz not null default now()
);

create unique index if not exists content_reports_one_open_per_reporter
  on content_reports (reporter_user_id, subject_type, subject_id)
  where status = 'open' and reporter_user_id is not null;
create index if not exists content_reports_subject_idx on content_reports (subject_type, subject_id);
create index if not exists content_reports_status_idx on content_reports (status, created_at);

create or replace function content_reports_guard() returns trigger
language plpgsql as $fn$
declare
  o jsonb;
  n jsonb;
  k text;
begin
  if tg_op = 'UPDATE' then
    o := to_jsonb(old);
    n := to_jsonb(new);
    for k in select e.key from jsonb_each(n) e where e.value is distinct from o -> e.key loop
      continue when k = 'status';
      continue when k = 'reporter_user_id' and n -> k = 'null'::jsonb;
      raise exception 'content_reports is append-only: column "%" cannot be changed', k
        using errcode = 'restrict_violation';
    end loop;
    return new;
  end if;
  raise exception 'content_reports is append-only: % is not allowed', tg_op
    using errcode = 'restrict_violation';
end
$fn$;

create or replace trigger content_reports_guard
  before update or delete on content_reports
  for each row execute function content_reports_guard();
create or replace trigger content_reports_no_truncate
  before truncate on content_reports
  for each statement execute function content_reports_guard();

-- Server-only, as 0089 does for the tables that existed then.
alter table content_reports enable row level security;

do $do$
begin
  if exists (select 1 from pg_roles where rolname = 'artwall_app') then
    drop policy if exists artwall_app_all on content_reports;
    create policy artwall_app_all on content_reports for all to artwall_app using (true) with check (true);
  end if;
end
$do$;
