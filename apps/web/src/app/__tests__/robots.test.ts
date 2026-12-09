import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("robots disallows private routes and keeps the public catalogue open", async () => {
  vi.stubEnv("DATABASE_URL", "");
  const { default: robots } = await import("../robots");
  const rules = await robots();
  const rule = Array.isArray(rules.rules) ? rules.rules[0] : rules.rules;
  expect(rule?.allow).toBe("/");
  expect(rule?.disallow).toEqual(
    expect.arrayContaining(["/checkout/", "/cart/", "/orders/", "/studio/", "/api/"])
  );
});
