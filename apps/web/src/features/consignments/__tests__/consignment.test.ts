import { describe, expect, it } from "vitest";

import { agreedRate, facilitatorFromRow, POLICY_KIND_FOR, proposeSchema, resolveSchema } from "@/features/consignments/consignment";

describe("agreedRate (§A15: the policy rate is the cap)", () => {
  it("defaults to the policy rate and accepts anything up to it", () => {
    expect(agreedRate(undefined, 1500)).toBe(1500);
    expect(agreedRate(1000, 1500)).toBe(1000);
    expect(agreedRate(1500, 1500)).toBe(1500);
  });
  it("refuses a rate above the cap, and refuses when no rate is set", () => {
    expect(() => agreedRate(1501, 1500)).toThrow(/at most 15%/);
    expect(() => agreedRate(undefined, 0)).toThrow();
  });
  it("maps each agreement kind to its own policy", () => {
    expect(POLICY_KIND_FOR).toEqual({ consignment: "consignment_commission", gallery: "gallery_commission" });
  });
});

describe("schemas", () => {
  it("a proposal needs an artwork and a kind; the rate is optional and whole bps", () => {
    expect(proposeSchema.safeParse({ artworkId: "art_1", kind: "consignment" }).success).toBe(true);
    expect(proposeSchema.safeParse({ artworkId: "art_1", kind: "referral" }).success).toBe(false);
    expect(proposeSchema.safeParse({ artworkId: "art_1", kind: "gallery", commissionBps: 0 }).success).toBe(false);
    expect(proposeSchema.safeParse({ artworkId: "", kind: "gallery" }).success).toBe(false);
  });
  it("a Finance decision needs a reason", () => {
    expect(resolveSchema.safeParse({ commissionId: "fcom_1", outcome: "pay_gallery", note: "" }).success).toBe(false);
    expect(resolveSchema.safeParse({ commissionId: "fcom_1", outcome: "pay_gallery", note: "Custodial transfer done" }).success).toBe(true);
  });
});

describe("facilitatorFromRow", () => {
  it("is null without an active agreement", () => {
    expect(facilitatorFromRow({ consignment_id: null, gallery_user_id: null, commission_bps: null })).toBeNull();
  });
  it("carries the gallery, the agreement and its rate", () => {
    expect(facilitatorFromRow({ consignment_id: "cons_1", gallery_user_id: "u_1", commission_bps: 1500 })).toEqual({ userId: "u_1", consignmentId: "cons_1", bps: 1500 });
  });
});
