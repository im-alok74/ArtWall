import type { Address } from "viem";

import { COMMITTED_DEPLOYMENTS, type Deployment, type DeployedName } from "@/config/chain-deployments";

/**
 * §118 contract allowlist. Pure (env in, verdict out) so every rule is unit
 * tested; the on-chain half (bytecode + role checks) is in outbox-chain.ts.
 *
 * Three rules, all fail closed:
 *  1. Each configured contract address is a well-formed, nonzero address, and
 *     no two contracts share one (a copy-paste slip would point, say,
 *     settlements at the registry).
 *  2. A second list of the deployed proxies that the address variables must
 *     match. On Base mainnet it is the committed deployment
 *     (config/deployments/8453.json, copied from DeployAll's output), and each
 *     address must be the one committed for that same contract: changing a
 *     setting cannot redirect the operator key without a reviewed commit. On
 *     testnets it is CHAIN_ALLOWED_CONTRACTS when set (membership only).
 *  3. The signer refuses any write whose target is not in the configured set
 *     (assertWriteAllowed), whatever the payload says.
 */

export const CONTRACT_ENV = {
  artworkRegistry: "ARTWORK_REGISTRY_ADDRESS",
  revenueDistributor: "REVENUE_DISTRIBUTOR_ADDRESS",
  wallRegistry: "WALL_REGISTRY_ADDRESS",
  exhibitionManager: "EXHIBITION_MANAGER_ADDRESS",
  merkleVerifier: "MERKLE_VERIFIER_ADDRESS",
} as const;

export type ContractName = keyof typeof CONTRACT_ENV;
export type Env = Readonly<Record<string, string | undefined>>;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = `0x${"0".repeat(40)}`;
export const BASE_MAINNET = 8453;

/** Which deployment entry each address variable must equal on mainnet. */
const DEPLOYED_NAME: Record<ContractName, DeployedName> = {
  artworkRegistry: "ArtworkRegistry",
  revenueDistributor: "RevenueDistributor",
  wallRegistry: "WallRegistry",
  exhibitionManager: "ExhibitionManager",
  merkleVerifier: "MerkleVerifier",
};

export type AllowlistVerdict =
  | { ok: true; addresses: Partial<Record<ContractName, Address>>; allowed: ReadonlySet<string> }
  | { ok: false; errors: string[] };

/** Parse CHAIN_ALLOWED_CONTRACTS ("0xabc..,0xdef.."); null when unset. Malformed entries are errors. */
export function parsePinnedList(raw: string | undefined): { list: Set<string> | null; errors: string[] } {
  if (raw === undefined || raw.trim() === "") return { list: null, errors: [] };
  const errors: string[] = [];
  const list = new Set<string>();
  for (const part of raw.split(",").map((p) => p.trim()).filter(Boolean)) {
    if (!ADDRESS.test(part)) errors.push(`CHAIN_ALLOWED_CONTRACTS has a malformed entry: ${part.slice(0, 12)}…`);
    else list.add(part.toLowerCase());
  }
  return { list, errors };
}

export function checkAllowlist(
  env: Env,
  chainId: number,
  committed: Readonly<Record<number, Deployment>> = COMMITTED_DEPLOYMENTS,
): AllowlistVerdict {
  const errors: string[] = [];
  const addresses: Partial<Record<ContractName, Address>> = {};
  const seen = new Map<string, ContractName>();

  for (const [name, key] of Object.entries(CONTRACT_ENV) as [ContractName, string][]) {
    const value = env[key]?.trim();
    if (!value) continue;
    if (!ADDRESS.test(value)) {
      errors.push(`${key} is not a 20-byte hex address`);
      continue;
    }
    const lower = value.toLowerCase();
    if (lower === ZERO) {
      errors.push(`${key} is the zero address`);
      continue;
    }
    const other = seen.get(lower);
    if (other) {
      errors.push(`${key} is the same address as ${CONTRACT_ENV[other]}`);
      continue;
    }
    seen.set(lower, name);
    addresses[name] = value as Address;
  }

  if (chainId === BASE_MAINNET) {
    // Mainnet: the committed deployment, contract by contract. The env list is not consulted.
    const deployment = committed[BASE_MAINNET] ?? {};
    for (const [lower, name] of seen) {
      const expected = deployment[DEPLOYED_NAME[name]];
      if (!expected) errors.push(`${CONTRACT_ENV[name]} is set but no ${DEPLOYED_NAME[name]} is committed for Base mainnet (config/deployments/8453.json)`);
      else if (expected.toLowerCase() !== lower) errors.push(`${CONTRACT_ENV[name]} is not the committed ${DEPLOYED_NAME[name]} for Base mainnet`);
    }
  } else {
    const pinned = parsePinnedList(env.CHAIN_ALLOWED_CONTRACTS);
    errors.push(...pinned.errors);
    if (pinned.list) {
      for (const [lower, name] of seen) {
        if (!pinned.list.has(lower)) errors.push(`${CONTRACT_ENV[name]} is not in CHAIN_ALLOWED_CONTRACTS`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, addresses, allowed: new Set(seen.keys()) };
}

export class ContractNotAllowedError extends Error {
  constructor(target: string) {
    super(`refusing to write to ${target}: not an allowlisted ArtWall contract`);
    this.name = "ContractNotAllowedError";
  }
}

/** The last check before signing: the target must be one of the configured, allowlisted contracts. */
export function assertWriteAllowed(target: string, allowed: ReadonlySet<string>): void {
  if (!ADDRESS.test(target) || !allowed.has(target.toLowerCase())) throw new ContractNotAllowedError(target);
}
