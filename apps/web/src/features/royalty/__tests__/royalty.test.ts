import { decodeFunctionData, getAddress, parseAbi } from "viem";
import { describe, expect, it } from "vitest";

import { effectiveRoyalty, formatBps, MAX_ROYALTY_BPS, royaltyRequestSchema, safeSetRoyaltyCall } from "@/features/royalty/royalty";

const REG = "0x00000000000000000000000000000000000000a1" as const;
const WALLET = "0x00000000000000000000000000000000000000e5" as const;

describe("royaltyRequestSchema", () => {
  const base = { artworkId: "art_1", royaltyBps: "750", reason: "Matches my gallery contract" };
  it("accepts up to the contract cap, coercing the form value", () => {
    expect(royaltyRequestSchema.parse(base).royaltyBps).toBe(750);
    expect(royaltyRequestSchema.parse({ ...base, royaltyBps: MAX_ROYALTY_BPS }).royaltyBps).toBe(1000);
    expect(royaltyRequestSchema.parse({ ...base, receiverAddress: "" }).receiverAddress).toBeUndefined();
  });
  it("refuses above 10%, fractions, negatives, a bad or zero receiver, and no reason", () => {
    for (const bad of [
      { royaltyBps: 1001 },
      { royaltyBps: 7.5 },
      { royaltyBps: -1 },
      { receiverAddress: "0x123" },
      { receiverAddress: `0x${"0".repeat(40)}` },
      { reason: "  " },
    ]) {
      expect(royaltyRequestSchema.safeParse({ ...base, ...bad }).success).toBe(false);
    }
  });
});

describe("effectiveRoyalty", () => {
  it("uses the approved royalty, else the default with the caller's receiver", () => {
    expect(effectiveRoyalty(null, 400)).toEqual({ royaltyBps: 400, receiverAddress: null });
    expect(effectiveRoyalty({ royaltyBps: 900, receiverAddress: WALLET }, 400)).toEqual({ royaltyBps: 900, receiverAddress: WALLET });
  });
});

describe("safeSetRoyaltyCall", () => {
  it("encodes ArtworkRegistry.setRoyalty for the Safe Transaction Builder", () => {
    const tx = safeSetRoyaltyCall(REG, "42", WALLET, 750);
    expect(tx.to).toBe(REG);
    expect(tx.value).toBe("0");
    const decoded = decodeFunctionData({ abi: parseAbi(["function setRoyalty(uint256 tokenId, address receiver, uint96 bps)"]), data: tx.data });
    expect(decoded.functionName).toBe("setRoyalty");
    expect(decoded.args).toEqual([42n, getAddress(WALLET), 750n]);
  });
  it("refuses what the contract would refuse", () => {
    expect(() => safeSetRoyaltyCall(REG, "42", WALLET, 1001)).toThrow();
    expect(() => safeSetRoyaltyCall(REG, "42", `0x${"0".repeat(40)}`, 100)).toThrow();
  });
});

describe("formatBps", () => {
  it("shows bps and percent", () => {
    expect(formatBps(750)).toBe("750 bps (7.5%)");
    expect(formatBps(400)).toBe("400 bps (4%)");
  });
});
