import base8453 from "@/config/deployments/8453.json";

/**
 * Committed contract addresses per chain, as DeployAll writes them to
 * contracts/deployments/<chainId>.json. On Base mainnet these, not an
 * environment variable, are the §118 allowlist (contract-allowlist.ts): a
 * changed setting cannot point the operator key at another contract without
 * a reviewed commit.
 *
 * After the mainnet deploy, copy contracts/deployments/8453.json here in the
 * same pull request. config/__tests__/chain-deployments.test.ts fails while
 * the two differ.
 */
export type DeployedName = "ArtworkRegistry" | "WallRegistry" | "MerkleVerifier" | "RevenueDistributor" | "ExhibitionManager" | "ArtwallCOA";
export type Deployment = Partial<Record<DeployedName, string>>;

export const COMMITTED_DEPLOYMENTS: Readonly<Record<number, Deployment>> = {
  8453: base8453 as Deployment,
};
