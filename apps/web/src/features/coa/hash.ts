import { createHash } from "node:crypto";

import { keccak256, toBytes32, type Hex } from "@/features/coa/merkle";

/**
 * Deterministic metadata hash for COA.
 * Canonical: sort keys, stringify, SHA-256. This is the public /verify/<hash>
 * value, so it must never change for an existing certificate.
 */
export function computeMetadataHash(fields: {
  title: string;
  artist: string;
  medium?: string | null;
  dimensions?: string | null;
  year?: number | null;
  imagePublicId?: string | null;
}): string {
  const canonical = JSON.stringify(fields, Object.keys(fields).sort());
  return createHash("sha256").update(canonical).digest("hex");
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** One ABI word (32 bytes) as hex without 0x. */
function word(hexNo0x: string): string {
  return hexNo0x.toLowerCase().padStart(64, "0");
}

/**
 * LEGACY (leaf_version 1). Kept so commitments created before migration 0099
 * still verify off-chain on /verify; it is NOT the format the contract checks,
 * so a v1 commitment can never be registered with registerWithProof. New
 * commitments use computeLazyMintLeaf.
 *
 * Merkle leaf for a mint commitment, in OpenZeppelin StandardMerkleTree form:
 *
 *   keccak256(bytes.concat(keccak256(abi.encode(
 *     bytes32 keccak256(bytes(artworkId)), bytes32 metadataHash,
 *     address walletAddress, uint256 royaltyBps))))
 *
 * All four are static ABI types, so abi.encode is four 32-byte words. The
 * double hash stops a 64-byte leaf preimage being passed off as an inner node.
 */
export function computeLeafHash(fields: {
  artworkId: string;
  metadataHash: string;
  walletAddress: string;
  royaltyBps: number;
}): Hex {
  if (!ADDRESS.test(fields.walletAddress)) {
    throw new Error(`Invalid wallet address: ${fields.walletAddress}`);
  }
  if (!Number.isInteger(fields.royaltyBps) || fields.royaltyBps < 0 || fields.royaltyBps > 10_000) {
    throw new Error(`Invalid royalty bps: ${fields.royaltyBps}`);
  }

  const artworkIdHash = keccak256(new TextEncoder().encode(fields.artworkId));
  const encoded =
    word(artworkIdHash.slice(2)) +
    word(toBytes32(fields.metadataHash).slice(2)) +
    word(fields.walletAddress.slice(2)) +
    word(fields.royaltyBps.toString(16));

  const inner = keccak256(Buffer.from(encoded, "hex"));
  return keccak256(Buffer.from(inner.slice(2), "hex"));
}

const BYTES32_HEX = /^0x[0-9a-fA-F]{64}$/;
const UINT96_MAX = (1n << 96n) - 1n;

/**
 * Bible §14 lazy-mint leaf (leaf_version 2), identical to the contract's
 * ArtworkRegistry.lazyMintLeaf:
 *
 *   keccak256(bytes.concat(keccak256(abi.encode(
 *     uint256 tokenId, address owner, bytes32 metadataHash,
 *     bytes32 nfcTagUidHash, address royaltyReceiver, uint96 royaltyBps))))
 *
 * Six static ABI words. Committing the royalty receiver and rate means a proof
 * cannot be replayed on chain with different royalty terms. A shared test
 * vector (contracts/test/LazyMint.t.sol and __tests__/lazy-mint-leaf.test.ts)
 * pins the two implementations together.
 */
export function computeLazyMintLeaf(fields: {
  tokenId: string | bigint;
  owner: string;
  metadataHash: string;
  nfcTagUidHash: string;
  royaltyReceiver: string;
  royaltyBps: number;
}): Hex {
  const tokenId = BigInt(fields.tokenId);
  if (tokenId <= 0n || tokenId >= 1n << 256n) throw new Error(`Invalid token id: ${fields.tokenId}`);
  for (const [k, v] of [["owner", fields.owner], ["royaltyReceiver", fields.royaltyReceiver]] as const) {
    if (!ADDRESS.test(v)) throw new Error(`Invalid ${k}: ${v}`);
  }
  for (const [k, v] of [["metadataHash", fields.metadataHash], ["nfcTagUidHash", fields.nfcTagUidHash]] as const) {
    if (!BYTES32_HEX.test(v)) throw new Error(`Invalid ${k}: ${v}`);
  }
  if (!Number.isInteger(fields.royaltyBps) || fields.royaltyBps < 0 || BigInt(fields.royaltyBps) > UINT96_MAX) {
    throw new Error(`Invalid royalty bps: ${fields.royaltyBps}`);
  }

  const encoded =
    word(tokenId.toString(16)) +
    word(fields.owner.slice(2)) +
    word(fields.metadataHash.slice(2)) +
    word(fields.nfcTagUidHash.slice(2)) +
    word(fields.royaltyReceiver.slice(2)) +
    word(fields.royaltyBps.toString(16));

  const inner = keccak256(Buffer.from(encoded, "hex"));
  return keccak256(Buffer.from(inner.slice(2), "hex"));
}

/** bytes32 zero: a lazy-mint commitment made before any NFC tag is bound. */
export const ZERO_BYTES32 = `0x${"0".repeat(64)}` as Hex;

