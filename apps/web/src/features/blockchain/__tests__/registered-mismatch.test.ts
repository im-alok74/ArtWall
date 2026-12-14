import { describe, expect, it } from "vitest";

import { registeredMismatch } from "../lazy-mint-register";

const A = "0x00000000000000000000000000000000000000Aa";
const B = "0x00000000000000000000000000000000000000bB";
const H1 = `0x${"11".repeat(32)}`;
const H2 = `0x${"22".repeat(32)}`;
const expected = { owner: A, metadataHash: H1, royaltyReceiver: A, royaltyBps: 400 };

describe("registeredMismatch (lazy mint sold first)", () => {
  it("is null when the token on chain matches the commitment, ignoring address case", () => {
    expect(registeredMismatch("c1", expected, { firstOwner: A.toLowerCase(), firstMetadataHash: H1, royaltyReceiver: A, royaltyBps: 400 })).toBeNull();
  });

  it("names each difference: first owner, first metadata and royalty", () => {
    const m = registeredMismatch("c1", expected, { firstOwner: B, firstMetadataHash: H2, royaltyReceiver: B, royaltyBps: 250 });
    expect(m).toContain("mint commitment c1");
    expect(m).toContain(`registered to ${B}`);
    expect(m).toContain(`metadata ${H2}`);
    expect(m).toContain("royalty 250 bps");
  });
});
