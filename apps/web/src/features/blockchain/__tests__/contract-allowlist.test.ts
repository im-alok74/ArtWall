import { describe, expect, it } from "vitest";

import { BASE_MAINNET, ContractNotAllowedError, assertWriteAllowed, checkAllowlist } from "@/features/blockchain/contract-allowlist";

const REG = "0x00000000000000000000000000000000000000A1";
const DIST = "0x00000000000000000000000000000000000000b2";
const WALL = "0x00000000000000000000000000000000000000c3";
const SEPOLIA = 84532;

describe("checkAllowlist", () => {
  it("accepts well-formed, distinct addresses and builds the write set", () => {
    const v = checkAllowlist({ ARTWORK_REGISTRY_ADDRESS: REG, REVENUE_DISTRIBUTOR_ADDRESS: DIST }, SEPOLIA);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.addresses).toEqual({ artworkRegistry: REG, revenueDistributor: DIST });
    expect([...v.allowed]).toEqual([REG.toLowerCase(), DIST]);
  });

  it("is empty but fine when nothing is configured", () => {
    expect(checkAllowlist({}, BASE_MAINNET)).toMatchObject({ ok: true, addresses: {} });
  });

  it("rejects malformed, zero and duplicated addresses", () => {
    const v = checkAllowlist(
      {
        ARTWORK_REGISTRY_ADDRESS: REG,
        REVENUE_DISTRIBUTOR_ADDRESS: REG.toLowerCase(), // same contract twice
        WALL_REGISTRY_ADDRESS: "0x1234",
        EXHIBITION_MANAGER_ADDRESS: `0x${"0".repeat(40)}`,
      },
      SEPOLIA,
    );
    expect(v.ok).toBe(false);
    if (v.ok) return;
    expect(v.errors).toEqual([
      "REVENUE_DISTRIBUTOR_ADDRESS is the same address as ARTWORK_REGISTRY_ADDRESS",
      "WALL_REGISTRY_ADDRESS is not a 20-byte hex address",
      "EXHIBITION_MANAGER_ADDRESS is the zero address",
    ]);
  });

  it("on Base mainnet, refuses every address while no deployment is committed", () => {
    const v = checkAllowlist({ ARTWORK_REGISTRY_ADDRESS: REG }, BASE_MAINNET, { [BASE_MAINNET]: {} });
    expect(v).toEqual({
      ok: false,
      errors: ["ARTWORK_REGISTRY_ADDRESS is set but no ArtworkRegistry is committed for Base mainnet (config/deployments/8453.json)"],
    });
  });

  it("on Base mainnet, each address must be the committed one for that same contract", () => {
    const committed = { [BASE_MAINNET]: { ArtworkRegistry: REG.toLowerCase(), RevenueDistributor: DIST } };
    expect(checkAllowlist({ ARTWORK_REGISTRY_ADDRESS: REG, REVENUE_DISTRIBUTOR_ADDRESS: DIST }, BASE_MAINNET, committed).ok).toBe(true);
    // Swapped: both addresses are deployed ones, but each points at the other contract.
    const swapped = checkAllowlist({ ARTWORK_REGISTRY_ADDRESS: DIST, REVENUE_DISTRIBUTOR_ADDRESS: REG }, BASE_MAINNET, committed);
    expect(swapped).toEqual({
      ok: false,
      errors: [
        "ARTWORK_REGISTRY_ADDRESS is not the committed ArtworkRegistry for Base mainnet",
        "REVENUE_DISTRIBUTOR_ADDRESS is not the committed RevenueDistributor for Base mainnet",
      ],
    });
    // The env list cannot widen it on mainnet.
    const viaEnv = checkAllowlist({ WALL_REGISTRY_ADDRESS: WALL, CHAIN_ALLOWED_CONTRACTS: WALL }, BASE_MAINNET, committed);
    expect(viaEnv.ok).toBe(false);
  });

  it("on a testnet, refuses an address CHAIN_ALLOWED_CONTRACTS does not hold, whatever its case", () => {
    const pinned = `${REG.toLowerCase()}, ${DIST.toUpperCase().replace("0X", "0x")}`;
    expect(checkAllowlist({ ARTWORK_REGISTRY_ADDRESS: REG, REVENUE_DISTRIBUTOR_ADDRESS: DIST, CHAIN_ALLOWED_CONTRACTS: pinned }, SEPOLIA).ok).toBe(true);
    const v = checkAllowlist({ ARTWORK_REGISTRY_ADDRESS: REG, WALL_REGISTRY_ADDRESS: WALL, CHAIN_ALLOWED_CONTRACTS: pinned }, SEPOLIA);
    expect(v).toEqual({ ok: false, errors: ["WALL_REGISTRY_ADDRESS is not in CHAIN_ALLOWED_CONTRACTS"] });
  });

  it("reports a malformed pinned entry", () => {
    const v = checkAllowlist({ CHAIN_ALLOWED_CONTRACTS: `${REG},nope` }, SEPOLIA);
    expect(v.ok).toBe(false);
  });
});

describe("assertWriteAllowed", () => {
  const allowed = new Set([REG.toLowerCase()]);
  it("lets an allowlisted target through in any case", () => {
    expect(() => assertWriteAllowed(REG, allowed)).not.toThrow();
  });
  it("refuses anything else", () => {
    expect(() => assertWriteAllowed(WALL, allowed)).toThrow(ContractNotAllowedError);
    expect(() => assertWriteAllowed("not-an-address", allowed)).toThrow(ContractNotAllowedError);
  });
});
