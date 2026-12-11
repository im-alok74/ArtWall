import { keccak256, toBytes } from "viem";

import {
  artworkRegisterPayload,
  exhibitionAttestPayload,
  exhibitionIdPayload,
  exhibitionSchedulePayload,
  slotActivePayload,
  slotRegisterPayload,
} from "@/features/blockchain/outbox-calls";
import { artworkRegisterKey, metadataHashFor, pseudonymAddress, tokenIdFor, type OutboxWrite } from "@/features/blockchain/sale-chain";

/**
 * On-chain records for the physical wall (Bible §15/§19: WallRegistry and
 * ExhibitionManager). Pure: the same slot and booking always give the same
 * ids, so the outbox idempotency keys make a replayed action a no-op.
 *
 * Mapping (what the chain holds, §80: no identity, no money, no address):
 *   pw_slots row        -> WallRegistry slot, registered the first time a work goes live on it
 *   booking x slot      -> ExhibitionManager exhibition (one artwork, one slot, one window)
 *   go-live             -> register slot + artwork, attest §119 eligibility, schedule, activate
 *   live -> ended       -> end (the record stays, rule 30)
 *   maintenance/blocked -> setSlotActive(false); back to available -> setSlotActive(true)
 *
 * The curated `exhibitions` table (a show of many works, often virtual) has no
 * slot, so it is not an on-chain exhibition; ExhibitionManager models one work
 * hanging in one physical place for a window.
 */

const h = (s: string) => keccak256(toBytes(s));
const dec = (hex: `0x${string}`) => BigInt(hex).toString();

export const slotIdFor = (pwSlotId: string) => dec(h(`artwall:slot:v1:${pwSlotId}`));
export const venueIdFor = (gridId: string) => h(`artwall:venue:v1:${gridId}`);
/** The physical wall is run by ArtWall itself; its on-chain owner is a pseudonym nobody holds a key for (D-4). */
export const wallOwnerFor = (gridId: string): `0x${string}` => `0x${h(`artwall:wall-owner:v1:${gridId}`).slice(-40)}`;
export const exhibitionIdFor = (bookingId: string, pwSlotId: string) => dec(h(`artwall:exhibition:v1:${bookingId}:${pwSlotId}`));

export const slotRegisterKey = (pwSlotId: string) => `slot:${slotIdFor(pwSlotId)}`;
export const exhibitionKey = (step: "attest" | "schedule" | "activate" | "end" | "cancel", bookingId: string, pwSlotId: string) =>
  `exhibition-${step}:${exhibitionIdFor(bookingId, pwSlotId)}`;

/** Grace after the booking's last day before the §119 attestation lapses (de-install day, late end). */
export const ATTESTATION_GRACE_S = 7 * 86_400;
/** ExhibitionManager.MAX_ATTESTATION_TTL is 365 days; stay an hour inside it for clock skew and queue delay. */
const MAX_ATTESTATION_S = 365 * 86_400 - 3_600;
/** A window must still be open when the schedule lands; never schedule one closing sooner than this. */
export const MIN_REMAINING_S = 3_600;

/** The last second of a booking's end date in India (bookings are dates in IST). */
export function endOfDayIstSeconds(date: string): number {
  // `date` is YYYY-MM-DD; 23:59:59 IST is 18:29:59 UTC the same day.
  const ms = Date.parse(`${date}T18:29:59Z`);
  if (Number.isNaN(ms)) throw new Error(`bad booking date: ${date}`);
  return Math.floor(ms / 1000);
}

export interface GoLiveInput {
  pwSlotId: string;
  gridId: string;
  widthCm: number;
  heightCm: number;
  bookingId: string;
  bookingEndDate: string; // YYYY-MM-DD
  artworkId: string;
  artistId: string;
  title: string;
  royaltyBps: number;
  /** An admin-approved royalty receiver (0101); the artist's on-chain owner address when absent. */
  royaltyReceiver?: string | null;
  /** Unix seconds at go-live. */
  nowS: number;
}

/**
 * The five writes a go-live makes, in order, each waiting for the one it
 * needs. Slot and artwork registration are shared with other bookings and
 * sales (same keys), so a second booking on the slot reuses the first one's.
 */
