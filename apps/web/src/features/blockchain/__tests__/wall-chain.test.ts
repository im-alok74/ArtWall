import { describe, expect, it } from "vitest";

import { isAlreadyApplied, prepareCall, supportedKinds, EXHIBITION_STATUS } from "@/features/blockchain/outbox-calls";
import { artworkRegisterKey, tokenIdFor } from "@/features/blockchain/sale-chain";
import {
  ATTESTATION_GRACE_S,
  MIN_REMAINING_S,
  buildEndWrite,
  buildGoLiveWrites,
  buildSlotActiveWrite,
  endOfDayIstSeconds,
  exhibitionIdFor,
  exhibitionKey,
  slotActiveFor,
  slotIdFor,
  slotRegisterKey,
  wallOwnerFor,
} from "@/features/blockchain/wall-chain";

const A = {
  artworkRegistry: "0x00000000000000000000000000000000000000a1" as const,
  revenueDistributor: "0x00000000000000000000000000000000000000b2" as const,
  wallRegistry: "0x00000000000000000000000000000000000000c3" as const,
  exhibitionManager: "0x00000000000000000000000000000000000000d4" as const,
};

// 2026-12-11 12:00:00 UTC
const NOW = Math.floor(Date.parse("2026-12-11T12:00:00Z") / 1000);
const INPUT = {
  pwSlotId: "slot_A1",
  gridId: "grid_main",
  widthCm: 60,
  heightCm: 90,
  bookingId: "bk_1",
  bookingEndDate: "2027-01-09",
  artworkId: "art_1",
  artistId: "user_artist",
  title: "Monsoon",
  royaltyBps: 400,
  nowS: NOW,
};

describe("ids", () => {
  it("are deterministic and distinct per slot, booking and grid", () => {
    expect(slotIdFor("slot_A1")).toBe(slotIdFor("slot_A1"));
    expect(slotIdFor("slot_A1")).not.toBe(slotIdFor("slot_A2"));
    expect(exhibitionIdFor("bk_1", "slot_A1")).not.toBe(exhibitionIdFor("bk_1", "slot_A2"));
    expect(exhibitionIdFor("bk_1", "slot_A1")).not.toBe(exhibitionIdFor("bk_2", "slot_A1"));
    expect(wallOwnerFor("grid_main")).toMatch(/^0x[0-9a-f]{40}$/);
    expect(BigInt(slotIdFor("slot_A1"))).toBeGreaterThan(0n);
  });

  it("puts a booking's last day at 23:59:59 India time", () => {
    expect(new Date(endOfDayIstSeconds("2027-01-09") * 1000).toISOString()).toBe("2027-01-09T18:29:59.000Z");
    expect(() => endOfDayIstSeconds("not a date")).toThrow();
  });
});

describe("buildGoLiveWrites", () => {
  const writes = buildGoLiveWrites(INPUT);
  const byKind = Object.fromEntries(writes.map((w) => [w.kind, w]));

  it("queues slot, artwork, attestation, schedule and activation, in that order", () => {
    expect(writes.map((w) => w.kind)).toEqual([
      "slot_register",
      "artwork_register",
      "exhibition_attest",
      "exhibition_schedule",
      "exhibition_activate",
    ]);
  });

  it("makes each write wait for exactly what its contract call needs", () => {
    expect(byKind.slot_register.dependsOn).toBeUndefined();
    expect(byKind.artwork_register.dependsOn).toBeUndefined();
    expect(byKind.exhibition_attest.dependsOn).toEqual([artworkRegisterKey("art_1")]);
    expect(byKind.exhibition_schedule.dependsOn).toEqual([exhibitionKey("attest", "bk_1", "slot_A1"), slotRegisterKey("slot_A1")]);
    expect(byKind.exhibition_activate.dependsOn).toEqual([exhibitionKey("schedule", "bk_1", "slot_A1")]);
  });

  it("shares the artwork register key with sales, so a later sale reuses it", () => {
    expect(byKind.artwork_register.idempotencyKey).toBe(`artwork:${tokenIdFor("art_1")}`);
  });

  it("maps every payload to the right contract call", () => {
    const slot = prepareCall("slot_register", byKind.slot_register.payload, A);
    expect(slot.address).toBe(A.wallRegistry);
    expect(slot.functionName).toBe("registerSlot");
    expect(slot.args).toEqual([BigInt(slotIdFor("slot_A1")), expect.stringMatching(/^0x[0-9a-f]{64}$/), wallOwnerFor("grid_main"), 600, 900, 0]);
    expect(slot.alreadyAppliedErrors).toEqual(["SlotAlreadyExists"]);

    const endAt = endOfDayIstSeconds("2027-01-09");
    const attest = prepareCall("exhibition_attest", byKind.exhibition_attest.payload, A);
    expect(attest.address).toBe(A.exhibitionManager);
    expect(attest.args).toEqual([BigInt(tokenIdFor("art_1")), BigInt(endAt + ATTESTATION_GRACE_S)]);

    const schedule = prepareCall("exhibition_schedule", byKind.exhibition_schedule.payload, A);
    expect(schedule.functionName).toBe("scheduleExhibition");
    expect(schedule.args).toEqual([
      BigInt(exhibitionIdFor("bk_1", "slot_A1")),
      BigInt(slotIdFor("slot_A1")),
      BigInt(tokenIdFor("art_1")),
      BigInt(NOW),
      BigInt(endAt),
    ]);
    expect(schedule.alreadyAppliedErrors).toEqual(["ExhibitionAlreadyExists"]);

    const activate = prepareCall("exhibition_activate", byKind.exhibition_activate.payload, A);
    expect(activate.functionName).toBe("activate");
    const { Active, Ended, Cancelled } = EXHIBITION_STATUS;
    expect(activate.alreadyAppliedWhen).toEqual({ error: "IllegalTransition", firstArgIn: [Active, Ended, Cancelled] });
  });

  it("gives a late go-live (past the booked end) a window still open when it lands", () => {
    const late = buildGoLiveWrites({ ...INPUT, bookingEndDate: "2026-12-01" });
    const s = late.find((w) => w.kind === "exhibition_schedule")!.payload as { startAt: string; endAt: string };
    expect(Number(s.endAt)).toBe(NOW + MIN_REMAINING_S);
    expect(Number(s.endAt)).toBeGreaterThan(Number(s.startAt));
  });

  it("keeps the attestation inside the contract's 365-day limit", () => {
    const long = buildGoLiveWrites({ ...INPUT, bookingEndDate: "2028-06-01" });
    const a = long.find((w) => w.kind === "exhibition_attest")!.payload as { until: string };
    expect(Number(a.until)).toBeLessThan(NOW + 365 * 86_400);
  });

  it("refuses a slot with no measured size (registerSlot needs nonzero dimensions)", () => {
    expect(() => buildGoLiveWrites({ ...INPUT, widthCm: 0 })).toThrow();
  });
});

