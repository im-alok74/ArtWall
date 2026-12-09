-- 0101: optional facts about the physical work: weight, condition, edition and signed.
--
-- All nullable (is_signed defaults to false): older works need nothing filled in. The edition
-- number may only be set together with an edition size, and never above it. These are the
-- artist's own statements; the editions table (0013) stays the certificate-side record.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table artworks add column if not exists weight_grams integer;
alter table artworks add column if not exists condition text;
alter table artworks add column if not exists edition_size integer;
alter table artworks add column if not exists edition_number integer;
alter table artworks add column if not exists is_signed boolean not null default false;

do $do$
begin
  if not exists (select 1 from pg_constraint where conname = 'artworks_weight_positive') then
    alter table artworks add constraint artworks_weight_positive check (weight_grams is null or weight_grams > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'artworks_condition_known') then
    alter table artworks add constraint artworks_condition_known
      check (condition is null or condition in ('new', 'excellent', 'good', 'fair'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'artworks_edition_size_positive') then
    alter table artworks add constraint artworks_edition_size_positive check (edition_size is null or edition_size > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'artworks_edition_number_in_size') then
    alter table artworks add constraint artworks_edition_number_in_size
      check (edition_number is null or (edition_size is not null and edition_number between 1 and edition_size));
  end if;
end
$do$;
