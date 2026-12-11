import { parseAbi, type Address, type Hex } from "viem";
import { z } from "zod";

/**
 * What each outbox `kind` means on chain. Pure (no env, no network) so the
 * payload -> call mapping and the "already applied" revert detection are unit
 * tested. The submit/receipt plumbing is in outbox-chain.ts.
 */

export const registryAbi = parseAbi([
  "function registerArtwork(uint256 tokenId, address owner, bytes32 metadataHash, bytes32 nfcTagUidHash, address royaltyReceiver, uint96 royaltyBps)",
  "function transferOwnership(uint256 tokenId, address to)",
  "function bindNfcTag(uint256 tokenId, bytes32 nfcTagUidHash)",
  "function registerWithProof(uint256 tokenId, address owner, bytes32 metadataHash, bytes32 nfcTagUidHash, address royaltyReceiver, uint96 royaltyBps, uint64 dayIndex, bytes32[] proof)",
  "error ArtworkAlreadyExists(uint256 tokenId)",
  "error UnknownArtwork(uint256 tokenId)",
  "error TagAlreadyBound(bytes32 nfcTagUidHash)",
  "error TagAlreadySet(uint256 tokenId, bytes32 existing)",
  "error InvalidProof(bytes32 leaf)",
  "error DailyWriteCapReached(uint256 cap)",
]);

export const distributorAbi = parseAbi([
  "function recordSettlement(bytes32 saleId, uint256 artworkTokenId, uint256 amountMinor, uint8 saleType, uint256 wallSlotId, (uint16 platformBps, uint16 artistBps, uint16 wallOwnerBps, uint16 curatorBps, uint16 originalArtistBps) bps)",
  "error SaleAlreadyDistributed(bytes32 saleId)",
  "error DailyWriteCapReached(uint256 cap)",
]);

const hex32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/);
const addr = z.string().regex(/^0x[0-9a-fA-F]{40}$/);
const uint = z.union([z.string().regex(/^\d+$/), z.number().int().nonnegative()]).transform((v) => BigInt(v));
const bps = z.number().int().min(0).max(10_000);

export const settlementPayload = z.object({
  saleId: hex32,
  artworkTokenId: uint,
  amountMinor: uint,
  saleType: z.enum(["primary", "secondary"]),
  wallSlotId: uint.default(0n),
  bps: z.object({
    platformBps: bps,
    artistBps: bps,
    wallOwnerBps: bps,
    curatorBps: bps,
    originalArtistBps: bps,
  }),
});

export const artworkRegisterPayload = z.object({
  artworkId: z.string().optional(), // off-chain id; read by the indexer, never sent to the chain
  tokenId: uint,
  owner: addr,
  metadataHash: hex32,
  nfcTagUidHash: hex32.default(`0x${"0".repeat(64)}`),
  royaltyReceiver: addr,
  royaltyBps: z.number().int().min(0).max(1000),
});

/**
 * §14 lazy mint, as queued: which commitment to register from. The proof and
 * day are read when the write is sent (lazy-mint-register.ts), because the
 * day's root may not be anchored yet when the sale or bind is queued.
 */
export const artworkRegisterProofRef = z.object({
  artworkId: z.string().optional(), // for the indexer
  tokenId: uint,
  commitmentId: z.string().min(1),
});

/** §14 lazy mint, resolved: the commitment's exact leaf fields, its day and its proof. */
export const artworkRegisterProofPayload = z.object({
  tokenId: uint,
  owner: addr,
  metadataHash: hex32,
  nfcTagUidHash: hex32,
  royaltyReceiver: addr,
  royaltyBps: z.number().int().min(0).max(1000),
  dayIndex: uint,
  proof: z.array(hex32).max(64),
});

export const ownershipTransferPayload = z.object({
  tokenId: uint,
  to: addr,
});

export const nfcBindPayload = z.object({
  tokenId: uint,
  nfcTagUidHash: hex32,
});

export const OUTBOX_KINDS = ["settlement", "artwork_register", "artwork_register_proof", "ownership_transfer", "nfc_bind"] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

export interface ContractAddresses {
  artworkRegistry: Address;
  revenueDistributor: Address;
}

