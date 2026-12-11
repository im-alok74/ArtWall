import { describe, expect, it } from "vitest";

import { ChainStartupError, assertChainStartup, chainStartupProblems } from "@/features/blockchain/startup-check";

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

describe("assertChainStartup", () => {
  it("throws so the server stops instead of failing a user's first bind", () => {
    expect(() => assertChainStartup({ CHAIN_OUTBOX_ENABLED: "true" })).toThrow(ChainStartupError);
    expect(() => assertChainStartup({ CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: KEY })).not.toThrow();
  });
});

describe("instrumentation", () => {
  it("runs the check on the node runtime only", async () => {
    const { register } = await import("@/instrumentation");
    const env = process.env;
    try {
      process.env = { ...env, NEXT_RUNTIME: "edge", CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: "" };
      await expect(register()).resolves.toBeUndefined();
      process.env = { ...env, NEXT_RUNTIME: "nodejs", CHAIN_OUTBOX_ENABLED: "true", CHAIN_NFC_HASH_KEY: "" };
      await expect(register()).rejects.toThrow(ChainStartupError);
    } finally {
      process.env = env;
    }
  });
});
