// Demo-only extra on top of seed-demo.mjs: the venue team (pnpm demo:up).
// seed-demo makes the Wall Manager and Wall Consultant accounts but cannot
// grant them a venue, so /wall-manager would show "you manage no venues".
// Idempotent; refuses a non-local database.
import pg from "pg";

const url = process.env.SEED_DATABASE_URL;
if (!url) throw new Error("SEED_DATABASE_URL is not set");
const host = new URL(url).hostname;
if (!["127.0.0.1", "localhost"].includes(host)) throw new Error(`refusing non-local database host ${host}`);

const pool = new pg.Pool({ connectionString: url });
const VENUE = "seed_venue_amber";
const grants = [
  { email: "wall.manager@artwall.test", role: "wall_manager", id: "seed_vra_manager" },
  { email: "wall.consultant@artwall.test", role: "wall_consultant", id: "seed_vra_consultant" },
];

try {
  for (const g of grants) {
    const res = await pool.query(
      `insert into venue_role_assignments (id, user_id, venue_id, role)
       select $1, u.id, $2, $3 from "user" u where u.email = $4
       on conflict do nothing`,
      [g.id, VENUE, g.role, g.email]
    );
    console.log(`venue team: ${g.email} as ${g.role} on ${VENUE} (${res.rowCount ? "granted" : "already set"})`);
  }
} finally {
  await pool.end();
}
