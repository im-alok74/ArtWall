import { describe, expect, it } from "vitest";

import {
  anchorTargetFor,
  canBatchVerifierDay,
  classifyPostRootRevert,
  leafVersionsFor,
  utcDayIndex,
} from "@/features/coa/anchor-plan";

const ROOT = `0x${"ab".repeat(32)}`;
const OTHER = `0x${"cd".repeat(32)}`;

describe("utcDayIndex", () => {
  it("matches the contract's block.timestamp / 1 days", () => {
    expect(utcDayIndex(new Date("1970-01-02T00:00:00Z"))).toBe(1);
    expect(utcDayIndex(new Date("2026-12-11T23:59:59.999Z"))).toBe(20798);
    expect(utcDayIndex(new Date("2026-12-12T00:00:00Z"))).toBe(20799);
  });
});

describe("anchorTargetFor", () => {
  it("uses MerkleVerifier only when a valid address is configured", () => {
    expect(anchorTargetFor({ MERKLE_VERIFIER_ADDRESS: "0x" + "11".repeat(20) })).toBe("verifier");
    expect(anchorTargetFor({})).toBe("coa");
    expect(anchorTargetFor({ MERKLE_VERIFIER_ADDRESS: "" })).toBe("coa");
    expect(anchorTargetFor({ MERKLE_VERIFIER_ADDRESS: "0x1234" })).toBe("coa");
  });

  it("a verifier root holds only v2 leaves", () => {
    expect(leafVersionsFor("verifier")).toEqual([2]);
    expect(leafVersionsFor("coa")).toEqual([1, 2]);
  });
});

describe("one verifier root per UTC day", () => {
  it("allows a batch on a fresh day", () => {
    expect(canBatchVerifierDay([])).toBe(true);
  });

  it("refuses while a live root holds the day", () => {
    for (const status of ["pending", "submitted", "confirmed"]) {
      expect(canBatchVerifierDay([{ status, commitmentCount: 3 }])).toBe(false);
    }
  });

  it("refuses while a failed root still owns commitments (it will be retried for that day)", () => {
    expect(canBatchVerifierDay([{ status: "failed", commitmentCount: 2 }])).toBe(false);
  });

  it("allows a new batch once a failed root has released its commitments", () => {
    expect(canBatchVerifierDay([{ status: "failed", commitmentCount: 0 }])).toBe(true);
  });
});

describe("classifyPostRootRevert", () => {
  it("our own root already posted (earlier submission landed) counts as anchored", () => {
    expect(classifyPostRootRevert("RootAlreadyPosted", [ROOT], ROOT)).toBe("already_anchored");
    expect(classifyPostRootRevert("RootAlreadyPosted", [ROOT.toUpperCase().replace("0X", "0x")], ROOT)).toBe("already_anchored");
  });

  it("the day already holding our root counts as anchored", () => {
    expect(classifyPostRootRevert("DayAlreadyAnchored", [20798n, ROOT], ROOT)).toBe("already_anchored");
  });

  it("the day held by a different root means rebatch for another day", () => {
    expect(classifyPostRootRevert("DayAlreadyAnchored", [20798n, OTHER], ROOT)).toBe("rebatch");
  });

  it("anything else is a plain failure to retry", () => {
    expect(classifyPostRootRevert("FutureDay", [20799n, 20798n], ROOT)).toBe("failed");
    expect(classifyPostRootRevert("NotAnchor", [], ROOT)).toBe("failed");
    expect(classifyPostRootRevert(null, undefined, ROOT)).toBe("failed");
    expect(classifyPostRootRevert("RootAlreadyPosted", [OTHER], ROOT)).toBe("failed");
  });
});
