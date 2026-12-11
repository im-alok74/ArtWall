import { runCron } from "@/lib/cron";
import { getSql } from "@/lib/db";
import { pendingMigrations } from "@/lib/pending-migrations";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { siteConfig } from "@/config/site";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Uptime checks, with alerting (PERF-3.02).
 *
 * The four surfaces docs/runbooks/incident-runbook.md's "Uptime checks" section asks
 * an external monitor to poll. This cron is a genuine, self-contained second
 * layer this project can actually run with zero external account: it polls
 * the same four endpoints and pages admins (via the existing `alertAdmins`
 * queue, same as every other cron job in this directory) on failure.
 *
 * Cadence ceiling: Vercel Hobby only allows daily cron schedules (every
 * existing entry in vercel.json is `* * *` daily — a constraint this project
 * has hit before). That means this job can only ever catch an outage once a
 * day, not within minutes. A real external uptime monitor (UptimeRobot/
 * Better Stack, polling every 1-5 min) is still genuinely necessary for fast
 * detection and is NOT replaced by this cron - this is a free daily backstop
 * that pages admins even if nobody ever configures that external monitor,
 * not a substitute for one. docs/runbooks/incident-runbook.md documents both layers.
 */

const BASE_URL = process.env.NEXT_PUBLIC_APP_URL ?? siteConfig.url;

const TARGETS = [
  { name: "home", path: "/" },
  { name: "marketplace", path: "/discover" },
  // There is no bare /verify page. An unknown code still renders the page and looks it up in the
  // database; "not found" is the healthy answer, so 404 counts as up.
  { name: "verify", path: "/verify/uptime-probe", alsoUp: 404 },
  { name: "razorpay-webhook", path: "/api/physical-wall/razorpay/webhook" },
];

async function checkOne(path: string, alsoUp?: number): Promise<{ ok: boolean; status: number | null; error?: string }> {
  try {
    const res = await fetch(new URL(path, BASE_URL), {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    // The webhook's own GET health check reports 503 on a real dependency
    // failure (see its route comment) - anything else 2xx/3xx counts as up.
    return { ok: res.status < 400 || res.status === alsoUp, status: res.status };
  } catch (error) {
    return { ok: false, status: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Deploys don't run migrations; page the admins when the database is behind the code. A failed lookup is a failure too. */
async function checkMigrations() {
  try {
    const rows = await getSql().query<{ name: string }>("select name from _migrations", []);
    const pending = pendingMigrations(process.env.EXPECTED_MIGRATIONS ?? "", rows.map((r) => r.name));
    return { ok: pending.length === 0, pending, error: undefined as string | undefined };
  } catch (error) {
    return { ok: false, pending: [] as string[], error: error instanceof Error ? error.message : String(error) };
  }
}

export async function GET(request: Request) {
  return runCron("uptime-check", request, async () => {
    const results = await Promise.all(
      TARGETS.map(async (t) => ({ ...t, ...(await checkOne(t.path, t.alsoUp)) }))
    );
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) {
      const today = new Date().toISOString().slice(0, 10);
      await alertAdmins(
        `uptime-check.failed:${today}`,
        `Uptime check failed: ${failed.map((f) => f.name).join(", ")}`,
        failed
          .map((f) => `${f.name} (${f.path}): status=${f.status ?? "no response"}${f.error ? `, error=${f.error}` : ""}`)
          .join("\n")
      );
    }
    const migrations = await checkMigrations();
    if (!migrations.ok) {
      const today = new Date().toISOString().slice(0, 10);
      await alertAdmins(
        `migrations.pending:${today}`,
        migrations.error ? "Could not check database migrations" : `${migrations.pending.length} database migration(s) not applied`,
        migrations.error ?? `The deployed code expects these; run pnpm db:migrate: ${migrations.pending.join(", ")}`
      );
    }
    return { processed: results.length + 1, errors: failed.length + (migrations.ok ? 0 : 1), results, migrations };
  });
}
