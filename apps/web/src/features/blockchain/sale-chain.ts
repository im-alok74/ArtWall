import { createHmac } from "node:crypto";
import { keccak256, toBytes } from "viem";

import { settlementPayload, artworkRegisterPayload, ownershipTransferPayload, nfcBindPayload, type OutboxKind } from "@/features/blockchain/outbox-calls";
import { normaliseNfcUid } from "@/lib/blockchain/ntag424";

/**
 * Deterministic on-chain ids and payloads for a marketplace sale (audit Phase 4,
 * first slice). Pure: the same order item always yields the same ids, so the
 * outbox idempotency keys make a retried release a no-op.
 *
 * Phase 0 D-4: users have no wallets at launch, so an artist's on-chain "owner"
 * is a pseudonymous address derived from their user id. Nobody holds a key for
 * it; it only lets the chain tell owners apart without storing identity (§80).
 */

const h = (s: string) => keccak256(toBytes(s));

export function pseudonymAddress(userId: string): `0x${string}` {
  return `0x${h(`artwall:owner:v1:${userId}`).slice(-40)}`;
}
/** uint256 as a decimal string; zero is reserved by the registry. */
export function tokenIdFor(artworkId: string): string {
  return BigInt(h(`artwall:artwork:v1:${artworkId}`)).toString();
}
export function saleIdFor(orderItemId: string): `0x${string}` {
  return h(`artwall:sale:v1:${orderItemId}`);
}
export function metadataHashFor(artworkId: string, title: string): `0x${string}` {
  return h(`artwall:metadata:v1:${artworkId}:${title}`);
}

export interface SaleItem {
  orderItemId: string;
  artworkId: string;
  sellerId: string;
  title: string;
  unitPricePaise: number;
  platformFeePaise: number;
  curatorFeePaise: number;
}

/** Platform and curator floor to a bp; the artist takes the remainder so the legs always sum to 10_000. */
export function splitBps(item: Pick<SaleItem, "unitPricePaise" | "platformFeePaise" | "curatorFeePaise">) {
  const platformBps = Math.floor((item.platformFeePaise * 10_000) / item.unitPricePaise);
  const curatorBps = Math.floor((item.curatorFeePaise * 10_000) / item.unitPricePaise);
  return { platformBps, artistBps: 10_000 - platformBps - curatorBps, wallOwnerBps: 0, curatorBps, originalArtistBps: 0 };
}

export interface OutboxWrite {
  idempotencyKey: string;
  kind: OutboxKind;
  payload: unknown;
  /** Idempotency keys of writes that must be confirmed first (0106). */
  dependsOn?: string[];
}

/** The registry row every later write about this artwork waits on. */
export const artworkRegisterKey = (artworkId: string) => `artwork:${tokenIdFor(artworkId)}`;

/** Hand the artwork to the buyer's linked wallet. Only called when the buyer has one; nobody gets a pseudonym owner here. */
export function buildTransferWrite(orderItemId: string, artworkId: string, buyerWallet: string): OutboxWrite {
  const payload = { tokenId: tokenIdFor(artworkId), to: buyerWallet };
  ownershipTransferPayload.parse(payload);
  return { idempotencyKey: `transfer:${orderItemId}`, kind: "ownership_transfer", payload, dependsOn: [artworkRegisterKey(artworkId)] };
}

/** Lazy mint: queued by whichever needs the artwork on chain first (a sale or an NFC bind); the key makes the second one a no-op. */
export function buildRegisterWrite(artworkId: string, artistId: string, title: string, royaltyBps: number, royaltyReceiver?: string | null): OutboxWrite {
  const tokenId = tokenIdFor(artworkId);
  const artist = pseudonymAddress(artistId);
  const payload = {
    artworkId, // lets the indexer map the on-chain token back to the artwork
    tokenId,
    owner: artist,
    metadataHash: metadataHashFor(artworkId, title),
    // An approved receiver (0110) if there is one, else the artist's on-chain owner address.
    royaltyReceiver: royaltyReceiver ?? artist,
    royaltyBps,
  };
  artworkRegisterPayload.parse(payload);
  return { idempotencyKey: `artwork:${tokenId}`, kind: "artwork_register", payload };
}

/**
 * What goes on chain for a chip: HMAC of its UID under a server secret. A plain hash would not do —
 * a 7-byte UID with a known vendor byte is about 2^48 guesses, which would publish the UID the SUN
 * encryption hides (§80, rule 46).
 */
export function nfcUidCommitment(tagUid: string, key: string): `0x${string}` {
  if (key.length < 32) throw new Error("CHAIN_NFC_HASH_KEY must be set to at least 32 characters");
  return `0x${createHmac("sha256", key).update(`artwall:nfc:v2:${normaliseNfcUid(tagUid)}`).digest("hex")}`;
}

/**
 * Commit a physical NFC chip to the artwork. Permanent: the contract never rebinds. Keyed by artwork
 * AND hash, so a different tag for the same artwork is its own row (rule 15), never merged into the first.
 */
export function buildNfcBindWrite(artworkId: string, tagUid: string, hashKey: string): OutboxWrite {
  const tokenId = tokenIdFor(artworkId);
  const payload = { tokenId, nfcTagUidHash: nfcUidCommitment(tagUid, hashKey) };
  nfcBindPayload.parse(payload);
  // bindNfcTag reverts UnknownArtwork until the register lands: wait for it (0106) instead of burning attempts.
  return { idempotencyKey: `nfc:${tokenId}:${payload.nfcTagUidHash}`, kind: "nfc_bind", payload, dependsOn: [artworkRegisterKey(artworkId)] };
}

/** Register the artwork (first sale) then record its settlement. Validated against the same schemas the worker uses. */
export function buildSaleChainWrites(item: SaleItem, royaltyBps: number, royaltyReceiver?: string | null): OutboxWrite[] {
  const tokenId = tokenIdFor(item.artworkId);
  const settlement = {
    saleId: saleIdFor(item.orderItemId),
    artworkTokenId: tokenId,
    amountMinor: String(item.unitPricePaise),
    saleType: "primary" as const,
    wallSlotId: 0,
    bps: splitBps(item),
  };
  settlementPayload.parse(settlement);
  return [
    buildRegisterWrite(item.artworkId, item.sellerId, item.title, royaltyBps, royaltyReceiver),
    // recordSettlement reverts UnknownArtwork until the register lands: wait for it instead of burning attempts.
    { idempotencyKey: `sale:${settlement.saleId}`, kind: "settlement", payload: settlement, dependsOn: [artworkRegisterKey(item.artworkId)] },
  ];
}
