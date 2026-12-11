import { describe, expect, it } from "vitest";
import { encodeAbiParameters, keccak256 } from "viem";

import { computeLazyMintLeaf, ZERO_BYTES32 } from "@/features/coa/hash";
import { buildMerkleTree, verifyMerkleProof } from "@/features/coa/merkle";

/**
 * Shared vector with contracts/test/LazyMint.t.sol (V_* constants there): the
 * leaf the app builds must be byte-for-byte the leaf ArtworkRegistry rebuilds
 * in registerWithProof, or no lazy-minted artwork can ever be registered.
 */
const vector = {
  tokenId: 42n,
  owner: "0x00000000000000000000000000000000000000Aa",
  metadataHash: `0x${"ab".repeat(32)}`,
  nfcTagUidHash: ZERO_BYTES32,
  royaltyReceiver: "0x00000000000000000000000000000000000000Aa",
  royaltyBps: 400,
};

/** Independent reference: viem's ABI encoder + keccak, the double hash done by hand. */
function reference(v: typeof vector): string {
  const inner = keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "address" },
        { type: "uint96" },
      ],
      [v.tokenId, v.owner as `0x${string}`, v.metadataHash as `0x${string}`, v.nfcTagUidHash, v.royaltyReceiver as `0x${string}`, BigInt(v.royaltyBps)],
    ),
  );
  return keccak256(inner);
}

describe("computeLazyMintLeaf (ArtworkRegistry.lazyMintLeaf)", () => {
  it("matches an independent ABI-encoding reference", () => {
    expect(computeLazyMintLeaf(vector)).toBe(reference(vector));
  });

  it("matches the value the Solidity test pins (shared vector)", () => {
    expect(computeLazyMintLeaf(vector)).toBe(SHARED_VECTOR_LEAF);
  });

  it("commits to the royalty terms: a changed rate or receiver gives a different leaf", () => {
    const base = computeLazyMintLeaf(vector);
    expect(computeLazyMintLeaf({ ...vector, royaltyBps: 401 })).not.toBe(base);
    expect(computeLazyMintLeaf({ ...vector, royaltyReceiver: "0x0000000000000000000000000000000000000bad" })).not.toBe(base);
    expect(computeLazyMintLeaf({ ...vector, tokenId: 43n })).not.toBe(base);
  });

  it("an app-built proof for the leaf verifies against the app-built root, and a changed royalty does not", () => {
    const leaves = [computeLazyMintLeaf(vector), computeLazyMintLeaf({ ...vector, tokenId: 43n })];
    const { root, proofs } = buildMerkleTree(leaves);
    const proof = proofs.get(leaves[0])!;
    expect(verifyMerkleProof(leaves[0], proof, root)).toBe(true);
    expect(verifyMerkleProof(computeLazyMintLeaf({ ...vector, royaltyBps: 401 }), proof, root)).toBe(false);
  });

  it("rejects malformed inputs instead of encoding them", () => {
    expect(() => computeLazyMintLeaf({ ...vector, tokenId: 0n })).toThrow();
    expect(() => computeLazyMintLeaf({ ...vector, owner: "0x1234" })).toThrow();
    expect(() => computeLazyMintLeaf({ ...vector, metadataHash: "0xab" })).toThrow();
    expect(() => computeLazyMintLeaf({ ...vector, royaltyBps: -1 })).toThrow();
  });
});

// Printed by contracts/test/LazyMint.t.sol::test_sharedVector_print in CI.
const SHARED_VECTOR_LEAF = "0x24968c1512b345abd8539007cf0bf0ea38045e936b12559ee385f8179810816d";
