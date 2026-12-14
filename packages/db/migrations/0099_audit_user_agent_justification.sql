-- 0099: admin audit rows can carry the caller's user agent and a written justification.
--
-- Both nullable: old rows and non-request writers have neither. The IP stays in actor_ip (0044).
-- Insert-only columns like the rest of the table: the append-only trigger (0028) still refuses
-- any UPDATE, so these cannot be edited afterwards.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table pw_audit_log add column if not exists user_agent text;
alter table pw_audit_log add column if not exists justification text;
