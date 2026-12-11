// Start the demo app and its background jobs.
//
// The deployed app runs these jobs from a scheduler (apps/api); locally this
// script calls the same cron endpoints so chain writes, the indexer and the
// daily Merkle anchor actually happen while you click through the demo.
import { spawn } from "node:child_process";

import { ENV_FILE, ROOT, fail, has, log, readEnvFile, run } from "./lib.mjs";
import { ensureChain } from "./chain.mjs";

const env = readEnvFile(ENV_FILE);
if (!env.CRON_SECRET) fail("apps/web/.env.development.local is missing. Run `pnpm demo:up` first.");
if (!has("docker", ["info"])) fail("Docker is not running. Start Docker Desktop first.");

const status = run("pnpm", ["exec", "supabase", "status"], { capture: true, allowFail: true });
if (status.status !== 0) {
  log("dev", "local Supabase is not running, starting it (run `pnpm demo:up` if this is a fresh machine)");
  run("node", ["scripts/demo/supabase-start.mjs"]);
}
await ensureChain();

const app = spawn("pnpm", ["--filter", "@artwall/web", "dev"], {
  cwd: ROOT,
  stdio: "inherit",
  shell: process.platform === "win32",
});
app.on("exit", (code) => process.exit(code ?? 0));

const BASE = "http://localhost:3000";
const JOBS = [
  { path: "/api/cron/chain-outbox", everyMs: 15_000 },
  { path: "/api/cron/chain-indexer", everyMs: 20_000 },
  { path: "/api/cron/merkle-root", everyMs: 5 * 60_000 },
  { path: "/api/cron/demand-aggregate", everyMs: 60_000 },
  { path: "/api/cron/deliver-notifications", everyMs: 60_000 },
];
const lastRun = new Map();

async function tick() {
  for (const job of JOBS) {
    if (Date.now() - (lastRun.get(job.path) ?? 0) < job.everyMs) continue;
    lastRun.set(job.path, Date.now());
    try {
      const res = await fetch(BASE + job.path, { headers: { authorization: `Bearer ${env.CRON_SECRET}` } });
      const body = (await res.text()).slice(0, 200).replace(/\s+/g, " ");
      if (!res.ok || /"(submitted|confirmed|indexed|failed|dead)":\s*[1-9]/.test(body)) {
        console.log(`[demo jobs] ${job.path} -> ${res.status} ${body}`);
      }
    } catch {
      // The app is still starting; try again next tick.
    }
  }
}
log("dev", "app starting on http://localhost:3000; background jobs run every 15-60 s");
setTimeout(() => setInterval(tick, 5_000), 20_000);

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => app.kill(signal));
