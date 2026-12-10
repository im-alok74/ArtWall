/**
 * Which migration files this build shipped with that the database has not
 * applied. Deploys do not run migrations, so code can go live ahead of its
 * schema; this is what notices. EXPECTED_MIGRATIONS is filled at build time by
 * next.config.ts from packages/db/migrations.
 */
export function pendingMigrations(expected: string, applied: Iterable<string>): string[] {
  const done = new Set(applied);
  return expected.split(",").filter((name) => name && !done.has(name));
}
