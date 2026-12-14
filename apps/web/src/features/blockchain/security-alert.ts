import { keccak256, toBytes } from "viem";

import type { SecurityEvent } from "@/features/blockchain/indexer-core";

const ROLE_NAMES = ["OPERATOR_ROLE", "ATTESTOR_ROLE", "ANCHOR_ROLE", "PAUSER_ROLE", "SIGNER_ROLE", "RECORDER_ROLE"];
const ROLES = new Map<string, string>([
  [`0x${"0".repeat(64)}`, "DEFAULT_ADMIN_ROLE"],
  ...ROLE_NAMES.map((n) => [keccak256(toBytes(n)), n] as [string, string]),
]);

/** A role hash as its name, when it is one of ours. */
export const roleName = (hash: string | undefined) => (hash && ROLES.get(hash.toLowerCase())) ?? hash ?? "unknown role";

/** One plain line per event, for the admin alert. */
export function describeSecurityEvent(e: SecurityEvent): string {
  const a = e.args;
  const where = `${e.contract} (block ${e.blockNumber}, tx ${e.txHash})`;
  switch (e.name) {
    case "RoleGranted":
      return `${roleName(a.role)} granted to ${a.account} by ${a.sender} on ${where}`;
    case "RoleRevoked":
      return `${roleName(a.role)} revoked from ${a.account} by ${a.sender} on ${where}`;
    case "RoleAdminChanged":
      return `Admin of ${roleName(a.role)} changed from ${roleName(a.previousAdminRole)} to ${roleName(a.newAdminRole)} on ${where}`;
    case "Paused":
      return `Paused by ${a.account}: ${where}`;
    case "Unpaused":
      return `Unpaused by ${a.account}: ${where}`;
    case "UpgradeScheduled":
      return `Upgrade to ${a.implementation} scheduled, ready at ${new Date(Number(a.readyAt) * 1000).toISOString()}: ${where}`;
    case "UpgradeCancelled":
      return `Upgrade to ${a.implementation} cancelled: ${where}`;
    case "Upgraded":
      return `Upgraded to ${a.implementation}: ${where}`;
    case "DailyWriteCapUpdated":
      return `Daily write cap set to ${a.cap}: ${where}`;
    case "RegistriesUpdated":
      return `Registries set to ArtworkRegistry ${a.artworkRegistry}, WallRegistry ${a.wallRegistry}: ${where}`;
    case "MerkleVerifierUpdated":
      return `Merkle verifier set to ${a.merkleVerifier}: ${where}`;
    case "AllowedCoaUpdated":
      return `Allowed COA set to ${a.coa}: ${where}`;
    case "MaxSaleValueUpdated":
      return `Max sale value set to ${a.maxSaleValue}: ${where}`;
    case "MintCapUpdated":
      return `COA mint cap set to ${a.capPerPeriod} per ${a.period}s: ${where}`;
    case "SlotOwnerUpdated":
      return `Wall slot ${a.slotId} owner changed from ${a.from} to ${a.to}: ${where}`;
    case "SlotRevenueShareUpdated":
      return `Wall slot ${a.slotId} revenue share set to ${a.revenueShareBps} bps: ${where}`;
    case "RootPosted":
      return `Merkle root ${a.root} for day ${a.dayIndex} (${a.leafCount} leaves) posted, and the app has no such root: ${where}`;
    case "RootCommitted":
      return `Merkle root ${a.root} committed on the COA, and the app has no such root: ${where}`;
  }
}

/**
 * Which security events need a person. Everything does, except a RootPosted
 * the app itself posted (its daily lazy-mint root, in merkle_roots): a root the
 * app does not know means someone else holds the anchor key.
 */
export function alertableSecurityEvents(events: SecurityEvent[], knownRoots: ReadonlySet<string>): SecurityEvent[] {
  const isRoot = (e: SecurityEvent) => e.name === "RootPosted" || e.name === "RootCommitted";
  return events.filter((e) => !isRoot(e) || !knownRoots.has((e.args.root ?? "").toLowerCase()));
}

/**
 * One admin alert for every security event a run read, or null when there were none.
 * The key comes from the first event, so a range re-read after a crash raises nothing new.
 */
export function securityAlert(events: SecurityEvent[]): { key: string; subject: string; body: string } | null {
  if (events.length === 0) return null;
  const first = events[0];
  const shown = events.slice(0, 20).map((e) => `- ${describeSecurityEvent(e)}`);
  const more = events.length > shown.length ? [`- and ${events.length - shown.length} more in chain_security_events`] : [];
  return {
    key: `chain-indexer.security:${first.txHash}:${first.logIndex}`,
    subject: `Contract control changed on chain (${events.length})`,
    body: [
      "The indexer read these changes to who controls the contracts or how they behave.",
      "If the team did not make one of them, follow \"Contract control changed\" in docs/runbooks/chain-testnet-deploy.md.",
      "",
      ...shown,
      ...more,
    ].join("\n"),
  };
}
