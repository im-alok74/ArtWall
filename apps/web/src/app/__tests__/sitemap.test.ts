import { afterEach, expect, test, vi } from "vitest";

vi.mock("@/lib/db/index", () => ({
  db: {
    select: () => {
      throw new Error("connection refused");
    },
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

test("sitemap fails loudly when the DB query fails", async () => {
  vi.stubEnv("DATABASE_URL", "postgresql://u:p@db.invalid/x");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { default: sitemap, generateSitemaps } = await import("../sitemap");
  await expect(sitemap()).rejects.toThrow("connection refused");
  await expect(generateSitemaps()).rejects.toThrow("connection refused");
  expect(log).toHaveBeenCalled();
});

test("with no database configured the sitemap lists static pages only", async () => {
  vi.stubEnv("DATABASE_URL", "");
  const { default: sitemap, generateSitemaps } = await import("../sitemap");
  await expect(generateSitemaps()).resolves.toEqual([{ id: 0 }]);
  const entries = await sitemap();
  expect(entries.length).toBeGreaterThan(0);
  expect(entries.some((e) => e.url.includes("/artist/"))).toBe(false);
});
