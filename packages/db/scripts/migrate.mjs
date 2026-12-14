/**
 * Apply SQL migrations in packages/db/migrations, in filename order.
 *
 * Each file's statements + the ledger insert run inside a single transaction,
 * so a mid-file failure rolls back cleanly instead of leaving partial state.
 *
 * Usage:  node --env-file=.env scripts/migrate.mjs
 *         ... --status   apply nothing; list pending files and exit 1 if there are any
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

import pg from "pg";

const DIR = join(import.meta.dirname, "..", "migrations");

if (!process.env.DATABASE_URL) {
  console.error(
    "DATABASE_URL is not set. Run with:  node --env-file=.env scripts/migrate.mjs"
  );
  process.exit(1);
}

// Plain TCP (pg), so the same script migrates Neon and a CI Postgres container.
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

if (process.argv.includes("--status")) {
  const { rows } = await pool.query("select to_regclass('public._migrations') is not null as has");
  const done = new Set(rows[0].has ? (await pool.query("select name from _migrations")).rows.map((r) => r.name) : []);
  const pending = (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort().filter((f) => !done.has(f));
  if (pending.length) console.log(`${pending.length} pending:`);
  for (const f of pending) console.log(`  ${f}`);
  if (!pending.length) console.log("Database is up to date.");
  console.log(`(database host: ${new URL(process.env.DATABASE_URL).hostname})`);
  await pool.end();
  process.exit(pending.length ? 1 : 0);
}

// One runner at a time: two concurrent deploys must not apply the same file.
// Session lock, so it needs a direct connection; pool.end() releases it.
const lock = await pool.connect();
await lock.query("select pg_advisory_lock(hashtext('artwall:migrate'))");

await pool.query(`
  create table if not exists _migrations (
    name       text primary key,
    applied_at timestamptz not null default now()
  )
`);

const applied = new Set(
  (await pool.query("select name from _migrations")).rows.map((row) => row.name)
);

const files = (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort();
let count = 0;

for (const file of files) {
  if (applied.has(file)) {
    console.log(`· ${file} (already applied)`);
    continue;
  }

  // The whole file goes to the server as one simple-protocol query. Postgres
  // parses it itself, so dollar-quoted ($$) function/trigger bodies, semicolons
  // inside string literals and trailing comments all just work. Splitting on
  // ";" client-side (the old approach) broke every PL/pgSQL body.
  const body = await readFile(join(DIR, file), "utf8");

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(body);
    await client.query("INSERT INTO _migrations (name) VALUES ($1)", [file]);
    await client.query("COMMIT");
    console.log(`✓ ${file}`);
    count += 1;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error(`✗ ${file}:`, error.message ?? error);
    process.exit(1);
  } finally {
    client.release();
  }
}

lock.release();
await pool.end();

console.log(
  count === 0 ? "Nothing to apply." : `Applied ${count} migration(s).`
);