describe("end and service writes", () => {
  it("ends the exhibition once it is scheduled, without waiting for the activation", () => {
    const w = buildEndWrite("bk_1", "slot_A1");
    expect(w.kind).toBe("exhibition_end");
    // A dead activate must not leave the exhibition open on chain.
    expect(w.dependsOn).toEqual([exhibitionKey("schedule", "bk_1", "slot_A1")]);
    const c = prepareCall(w.kind, w.payload, A);
    expect(c.functionName).toBe("end");
    expect(c.alreadyAppliedWhen).toEqual({ error: "IllegalTransition", firstArgIn: [EXHIBITION_STATUS.Ended, EXHIBITION_STATUS.Cancelled] });
  });

  it("toggles a registered slot, keyed by version so each move is its own write", () => {
    const off = buildSlotActiveWrite("slot_A1", false, 7);
    const on = buildSlotActiveWrite("slot_A1", true, 8);
    expect(off.idempotencyKey).not.toBe(on.idempotencyKey);
    expect(off.dependsOn).toEqual([slotRegisterKey("slot_A1")]);
    expect(prepareCall(off.kind, off.payload, A).args).toEqual([BigInt(slotIdFor("slot_A1")), false]);
  });

  it("maps service-state moves to setSlotActive", () => {
    expect(slotActiveFor("available", "maintenance")).toBe(false);
    expect(slotActiveFor("available", "blocked")).toBe(false);
    expect(slotActiveFor("maintenance", "blocked")).toBeNull(); // already inactive
    expect(slotActiveFor("maintenance", "available")).toBe(true);
    expect(slotActiveFor("blocked", "available")).toBe(true);
    expect(slotActiveFor("ended", "available")).toBeNull(); // never went inactive
    expect(slotActiveFor("live", "ended")).toBeNull();
  });
});

describe("wall kinds need their contracts", () => {
  it("are not claimable until both wall addresses are configured", () => {
    const base = { artworkRegistry: A.artworkRegistry, revenueDistributor: A.revenueDistributor };
    expect(supportedKinds(base)).toEqual(["settlement", "artwork_register", "artwork_register_proof", "ownership_transfer", "nfc_bind"]);
    expect(supportedKinds({ ...base, wallRegistry: A.wallRegistry })).toHaveLength(5);
    expect(supportedKinds(A)).toContain("exhibition_end");
    expect(() => prepareCall("slot_active", { slotId: "1", active: true }, base)).toThrow(/WALL_REGISTRY_ADDRESS/);
  });
});

describe("transition replays", () => {
  const { Scheduled, Active, Ended, Cancelled } = EXHIBITION_STATUS;
  const err = (from: number, to: number) => ({ cause: { data: { errorName: "IllegalTransition", args: [from, to] } } });
  const whenOf = (kind: "exhibition_end" | "exhibition_activate") => prepareCall(kind, { exhibitionId: "1" }, A).alreadyAppliedWhen;

  it("treat an end replay, or an end after a cancel, as done", () => {
    expect(isAlreadyApplied(err(Ended, Ended), [], whenOf("exhibition_end"))).toBe(true);
    expect(isAlreadyApplied(err(Cancelled, Ended), [], whenOf("exhibition_end"))).toBe(true);
  });

  it("treat a late activate on an exhibition already over as done", () => {
    expect(isAlreadyApplied(err(Active, Active), [], whenOf("exhibition_activate"))).toBe(true);
    expect(isAlreadyApplied(err(Ended, Active), [], whenOf("exhibition_activate"))).toBe(true);
  });

  it("do not hide a real failure", () => {
    expect(isAlreadyApplied(err(Scheduled, Ended), [], whenOf("exhibition_end"))).toBe(false);
    expect(isAlreadyApplied({ cause: { data: { errorName: "UnknownExhibition", args: [1n] } } }, [], whenOf("exhibition_end"))).toBe(false);
  });
});
