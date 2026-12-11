import { describe, expect, it } from "vitest";

import { chainOutboxMisconfigured, chainStartupProblems, reportChainStartup } from "@/features/blockchain/startup-check";

const KEY = "k".repeat(32);

describe("chainStartupProblems", () => {
  it("asks nothing while the chain outbox is off", () => {
    expect(chainStartupProblems({})).toEqual([]);
    expect(chainStartupProblems({ CHAIN_OUTBOX_ENABLED: "false" })).toEqual([]);
  });

  it("needs CHAIN_NFC_HASH_KEY once the outbox is on", () => {
    expect(chainStartupProblems({ CHAIN_OUTBOX_ENABLED: "true" })).toEqual([expect.stringMatching(/^CHAIN_NFC_HASH_KEY is not set/)]);
    expect(chainStartupProblems({ CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: "short" })).toEqual([expect.stringMatching(/shorter than 32/)]);
    expect(chainStartupProblems({ CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: KEY })).toEqual([]);
  });

  it("never echoes the key itself", () => {
    const [problem] = chainStartupProblems({ CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: "secretvalue" });
    expect(problem).not.toContain("secretvalue");
  });
});

describe("reportChainStartup", () => {
  it("alerts once per problem and never throws, so the site keeps running", async () => {
    const alerts: string[] = [];
    const quiet = console.error;
    console.error = () => {};
    try {
      expect(await reportChainStartup({ CHAIN_OUTBOX_ENABLED: "true" }, async (key) => void alerts.push(key))).toHaveLength(1);
      expect(alerts).toEqual([expect.stringMatching(/^chain-config\.startup:CHAIN_NFC_HASH_KEY is not set/)]);
      // A failing alert is swallowed too.
      await expect(reportChainStartup({ CHAIN_OUTBOX_ENABLED: "true" }, async () => { throw new Error("db down"); })).resolves.toHaveLength(1);
      expect(await reportChainStartup({ CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: KEY }, async (key) => void alerts.push(key))).toEqual([]);
      expect(alerts).toHaveLength(1);
    } finally {
      console.error = quiet;
    }
  });

  it("treats the outbox as off while a setting is wrong", () => {
    expect(chainOutboxMisconfigured({ CHAIN_OUTBOX_ENABLED: "true" })).toBe(true);
    expect(chainOutboxMisconfigured({ CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: KEY })).toBe(false);
    expect(chainOutboxMisconfigured({})).toBe(false);
  });
});

describe("instrumentation", () => {
  it("starts with the outbox on and no key: no throw", async () => {
    const { register } = await import("@/instrumentation");
    const env = process.env;
    const quiet = console.error;
    console.error = () => {};
    try {
      process.env = { ...env, NEXT_RUNTIME: "edge", CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: "" };
      await expect(register()).resolves.toBeUndefined();
      process.env = { ...env, NEXT_RUNTIME: "nodejs", CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: "", ADMIN_EMAILS: "" };
      await expect(register()).resolves.toBeUndefined();
    } finally {
      process.env = env;
      console.error = quiet;
    }
  });
});
