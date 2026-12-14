/**
 * Decisions for anchoring lazy-mint roots on MerkleVerifier (Bible §14). Pure:
 * no env, no DB, no RPC, so every branch is unit tested
 * (__tests__/anchor-plan.test.ts). The DB side is merkle-commit.ts and the
 * transaction side is features/blockchain/gateway.ts.
 *
 * MerkleVerifier rules this mirrors (contracts/src/MerkleVerifier.sol):
 *   - one root per UTC day index (dayIndex = block.timestamp / 1 day);
 *   - no root for a day that has not started yet;
 *   - a root, once posted, is permanent and can be posted only once.
 */

export const DAY_MS = 86_400_000;

/** The contract's day index for a moment: floor(unix seconds / 86400). */
export function utcDayIndex(now: Date): number {
  return Math.floor(now.getTime() / DAY_MS);
}

export type AnchorTarget = "verifier" | "coa";

/**
 * Where new roots go. MerkleVerifier when its address is configured (the §14
 * lazy-mint path, whose proofs ArtworkRegistry.registerWithProof checks);
 * otherwise the legacy ArtwallCOA.commitRoot anchor, which keeps a timestamp
 * on chain but cannot back an on-chain registration.
 */
export function anchorTargetFor(env: Readonly<Record<string, string | undefined>>): AnchorTarget {
  return env.MERKLE_VERIFIER_ADDRESS && /^0x[0-9a-fA-F]{40}$/.test(env.MERKLE_VERIFIER_ADDRESS) ? "verifier" : "coa";
}

/** Commitment leaf versions a batch for this target may contain. */
export function leafVersionsFor(target: AnchorTarget): number[] {
  // A verifier root must hold only v2 leaves: a v1 leaf can never satisfy
  // registerWithProof, so mixing it in would waste the day's single root.
  return target === "verifier" ? [2] : [1, 2];
}

/**
 * May a new verifier root be batched for `dayIndex`? Not if one already holds
 * that day: an existing root that is live, or failed but still owning its
 * commitments (it will be retried for the same day).
 */
export function canBatchVerifierDay(existingForDay: { status: string; commitmentCount: number }[]): boolean {
  return !existingForDay.some((r) => r.status !== "failed" || r.commitmentCount > 0);
}

export type PostRootOutcome =
  /** Our root is already on chain (an earlier submission landed): treat as anchored. */
  | "already_anchored"
  /** Another root holds this day: detach the commitments so tomorrow's batch takes them, and alert. */
  | "rebatch"
  /** Anything else (RPC down, clock ahead of the chain, signer problem): mark failed, retry later. */
  | "failed";

const norm = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : v);

/**
 * Classify a reverted postRoot from the contract's custom error.
 * `args` are the decoded error arguments (viem's `data.args`).
 */
export function classifyPostRootRevert(
  errorName: string | null,
  args: readonly unknown[] | undefined,
  ourRoot: string,
): PostRootOutcome {
  const root = ourRoot.toLowerCase();
  if (errorName === "RootAlreadyPosted") {
    return norm(args?.[0]) === root ? "already_anchored" : "failed";
  }
  if (errorName === "DayAlreadyAnchored") {
    return norm(args?.[1]) === root ? "already_anchored" : "rebatch";
  }
  return "failed";
}