export type PreparedCall = {
  address: Address;
  abi: typeof registryAbi | typeof distributorAbi;
  functionName: "registerArtwork" | "registerWithProof" | "recordSettlement" | "transferOwnership" | "bindNfcTag";
  args: readonly unknown[];
  /** Revert names that mean "the chain already has this id" (success, not failure). */
  alreadyAppliedErrors: string[];
  /** For a revert that means success only with particular arguments. */
  appliedByRevert?: (err: unknown) => boolean;
};

/** Throws a ZodError on a bad payload: the caller dead-letters it, it can never succeed. */
export function prepareCall(kind: string, payload: unknown, a: ContractAddresses): PreparedCall {
  if (kind === "settlement") {
    const p = settlementPayload.parse(payload);
    return {
      address: a.revenueDistributor,
      abi: distributorAbi,
      functionName: "recordSettlement",
      args: [p.saleId as Hex, p.artworkTokenId, p.amountMinor, p.saleType === "primary" ? 0 : 1, p.wallSlotId, p.bps],
      alreadyAppliedErrors: ["SaleAlreadyDistributed"],
    };
  }
  if (kind === "artwork_register") {
    const p = artworkRegisterPayload.parse(payload);
    return {
      address: a.artworkRegistry,
      abi: registryAbi,
      functionName: "registerArtwork",
      args: [p.tokenId, p.owner as Address, p.metadataHash as Hex, p.nfcTagUidHash as Hex, p.royaltyReceiver as Address, BigInt(p.royaltyBps)],
      alreadyAppliedErrors: ["ArtworkAlreadyExists"],
    };
  }
  if (kind === "artwork_register_proof") {
    // Only the resolved form (lazy-mint-register.ts) can be sent; the queued ref is not a call.
    const p = artworkRegisterProofPayload.parse(payload);
    return {
      address: a.artworkRegistry,
      abi: registryAbi,
      functionName: "registerWithProof",
      args: [
        p.tokenId,
        p.owner as Address,
        p.metadataHash as Hex,
        p.nfcTagUidHash as Hex,
        p.royaltyReceiver as Address,
        BigInt(p.royaltyBps),
        p.dayIndex,
        p.proof as Hex[],
      ],
      alreadyAppliedErrors: ["ArtworkAlreadyExists"],
    };
  }
  if (kind === "ownership_transfer") {
    const p = ownershipTransferPayload.parse(payload);
    // No "already applied" revert exists for a transfer; replays are stopped by the idempotency key (`transfer:<orderItemId>`).
    return { address: a.artworkRegistry, abi: registryAbi, functionName: "transferOwnership", args: [p.tokenId, p.to as Address], alreadyAppliedErrors: [] };
  }
  if (kind === "nfc_bind") {
    const p = nfcBindPayload.parse(payload);
    return {
      address: a.artworkRegistry,
      abi: registryAbi,
      functionName: "bindNfcTag",
      args: [p.tokenId, p.nfcTagUidHash as Hex],
      alreadyAppliedErrors: [],
      // One tag per artwork, ever: "already set" is our own earlier write only if the stored hash is this one.
      appliedByRevert: (err) => {
        const r = revertData(err);
        return r?.name === "TagAlreadySet" && String(r.args?.[1]).toLowerCase() === p.nfcTagUidHash.toLowerCase();
      },
    };
  }
  throw new Error(`unknown outbox kind: ${kind}`);
}

/** viem wraps a custom-error revert in a cause chain; find its errorName and arguments. */
export function revertData(err: unknown): { name: string; args?: readonly unknown[] } | null {
  let e: unknown = err;
  for (let i = 0; i < 8 && e && typeof e === "object"; i++) {
    const o = e as { data?: { errorName?: string; args?: readonly unknown[] }; errorName?: string; args?: readonly unknown[]; cause?: unknown };
    const name = o.data?.errorName ?? o.errorName;
    if (typeof name === "string") return { name, args: o.data?.args ?? o.args };
    e = o.cause;
  }
  return null;
}

export function revertName(err: unknown): string | null {
  return revertData(err)?.name ?? null;
}

/** The decoded arguments of a custom-error revert (viem `data.args`), if any. */
export function revertArgs(err: unknown): readonly unknown[] | undefined {
  return revertData(err)?.args;
}

export function isAlreadyApplied(err: unknown, names: string[]): boolean {
  const n = revertName(err);
  return n !== null && names.includes(n);
}

/** The contract's §118 daily write cap is used up for today (ArtwallUpgradeable.rateLimited). */
export function isDailyCapReached(err: unknown): boolean {
  return revertName(err) === "DailyWriteCapReached";
}
