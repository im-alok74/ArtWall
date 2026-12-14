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

export const wallRegistryAbi = parseAbi([
  "function registerSlot(uint256 slotId, bytes32 venueId, address ownerWallet, uint32 widthMm, uint32 heightMm, uint16 revenueShareBps)",
  "function setSlotActive(uint256 slotId, bool active)",
  "error SlotAlreadyExists(uint256 slotId)",
  "error UnknownSlot(uint256 slotId)",
  "error DailyWriteCapReached(uint256 cap)",
]);

export const exhibitionManagerAbi = parseAbi([
  "function attestEligibility(uint256 artworkTokenId, uint64 until)",
  "function scheduleExhibition(uint256 exhibitionId, uint256 slotId, uint256 artworkTokenId, uint64 startAt, uint64 endAt)",
  "function activate(uint256 exhibitionId)",
  "function end(uint256 exhibitionId)",
  "function cancel(uint256 exhibitionId)",
  "error ExhibitionAlreadyExists(uint256 exhibitionId)",
  "error UnknownExhibition(uint256 exhibitionId)",
  "error IllegalTransition(uint8 from, uint8 to)",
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

const u32 = z.number().int().min(1).max(4_294_967_295);
const u64 = uint.refine((v) => v > 0n && v < 2n ** 64n, "must fit uint64 and be nonzero");

export const slotRegisterPayload = z.object({
  pwSlotId: z.string().optional(), // off-chain id; for the indexer only
  slotId: uint,
  venueId: hex32,
  ownerWallet: addr,
  widthMm: u32,
  heightMm: u32,
  revenueShareBps: z.number().int().min(0).max(5000),
});

export const slotActivePayload = z.object({ slotId: uint, active: z.boolean() });

export const exhibitionAttestPayload = z.object({ artworkTokenId: uint, until: u64 });

export const exhibitionSchedulePayload = z.object({
  bookingId: z.string().optional(), // off-chain id; for the indexer only
  exhibitionId: uint,
  slotId: uint,
  artworkTokenId: uint,
  startAt: u64,
  endAt: u64,
});

export const exhibitionIdPayload = z.object({ exhibitionId: uint });

export const OUTBOX_KINDS = [
  "settlement",
  "artwork_register",
  "artwork_register_proof",
  "ownership_transfer",
  "nfc_bind",
  "slot_register",
  "slot_active",
  "exhibition_attest",
  "exhibition_schedule",
  "exhibition_activate",
  "exhibition_end",
  "exhibition_cancel",
] as const;
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

/** Wall and exhibition kinds need their two contracts configured; until then those rows wait unclaimed. */
const WALL_KINDS: readonly OutboxKind[] = [
  "slot_register",
  "slot_active",
  "exhibition_attest",
  "exhibition_schedule",
  "exhibition_activate",
  "exhibition_end",
  "exhibition_cancel",
];

export interface ContractAddresses {
  artworkRegistry: Address;
  revenueDistributor: Address;
  wallRegistry?: Address;
  exhibitionManager?: Address;
}

/** The kinds this deployment can submit. Rows of any other kind stay pending (nothing lost). */
export function supportedKinds(a: ContractAddresses): OutboxKind[] {
  const wall = Boolean(a.wallRegistry && a.exhibitionManager);
  return OUTBOX_KINDS.filter((k) => wall || !WALL_KINDS.includes(k));
}

export type PreparedCall = {
  address: Address;
  abi: typeof registryAbi | typeof distributorAbi | typeof wallRegistryAbi | typeof exhibitionManagerAbi;
  functionName:
    | "registerArtwork"
    | "registerWithProof"
    | "recordSettlement"
    | "transferOwnership"
    | "bindNfcTag"
    | "registerSlot"
    | "setSlotActive"
    | "attestEligibility"
    | "scheduleExhibition"
    | "activate"
    | "end"
    | "cancel";
  args: readonly unknown[];
  /** Revert names that mean "the chain already has this id" (success, not failure). */
  alreadyAppliedErrors: string[];
  /** For a revert that means success only with particular arguments. */
  appliedByRevert?: (err: unknown) => boolean;
  /**
   * A revert that means "nothing left to do" only for some values of its first
   * argument. IllegalTransition(from = Ended, to = Ended) is a replay of end();
   * IllegalTransition(from = Ended, to = Active) is a late activate on an
   * exhibition that has already ended (the end waits only on the schedule), so
   * it is done too. IllegalTransition(from = Scheduled, ...) is not.
   */
  alreadyAppliedWhen?: { error: string; firstArgIn: readonly number[] };
};

/** ExhibitionManager.Status as numbered on chain. */
export const EXHIBITION_STATUS = { None: 0, Scheduled: 1, Active: 2, Ended: 3, Cancelled: 4 } as const;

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
  if ((WALL_KINDS as readonly string[]).includes(kind)) {
    const wall = a.wallRegistry;
    const exm = a.exhibitionManager;
    if (!wall || !exm) throw new Error(`outbox kind ${kind} needs WALL_REGISTRY_ADDRESS and EXHIBITION_MANAGER_ADDRESS`);
    if (kind === "slot_register") {
      const p = slotRegisterPayload.parse(payload);
      return {
        address: wall,
        abi: wallRegistryAbi,
        functionName: "registerSlot",
        args: [p.slotId, p.venueId as Hex, p.ownerWallet as Address, p.widthMm, p.heightMm, p.revenueShareBps],
        alreadyAppliedErrors: ["SlotAlreadyExists"],
      };
    }
    if (kind === "slot_active") {
      const p = slotActivePayload.parse(payload);
      // Setting the same flag twice is harmless on chain; replays are stopped by the key (`slot-active:<slot>:<version>`).
      return { address: wall, abi: wallRegistryAbi, functionName: "setSlotActive", args: [p.slotId, p.active], alreadyAppliedErrors: [] };
    }
    if (kind === "exhibition_attest") {
      const p = exhibitionAttestPayload.parse(payload);
      // Re-attesting overwrites eligibleUntil with the same value: no "already applied" revert needed.
      return { address: exm, abi: exhibitionManagerAbi, functionName: "attestEligibility", args: [p.artworkTokenId, p.until], alreadyAppliedErrors: [] };
    }
    if (kind === "exhibition_schedule") {
      const p = exhibitionSchedulePayload.parse(payload);
      return {
        address: exm,
        abi: exhibitionManagerAbi,
        functionName: "scheduleExhibition",
        args: [p.exhibitionId, p.slotId, p.artworkTokenId, p.startAt, p.endAt],
        alreadyAppliedErrors: ["ExhibitionAlreadyExists"],
      };
    }
    const p = exhibitionIdPayload.parse(payload);
    const { Active, Ended, Cancelled } = EXHIBITION_STATUS;
    // An exhibition already over (ended or cancelled) needs no activate, end or cancel.
    const [functionName, settled] =
      kind === "exhibition_activate"
        ? (["activate", [Active, Ended, Cancelled]] as const)
        : kind === "exhibition_end"
          ? (["end", [Ended, Cancelled]] as const)
          : (["cancel", [Cancelled, Ended]] as const);
    return {
      address: exm,
      abi: exhibitionManagerAbi,
      functionName,
      args: [p.exhibitionId],
      alreadyAppliedErrors: [],
      alreadyAppliedWhen: { error: "IllegalTransition", firstArgIn: settled },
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

export function isAlreadyApplied(err: unknown, names: string[], when?: PreparedCall["alreadyAppliedWhen"]): boolean {
  const n = revertName(err);
  if (n === null) return false;
  if (names.includes(n)) return true;
  if (when && n === when.error) {
    const first = revertArgs(err)?.[0];
    return first !== undefined && when.firstArgIn.includes(Number(first));
  }
  return false;
}

/** The contract's §118 daily write cap is used up for today (ArtwallUpgradeable.rateLimited). */
export function isDailyCapReached(err: unknown): boolean {
  return revertName(err) === "DailyWriteCapReached";
}
