import { encodeFunctionData, parseAbi, type Address, type Hex } from "viem";
import { z } from "zod";

/**
 * Per-artwork royalty (0101). Pure: validation, the effective royalty for a
 * registration, and the Safe call that changes a royalty already on chain.
 *
 * The cap is the contract's: ArtworkRegistry.MAX_ROYALTY_BPS = 1000 (10%).
 * Raising it is a contract change (see docs/architecture/royalty-cap.md).
 */
export const MAX_ROYALTY_BPS = 1000;

const address = z
  .string()
  .trim()
  .regex(/^0x[0-9a-fA-F]{40}$/, "Enter a wallet address: 0x and 40 hex characters.")
  .refine((a) => !/^0x0{40}$/.test(a), "The zero address would burn royalties.");

export const royaltyRequestSchema = z.object({
  artworkId: z.string().trim().min(1).max(64),
  royaltyBps: z.coerce
    .number({ error: "Enter the royalty in basis points." })
    .int("Whole basis points only.")
    .min(0, "A royalty can't be negative.")
    .max(MAX_ROYALTY_BPS, `The most allowed is ${MAX_ROYALTY_BPS} bps (10%).`),
  receiverAddress: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), address.optional()),
  reason: z.string().trim().min(1, "Say why the royalty should change.").max(500),
});

export const royaltyReviewSchema = z.object({
  id: z.string().trim().min(1).max(64),
  decision: z.enum(["approve", "reject"]),
  note: z.string().trim().max(500).optional(),
});

export interface ApprovedRoyalty {
  royaltyBps: number;
  receiverAddress: string | null;
}

/**
 * What an on-chain registration uses: the approved royalty if there is one,
 * otherwise the default rate. A null receiver keeps the caller's default
 * receiver (the artist's on-chain owner address).
 */
export function effectiveRoyalty(approved: ApprovedRoyalty | null, defaultBps: number): ApprovedRoyalty {
  if (!approved) return { royaltyBps: defaultBps, receiverAddress: null };
  return approved;
}

const setRoyaltyAbi = parseAbi(["function setRoyalty(uint256 tokenId, address receiver, uint96 bps)"]);

/**
 * The transaction the Safe signs to change the royalty of an artwork already
 * registered on chain (setRoyalty is admin-only there). Paste into the Safe
 * Transaction Builder: to, value 0, data.
 */
export function safeSetRoyaltyCall(registry: Address, tokenId: string, receiver: Address, bps: number): { to: Address; value: "0"; data: Hex } {
  if (bps < 0 || bps > MAX_ROYALTY_BPS) throw new Error(`royalty ${bps} bps is outside 0..${MAX_ROYALTY_BPS}`);
  if (bps > 0 && /^0x0{40}$/i.test(receiver)) throw new Error("a nonzero royalty needs a receiver");
  return {
    to: registry,
    value: "0",
    data: encodeFunctionData({ abi: setRoyaltyAbi, functionName: "setRoyalty", args: [BigInt(tokenId), receiver, BigInt(bps)] }),
  };
}

/** "750 bps (7.5%)" */
export const formatBps = (bps: number) => `${bps} bps (${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%)`;

export type RoyaltyDecision = "applied_by_admin" | "auto_approved" | "pending";

/**
 * Bible §A2, as Alok confirmed on 2026-12-11: an artist's own change of rate
 * within 0 to 10% goes through automatically; a change of who receives the
 * royalty waits for a Blockchain Admin; a Blockchain Admin's own change applies
 * at once. The 10% cap itself is enforced by the schema and on chain.
 */
export function decideRoyaltyRequest(input: {
  actorIsBlockchainAdmin: boolean;
  requestedReceiver: string | null | undefined;
  currentReceiver: string | null | undefined;
}): RoyaltyDecision {
  if (input.actorIsBlockchainAdmin) return "applied_by_admin";
  const asked = input.requestedReceiver?.toLowerCase() ?? null;
  const receiverChanges = asked !== null && asked !== (input.currentReceiver?.toLowerCase() ?? null);
  return receiverChanges ? "pending" : "auto_approved";
}
