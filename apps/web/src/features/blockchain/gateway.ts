import "server-only";

import { createWalletClient, parseAbi, type Address, type Hex, type LocalAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { and, eq, sql } from "drizzle-orm";

import { newId } from "@/features/physical-wall/actions/shared";
import { db } from "@/lib/db/index";
import { merkleRoots, mintCommitments, provenanceEvents } from "@/lib/db/schema";
import { chainFor, publicClientFor, resilientTransport, NFT_CONTRACT_ADDRESS, DEFAULT_CHAIN_ID } from "@/lib/blockchain/chain";
import { artwallCoaAbi } from "@/lib/blockchain/abi";
import { expireCatalog } from "@/lib/catalog-cache";
import { classifyPostRootRevert } from "@/features/coa/anchor-plan";
import { revertArgs, revertName } from "@/features/blockchain/outbox-calls";
import { checkAllowlist } from "@/features/blockchain/contract-allowlist";
import { kmsAccount } from "@/features/blockchain/kms-signer";
import { awsKmsSigner } from "@/features/blockchain/kms-signer-aws";
import { alertAdmins } from "@/features/physical-wall/notifications";

/** MerkleVerifier surface the anchoring cron uses (contracts/src/MerkleVerifier.sol). */
export const merkleVerifierAbi = parseAbi([
  "function postRoot(bytes32 root, uint64 dayIndex, uint32 leafCount)",
  "error RootAlreadyPosted(bytes32 root)",
  "error DayAlreadyAnchored(uint64 dayIndex, bytes32 existingRoot)",
  "error FutureDay(uint64 dayIndex, uint64 currentDayIndex)",
  "error NotAnchor()",
  "error ZeroRoot()",
]);

/** Stored root hashes are 0x-prefixed (buildMerkleTree); tolerate a bare one from older rows. */
function asHex32(v: string): Hex {
  return (v.startsWith("0x") ? v : `0x${v}`) as Hex;
}

/**
 * The anchoring key (ANCHOR_ROLE on MerkleVerifier), deliberately not the
 * operator or the mint signer:
 *   CHAIN_ANCHOR_KMS_KEY_ID   AWS KMS key (ECC_SECG_P256K1); preferred, required on Base mainnet.
 *   CHAIN_ANCHOR_PRIVATE_KEY  raw key, testnet only.
 */
export async function anchorAccount(chainId: number = DEFAULT_CHAIN_ID): Promise<LocalAccount | null> {
  const keyId = process.env.CHAIN_ANCHOR_KMS_KEY_ID;
  if (keyId) return kmsAccount(awsKmsSigner(keyId));
  const raw = process.env.CHAIN_ANCHOR_PRIVATE_KEY as Hex | undefined;
  if (!raw) return null;
  if (chainId === 8453) throw new Error("Base mainnet requires CHAIN_ANCHOR_KMS_KEY_ID; a raw anchor key is not allowed there");
  return privateKeyToAccount(raw);
}

/**
 * Anchors a batched Merkle root on-chain via ArtwallCOA.commitRoot
 * (BC-1.11/1.12). Signs with the same platform signer key the mint-voucher
 * route uses — it holds SIGNER_ROLE on the deployed contract, which is what
 * commitRoot requires.
 *
 * BC-2.06: on any failure to submit (missing config, every RPC endpoint
 * down, a reverted/rejected tx), the root is marked 'failed' instead
 * of being left at 'pending' forever — commitPendingMerkleRoot() never
 * re-batches it (its leaves are already 'committed', not 'pending'), so a
 * silently-stuck 'pending' row would otherwise never be retried or even be
 * visible as broken. 'failed' is picked back up by retryFailedRoots().
 */
export async function submitRootOnChain(rootId: string): Promise<{
  submitted: boolean;
  txHash?: string;
  error?: string;
  alreadyAnchored?: boolean;
}> {
  const [target] = await db
    .select({ anchorTarget: merkleRoots.anchorTarget })
    .from(merkleRoots)
    .where(eq(merkleRoots.id, rootId));
  if (target?.anchorTarget === "verifier") return submitVerifierRoot(rootId);

  const privateKey = process.env.MINT_SIGNER_PRIVATE_KEY;

  if (!privateKey || !NFT_CONTRACT_ADDRESS) {
    const error = "Missing MINT_SIGNER_PRIVATE_KEY or NEXT_PUBLIC_NFT_CONTRACT_ADDRESS";
    await markAnchorFailed(rootId, error);
    return { submitted: false, error };
  }

  const [root] = await db
    .select()
    .from(merkleRoots)
    .where(eq(merkleRoots.id, rootId));

  if (!root) return { submitted: false, error: "Root not found" };
  if (root.status === "confirmed") return { submitted: false, error: "Already confirmed" };

  try {
    const account = privateKeyToAccount(privateKey as Hex);
    // Reuses chain.ts's retry+fallback transport (BC-2.06) rather than a
    // single bare RPC URL, so root anchoring gets the same RPC resilience
    // as mint verification.
    const client = createWalletClient({
      account,
      chain: chainFor(DEFAULT_CHAIN_ID),
      transport: resilientTransport(DEFAULT_CHAIN_ID),
    });

    const txHash = await client.writeContract({
      address: NFT_CONTRACT_ADDRESS,
      abi: artwallCoaAbi,
      functionName: "commitRoot",
      args: [asHex32(root.rootHash)],
    });

    await db
      .update(merkleRoots)
      .set({ status: "submitted", chainId: DEFAULT_CHAIN_ID, txHash })
      .where(eq(merkleRoots.id, rootId));

    return { submitted: true, txHash };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await markAnchorFailed(rootId, error);
    return { submitted: false, error };
  }
}

/**
 * Bible §14: anchor a lazy-mint root on MerkleVerifier for the UTC day it was
 * batched for. Simulates first, so the contract's own custom errors classify
 * a re-submission (already anchored) or a day taken by another root (rebatch).
 */
async function submitVerifierRoot(rootId: string): Promise<{
  submitted: boolean;
  txHash?: string;
  error?: string;
  alreadyAnchored?: boolean;
}> {
  const [root] = await db.select().from(merkleRoots).where(eq(merkleRoots.id, rootId));
  if (!root) return { submitted: false, error: "Root not found" };
  if (root.status === "confirmed") return { submitted: false, error: "Already confirmed" };
  if (root.dayIndex === null) {
    await markAnchorFailed(rootId, "verifier root without a day index");
    return { submitted: false, error: "verifier root without a day index" };
  }

  // §118 allowlist: the same checks the outbox applies (well-formed, distinct
  // from the other contracts, pinned in CHAIN_ALLOWED_CONTRACTS where set).
  const allow = checkAllowlist(process.env, DEFAULT_CHAIN_ID);
  if (!allow.ok) {
    const error = `contract allowlist: ${allow.errors.join("; ")}`;
    await markAnchorFailed(rootId, error);
    return { submitted: false, error };
  }
  const address: Address | undefined = allow.addresses.merkleVerifier;
  let account: LocalAccount | null = null;
  try {
    account = await anchorAccount(DEFAULT_CHAIN_ID);
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await markAnchorFailed(rootId, error);
    return { submitted: false, error };
  }
  if (!address || !account) {
    const error = "Missing MERKLE_VERIFIER_ADDRESS or the anchor key (CHAIN_ANCHOR_KMS_KEY_ID / CHAIN_ANCHOR_PRIVATE_KEY)";
    await markAnchorFailed(rootId, error);
    return { submitted: false, error };
  }

  const rootHex = asHex32(root.rootHash);
  try {
    const publicClient = publicClientFor(DEFAULT_CHAIN_ID);
    const { request } = await publicClient.simulateContract({
      account,
      address,
      abi: merkleVerifierAbi,
      functionName: "postRoot",
      args: [rootHex, BigInt(root.dayIndex), root.leafCount],
    });
    const wallet = createWalletClient({ account, chain: chainFor(DEFAULT_CHAIN_ID), transport: resilientTransport(DEFAULT_CHAIN_ID) });
    const txHash = await wallet.writeContract(request);
    await db
      .update(merkleRoots)
      .set({ status: "submitted", chainId: DEFAULT_CHAIN_ID, txHash })
      .where(eq(merkleRoots.id, rootId));
    return { submitted: true, txHash };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const outcome = classifyPostRootRevert(revertName(err), revertArgs(err), rootHex);
    if (outcome === "already_anchored") {
      // An earlier submission landed: the root is on chain, only the tx hash is unknown here.
      await db.update(merkleRoots).set({ chainId: DEFAULT_CHAIN_ID }).where(eq(merkleRoots.id, rootId));
      await recordOnChainProvenance(rootId, root.txHash ?? null, root.blockNumber ?? null);
      return { submitted: true, alreadyAnchored: true };
    }
    if (outcome === "rebatch") {
      // Another root holds this day, so this batch can never be anchored for it.
      // Release the commitments for tomorrow's batch and tell the admins: an
      // unexpected root on our day can mean the anchor key is in other hands.
      await db
        .update(mintCommitments)
        .set({ status: "pending", merkleRootId: null, merkleProof: null })
        .where(eq(mintCommitments.merkleRootId, rootId));
      await markAnchorFailed(rootId, `day ${root.dayIndex} already holds another root; commitments released`);
      await alertAdmins(
        `merkle-root.day-taken:${rootId}`,
        "Lazy-mint root could not be anchored: its day holds another root",
        `MerkleVerifier already has a different root for day ${root.dayIndex}. This app posts one root per day, so check who posted it (the anchor key may be compromised). The ${root.leafCount} commitment(s) were released and go into the next day's batch.`,
      );
      return { submitted: false, error };
    }
    await markAnchorFailed(rootId, error);
    return { submitted: false, error };
  }
}

async function markAnchorFailed(rootId: string, reason: string) {
  await db
    .update(merkleRoots)
    .set({ status: "failed" })
    .where(eq(merkleRoots.id, rootId));
  console.error("[gateway] submitRootOnChain failed, root marked 'failed' for retry", rootId, reason);
}

/** BC-2.06: roots stuck at 'failed' get one more submit attempt per
 *  cron run (bounded, so a persistently broken signer/RPC doesn't retry
 *  unboundedly fast) — a fresh RPC outage or a transient nonce/gas issue
 *  resolves on its own without the batch's leaves staying unanchored. */
export async function retryFailedRoots(limit = 5): Promise<number> {
  // Only roots that still own commitments: a verifier root whose day was taken
  // released its commitments and must not be posted again.
  const failed = await db
    .select({ id: merkleRoots.id })
    .from(merkleRoots)
    .where(
      and(
        eq(merkleRoots.status, "failed"),
        sql`exists (select 1 from mint_commitments c where c.merkle_root_id = ${merkleRoots.id})`,
      ),
    )
    .limit(limit);

  let retried = 0;
  for (const row of failed) {
    const result = await submitRootOnChain(row.id);
    if (result.submitted) retried++;
  }
  return retried;
}

export async function recordOnChainProvenance(rootId: string, txHash: string | null, blockNumber: number | null) {
  await db
    .update(merkleRoots)
    .set({ status: "confirmed", txHash, blockNumber })
    .where(eq(merkleRoots.id, rootId));

  const commitments = await db
    .select({ id: mintCommitments.id, artworkId: mintCommitments.artworkId, userId: mintCommitments.userId })
    .from(mintCommitments)
    .where(eq(mintCommitments.merkleRootId, rootId));

  for (const c of commitments) {
    const provId = newId("prov");
    await db.insert(provenanceEvents).values({
      id: provId,
      artworkId: c.artworkId,
      eventType: "minted",
      actorId: c.userId,
      label: "On-chain root confirmed",
      metadata: { txHash, blockNumber, merkleRootId: rootId },
      txHash,
    });
  }
  expireCatalog(); // provenance timelines on /artwork and /verify
}
