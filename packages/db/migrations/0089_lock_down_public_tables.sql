-- The app reads and writes through the owner connection, which bypasses RLS.
-- The browser-facing roles (anon, authenticated) get nothing they do not need.

-- RLS on every public table, so a database rebuilt from these files is closed
-- by default rather than depending on a trigger that lives outside the repo.
do $do$
declare t record;
begin
  for t in
    select c.oid::regclass as name
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity
  loop
    execute format('alter table %s enable row level security', t.name);
  end loop;
end
$do$;

-- RLS would blind the least-privilege server role (0035) too. Its table grants
-- already say what it may do, so let it see every row.
do $do$
declare t record;
begin
  if not exists (select 1 from pg_roles where rolname = 'artwall_app') then return; end if;
  for t in
    select c.oid::regclass as name
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p')
       and not exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'artwall_app_all')
  loop
    execute format('create policy artwall_app_all on %s for all to artwall_app using (true) with check (true)', t.name);
  end loop;
end
$do$;

do $do$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'auth') then
    raise notice '0089: no auth schema, skipping Supabase role changes.';
    return;
  end if;

  -- Profile writes go through the server only. The old policy limited which row,
  -- not which columns.
  drop policy if exists user_update_own_profile on public."user";
  revoke insert, update, delete, truncate on public."user" from anon, authenticated;

  drop policy if exists user_select_own on public."user";
  create policy user_select_own on public."user"
    for select to authenticated using ((select auth.uid())::text = id);
end
$do$;
