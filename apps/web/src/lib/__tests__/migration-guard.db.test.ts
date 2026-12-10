import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/cron/uptime-check/route";
import { q } from "@/test/fixtures";

const files = readdirSync(join(process.cwd(), "../../packages/db/migrations")).filter((f) => f.endsWith(".sql")).sort();
const call = async () => {
  const res = await GET(new Request("http://t/api/cron/uptime-check", { headers: { authorization: "Bearer test-cron-secret" } }));
  expect(res.status).toBeLessThan(500);
  return (await res.json()) as { migrations: { ok: boolean; pending: string[] } };
};

/** The daily uptime cron against a real ledger: quiet when the database is current, names what is missing when it is not. */
describe("migration guard", () => {
  const missing = "9999_not_applied_yet.sql";
  beforeAll(() => {
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    vi.stubGlobal("fetch", async () => new Response("ok", { status: 200 })); // the page checks are not what is under test
  });
  afterAll(async () => {
    await q(`delete from pw_notifications where dedupe_key like 'migrations.pending:%'`);
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reports nothing pending on a fully migrated database", async () => {
    vi.stubEnv("EXPECTED_MIGRATIONS", files.join(","));
    expect((await call()).migrations).toMatchObject({ ok: true, pending: [] });
  });

  it("names the file the code expects and the database lacks", async () => {
    vi.stubEnv("EXPECTED_MIGRATIONS", [...files, missing].join(","));
    expect((await call()).migrations).toMatchObject({ ok: false, pending: [missing] });
  });
});