export function buildGoLiveWrites(i: GoLiveInput): OutboxWrite[] {
  const slotId = slotIdFor(i.pwSlotId);
  const tokenId = tokenIdFor(i.artworkId);
  const exhibitionId = exhibitionIdFor(i.bookingId, i.pwSlotId);
  const artist = pseudonymAddress(i.artistId);

  const startAt = i.nowS;
  // A go-live after the booked end date (late install) still gets a window that is open when it lands.
  const endAt = Math.max(endOfDayIstSeconds(i.bookingEndDate), i.nowS + MIN_REMAINING_S);
  const until = Math.min(endAt + ATTESTATION_GRACE_S, i.nowS + MAX_ATTESTATION_S);

  const slot = {
    pwSlotId: i.pwSlotId,
    slotId,
    venueId: venueIdFor(i.gridId),
    ownerWallet: wallOwnerFor(i.gridId),
    widthMm: i.widthCm * 10,
    heightMm: i.heightCm * 10,
    revenueShareBps: 0, // ArtWall's own wall: no third-party wall owner takes a share
  };
  const register = {
    artworkId: i.artworkId,
    tokenId,
    owner: artist,
    metadataHash: metadataHashFor(i.artworkId, i.title),
    royaltyReceiver: i.royaltyReceiver ?? artist,
    royaltyBps: i.royaltyBps,
  };
  const attest = { artworkTokenId: tokenId, until: String(until) };
  const schedule = { bookingId: i.bookingId, exhibitionId, slotId, artworkTokenId: tokenId, startAt: String(startAt), endAt: String(endAt) };
  const activate = { exhibitionId };

  slotRegisterPayload.parse(slot);
  artworkRegisterPayload.parse(register);
  exhibitionAttestPayload.parse(attest);
  exhibitionSchedulePayload.parse(schedule);
  exhibitionIdPayload.parse(activate);

  const attestKey = exhibitionKey("attest", i.bookingId, i.pwSlotId);
  const scheduleKey = exhibitionKey("schedule", i.bookingId, i.pwSlotId);
  return [
    { idempotencyKey: slotRegisterKey(i.pwSlotId), kind: "slot_register", payload: slot },
    { idempotencyKey: artworkRegisterKey(i.artworkId), kind: "artwork_register", payload: register },
    // attestEligibility reverts UnknownArtwork until the token exists.
    { idempotencyKey: attestKey, kind: "exhibition_attest", payload: attest, dependsOn: [artworkRegisterKey(i.artworkId)] },
    // scheduleExhibition needs both the attestation (and so the token) and the slot.
    { idempotencyKey: scheduleKey, kind: "exhibition_schedule", payload: schedule, dependsOn: [attestKey, slotRegisterKey(i.pwSlotId)] },
    { idempotencyKey: exhibitionKey("activate", i.bookingId, i.pwSlotId), kind: "exhibition_activate", payload: activate, dependsOn: [scheduleKey] },
  ];
}

/**
 * live -> ended (or a force-release of a live slot). Waits only for the
 * schedule, not the activation: a dead activate must not leave the exhibition
 * (and the slot and artwork it holds) open on chain. end() works on a
 * Scheduled exhibition once its window has started, and the go-live window
 * starts at go-live. A late activate after the end is then a no-op.
 */
export function buildEndWrite(bookingId: string, pwSlotId: string): OutboxWrite {
  const payload = { exhibitionId: exhibitionIdFor(bookingId, pwSlotId) };
  exhibitionIdPayload.parse(payload);
  return {
    idempotencyKey: exhibitionKey("end", bookingId, pwSlotId),
    kind: "exhibition_end",
    payload,
    dependsOn: [exhibitionKey("schedule", bookingId, pwSlotId)],
  };
}

/** A registered slot taken out of service or put back. `version` is pw_slots.version after the change. */
export function buildSlotActiveWrite(pwSlotId: string, active: boolean, version: number): OutboxWrite {
  const payload = { slotId: slotIdFor(pwSlotId), active };
  slotActivePayload.parse(payload);
  return {
    idempotencyKey: `slot-active:${slotIdFor(pwSlotId)}:${version}`,
    kind: "slot_active",
    payload,
    dependsOn: [slotRegisterKey(pwSlotId)],
  };
}

/** Which slot_active write (if any) a service-state move implies. */
export function slotActiveFor(from: string, to: string): boolean | null {
  const out = to === "maintenance" || to === "blocked";
  const back = to === "available" && (from === "maintenance" || from === "blocked");
  if (out && from !== "maintenance" && from !== "blocked") return false;
  if (back) return true;
  return null;
}
