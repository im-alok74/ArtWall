import { existsSync, readdirSync } from "node:fs";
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

  it("polls only addresses the app actually serves, and treats the unknown-certificate 404 as up", async () => {
    // Walk src/app the way the router does: a segment matches its own folder or a [param] folder.
    const served = (path: string) => {
      let dir = join(process.cwd(), "src/app");
      for (const seg of path.split("/").filter(Boolean)) {
        const next = existsSync(join(dir, seg)) ? seg : readdirSync(dir).find((d) => d.startsWith("["));
        if (!next) return false;
        dir = join(dir, next);
      }
      return ["page.tsx", "route.ts"].some((f) => existsSync(join(dir, f)));
    };
    const polled: string[] = [];
    vi.stubGlobal("fetch", async (url: URL) => {
      polled.push(url.pathname);
      return new Response("", { status: url.pathname.startsWith("/verify/") ? 404 : 200 });
    });
    const res = await GET(new Request("http://t/api/cron/uptime-check", { headers: { authorization: "Bearer test-cron-secret" } }));
    const body = (await res.json()) as { results: { name: string; ok: boolean }[] };
    expect(polled.filter((p) => !served(p))).toEqual([]);
    expect(body.results.filter((r) => !r.ok)).toEqual([]);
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
