import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, purgeTestData, q } from "@/test/fixtures";
import { requestRoyaltyChange, reviewRoyaltyRequest } from "@/features/royalty/actions";
import { royaltyForRegistration } from "@/features/royalty/store";
import { buildSaleChainWrites, tokenIdFor } from "@/features/blockchain/sale-chain";

/** 0101 against a real database: an artist asks, a Blockchain Admin decides, registration uses it. */
afterAll(purgeTestData);

const WALLET = "0x00000000000000000000000000000000000000e5";
const query = (text: string, params: unknown[]) => q(text, params);

describe("royalty approval (0101)", () => {
  it("artist asks; only a Blockchain Admin can approve; the next registration uses it", async () => {
    const artist = await makeUser("artist");
    const art = await makeArtwork(artist.id);
    actAs(artist);

    expect((await requestRoyaltyChange({ artworkId: art, royaltyBps: 1001, reason: "x" })).ok).toBe(false); // above the 10% cap
    const asked = await requestRoyaltyChange({ artworkId: art, royaltyBps: 750, receiverAddress: WALLET, reason: "Gallery contract" });
    if (!asked.ok) throw new Error(asked.error);
    // One open request at a time.
    expect(await requestRoyaltyChange({ artworkId: art, royaltyBps: 800, reason: "again" })).toMatchObject({ ok: false });
    // Not approved yet: registration still uses the default.
    expect(await royaltyForRegistration(query, art, 400)).toEqual({ royaltyBps: 400, receiverAddress: null });

    // The artist cannot approve their own request, nor can an admin without the Blockchain Admin role.
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "approve" })).ok).toBe(false);
    const plainAdmin = await makeUser("admin");
    actAs(plainAdmin);
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "approve" })).ok).toBe(false);

    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");
    actAs(chainAdmin);
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "approve", note: "matches contract" })).ok).toBe(true);
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "reject" })).ok).toBe(false); // already decided

    const royalty = await royaltyForRegistration(query, art, 400);
    expect(royalty).toEqual({ royaltyBps: 750, receiverAddress: WALLET });
    const [register] = buildSaleChainWrites(
      { orderItemId: "oi", artworkId: art, sellerId: artist.id, title: "t", unitPricePaise: 1000, platformFeePaise: 100, curatorFeePaise: 0 },
      royalty.royaltyBps,
      royalty.receiverAddress,
    );
    expect(register.idempotencyKey).toBe(`artwork:${tokenIdFor(art)}`);
    expect(register.payload).toMatchObject({ royaltyBps: 750, royaltyReceiver: WALLET });

    const audit = await q<{ action: string }>(`select action from pw_audit_log where subject_id = $1 and action like 'royalty.%' order by id`, [art]);
    expect(audit.map((a) => a.action)).toEqual(["royalty.requested", "royalty.approved"]);
  });

  it("someone else's artwork is not found; a rejection changes nothing", async () => {
    const owner = await makeUser("artist");
    const art = await makeArtwork(owner.id);
    actAs(await makeUser("artist"));
    expect(await requestRoyaltyChange({ artworkId: art, royaltyBps: 500, reason: "mine?" })).toMatchObject({ ok: false, error: "Artwork not found" });

    actAs(owner);
    const asked = await requestRoyaltyChange({ artworkId: art, royaltyBps: 900, reason: "higher" });
    if (!asked.ok) throw new Error(asked.error);
    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");
    actAs(chainAdmin);
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "reject", note: "no reason given" })).ok).toBe(true);
    expect(await royaltyForRegistration(query, art, 400)).toEqual({ royaltyBps: 400, receiverAddress: null });

    // After a decision the artist can ask again.
    actAs(owner);
    expect((await requestRoyaltyChange({ artworkId: art, royaltyBps: 600, reason: "compromise" })).ok).toBe(true);
  });
});
