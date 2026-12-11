import "server-only";

import { getSql } from "@/lib/db";
import { anchorTargetFor } from "@/features/coa/anchor-plan";
import { computeLazyMintLeaf, ZERO_BYTES32 } from "@/features/coa/hash";
import { verifyMerkleProof } from "@/features/coa/merkle";
import { NotReadyError } from "@/features/blockchain/outbox-core";
import { artworkRegisterPayload, artworkRegisterProofPayload, artworkRegisterProofRef } from "@/features/blockchain/outbox-calls";
import { artworkRegisterKey, type OutboxWrite } from "@/features/blockchain/sale-chain";
import type { z } from "zod";

/**
 * §14 lazy mint: an artwork the artist committed to (a v2 mint commitment) is
 * registered with exactly the committed values (their wallet, the
 * certificate's metadata hash, the mint royalty), never the pseudonym
 * defaults a sale or bind would otherwise use. Under the same
 * `artwork:<tokenId>` key, so whichever trigger comes first registers it and
 * every write that waits on that key keeps working.
 *
 *  - MerkleVerifier configured: `artwork_register_proof`, registerWithProof
 *    from the commitment's day root and proof. Queued with a reference only;
 *    the proof is read when it is sent, and until the root is anchored the
 *    write waits (NotReadyError, no attempt spent).
 *  - No MerkleVerifier (legacy anchoring on the COA): plain registerArtwork,
 *    but with the committed values.
 *  - No commitment: null; the caller queues its usual registration.
 */

type Query = (text: string, params: unknown[]) => Promise<unknown[]>;

interface CommitmentRow {
  id: string;
  token_id: string | null;
  wallet_address: string | null;
  royalty_receiver: string | null;
  metadata_hash: string | null;
  erc2981_royalty_bps: number;
}

export async function committedRegisterWrite(
  query: Query,
  artworkId: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<OutboxWrite | null> {
  const rows = (await query(
    `select id, token_id, wallet_address, coalesce(royalty_receiver, wallet_address) as royalty_receiver, metadata_hash, erc2981_royalty_bps
       from mint_commitments
      where artwork_id = $1 and leaf_version = 2
      order by created_at limit 1`,
    [artworkId],
  )) as CommitmentRow[];
  const c = rows[0];
  if (!c || !c.token_id || !c.wallet_address || !c.metadata_hash) return null;
  const key = artworkRegisterKey(artworkId);

  if (anchorTargetFor(env) === "verifier") {
    const payload = { artworkId, tokenId: c.token_id, commitmentId: c.id };
    artworkRegisterProofRef.parse(payload);
    return { idempotencyKey: key, kind: "artwork_register_proof", payload };
  }
  const payload = {
    artworkId,
    tokenId: c.token_id,
    owner: c.wallet_address,
    metadataHash: c.metadata_hash,
    nfcTagUidHash: ZERO_BYTES32,
    royaltyReceiver: c.royalty_receiver ?? c.wallet_address,
    royaltyBps: Number(c.erc2981_royalty_bps),
  };
  artworkRegisterPayload.parse(payload);
  return { idempotencyKey: key, kind: "artwork_register", payload };
}

/**
 * Turn a queued `artwork_register_proof` reference into the call's arguments.
 * Throws NotReadyError while the commitment's root is not anchored on
 * MerkleVerifier, and a plain Error (the write dead-letters) if the stored
 * leaf or proof does not check out, which would mean corrupted data.
 */
export async function resolveRegisterProof(ref: unknown): Promise<z.infer<typeof artworkRegisterProofPayload>> {
  const { commitmentId } = artworkRegisterProofRef.parse(ref);
  const sql = getSql();
  const rows = (await sql.query(
    `select c.token_id, c.wallet_address, coalesce(c.royalty_receiver, c.wallet_address) as royalty_receiver, c.metadata_hash, c.erc2981_royalty_bps, c.leaf_hash, c.merkle_proof,
            r.status as root_status, r.anchor_target, r.day_index, r.root_hash
       from mint_commitments c left join merkle_roots r on r.id = c.merkle_root_id
      where c.id = $1`,
    [commitmentId],
  )) as {
    token_id: string; wallet_address: string; royalty_receiver: string; metadata_hash: string; erc2981_royalty_bps: number; leaf_hash: string;
    merkle_proof: string[] | null; root_status: string | null; anchor_target: string | null; day_index: string | null; root_hash: string | null;
  }[];
  const c = rows[0];
  if (!c) throw new Error(`mint commitment ${commitmentId} not found`);
  if (c.root_status !== "confirmed" || c.anchor_target !== "verifier" || c.day_index === null || !c.merkle_proof || !c.root_hash) {
    throw new NotReadyError(`waiting for mint commitment ${commitmentId}'s day root to be anchored on MerkleVerifier`);
  }

  const payload = artworkRegisterProofPayload.parse({
    tokenId: c.token_id,
    owner: c.wallet_address,
    metadataHash: c.metadata_hash,
    nfcTagUidHash: ZERO_BYTES32,
    royaltyReceiver: c.royalty_receiver,
    royaltyBps: Number(c.erc2981_royalty_bps),
    dayIndex: String(c.day_index),
    proof: c.merkle_proof,
  });
  // The contract rebuilds this leaf; check it here so a mismatch dead-letters with a clear reason.
  const leaf = computeLazyMintLeaf({
    tokenId: c.token_id,
    owner: c.wallet_address,
    metadataHash: c.metadata_hash,
    nfcTagUidHash: ZERO_BYTES32,
    royaltyReceiver: c.royalty_receiver,
    royaltyBps: Number(c.erc2981_royalty_bps),
  });
  if (leaf.toLowerCase() !== c.leaf_hash.toLowerCase()) throw new Error(`commitment ${commitmentId}: stored leaf does not match its fields`);
  if (!verifyMerkleProof(leaf, c.merkle_proof, c.root_hash)) throw new Error(`commitment ${commitmentId}: proof does not reach its root`);
  return payload;
}

export interface RegisteredRecord {
  /** The first owner in ownershipHistory: who registered it, before any transfer. */
  firstOwner: string;
  /** metadataHistory[0]: the hash it was registered with. */
  firstMetadataHash: string;
  royaltyReceiver: string;
  royaltyBps: number;
}

/**
 * A proof registration found the token already registered (sold or NFC-bound
 * the plain way before the commitment existed). The id is taken either way;
 * this says, in plain words, how the record on chain differs from the
 * commitment, or returns null when it matches. Royalty can differ legitimately
 * after an admin setRoyalty, so a person reads the message before acting.
 */
export function registeredMismatch(
  commitmentId: string,
  expected: { owner: string; metadataHash: string; royaltyReceiver: string; royaltyBps: number },
  onChain: RegisteredRecord,
): string | null {
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const diffs: string[] = [];
  if (!same(expected.owner, onChain.firstOwner)) diffs.push(`registered to ${onChain.firstOwner}, commitment says ${expected.owner}`);
  if (!same(expected.metadataHash, onChain.firstMetadataHash)) diffs.push(`metadata ${onChain.firstMetadataHash}, commitment says ${expected.metadataHash}`);
  if (!same(expected.royaltyReceiver, onChain.royaltyReceiver) || expected.royaltyBps !== onChain.royaltyBps) {
    diffs.push(`royalty ${onChain.royaltyBps} bps to ${onChain.royaltyReceiver}, commitment says ${expected.royaltyBps} bps to ${expected.royaltyReceiver}`);
  }
  return diffs.length ? `mint commitment ${commitmentId}: the token was already registered differently: ${diffs.join("; ")}` : null;
}
