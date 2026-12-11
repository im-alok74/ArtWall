import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q } from "@/test/fixtures";
import { createMintCommitment, issueCertificate } from "@/features/coa/actions";
import { computeLazyMintLeaf, ZERO_BYTES32 } from "@/features/coa/hash";
import { requestRoyaltyChange, reviewRoyaltyRequest } from "@/features/royalty/actions";
import { royaltyForRegistration } from "@/features/royalty/store";
import { buildSaleChainWrites, tokenIdFor } from "@/features/blockchain/sale-chain";

/** 0110 against a real database: rate changes within 10% apply (Bible §A2), receiver changes wait for a Blockchain Admin. */
afterAll(purgeTestData);

const WALLET = "0x00000000000000000000000000000000000000e5";
const query = (text: string, params: unknown[]) => q(text, params);

describe("royalty approval (0110)", () => {
  it("a new receiver waits; only a Blockchain Admin can approve it; the next registration uses it", async () => {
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

  it("someone else's artwork is not found; a rejected receiver change changes nothing", async () => {
    const owner = await makeUser("artist");
    const art = await makeArtwork(owner.id);
    actAs(await makeUser("artist"));
    expect(await requestRoyaltyChange({ artworkId: art, royaltyBps: 500, reason: "mine?" })).toMatchObject({ ok: false, error: "Artwork not found" });

    actAs(owner);
    const asked = await requestRoyaltyChange({ artworkId: art, royaltyBps: 900, receiverAddress: WALLET, reason: "pay my gallery" });
    if (!asked.ok) throw new Error(asked.error);
    expect(asked.data.status).toBe("pending");
    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");
    actAs(chainAdmin);
    expect((await reviewRoyaltyRequest({ id: asked.data.id, decision: "reject", note: "no reason given" })).ok).toBe(true);
    expect(await royaltyForRegistration(query, art, 400)).toEqual({ royaltyBps: 400, receiverAddress: null });

    // After a decision the artist can change it again.
    actAs(owner);
    expect((await requestRoyaltyChange({ artworkId: art, royaltyBps: 600, reason: "compromise" })).ok).toBe(true);
  });

  it("an artist's rate change within 10% applies at once and keeps the approved receiver; an admin's change applies at once", async () => {
    const artist = await makeUser("artist");
    const art = await makeArtwork(artist.id);
    actAs(artist);

    const first = await requestRoyaltyChange({ artworkId: art, royaltyBps: 1000, reason: "the cap" });
    if (!first.ok) throw new Error(first.error);
    expect(first.data.status).toBe("approved");
    expect(await royaltyForRegistration(query, art, 400)).toEqual({ royaltyBps: 1000, receiverAddress: null });

    // A Blockchain Admin sets a receiver: applied at once, by them.
    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");
    actAs(chainAdmin);
    const set = await requestRoyaltyChange({ artworkId: art, royaltyBps: 800, receiverAddress: WALLET, reason: "artist asked by email" });
    if (!set.ok) throw new Error(set.error);
    expect(set.data.status).toBe("approved");
    const [row] = await q<{ reviewed_by: string }>(`select reviewed_by from artwork_royalty_requests where id = $1`, [set.data.id]);
    expect(row.reviewed_by).toBe(chainAdmin.id);

    // The artist lowers the rate without naming a wallet: the approved receiver stays.
    actAs(artist);
    const lower = await requestRoyaltyChange({ artworkId: art, royaltyBps: 250, reason: "lower" });
    if (!lower.ok) throw new Error(lower.error);
    expect(lower.data.status).toBe("approved");
    expect(await royaltyForRegistration(query, art, 400)).toEqual({ royaltyBps: 250, receiverAddress: WALLET });

    // Naming the same wallet again is not a receiver change either.
    const same = await requestRoyaltyChange({ artworkId: art, royaltyBps: 300, receiverAddress: WALLET.toUpperCase().replace("0X", "0x"), reason: "same wallet" });
    expect(same).toMatchObject({ ok: true, data: { status: "approved" } });

    const audit = await q<{ action: string }>(`select action from pw_audit_log where subject_id = $1 and action like 'royalty.%' order by id`, [art]);
    expect(audit.map((a) => a.action)).toEqual(["royalty.auto_approved", "royalty.set_by_admin", "royalty.auto_approved", "royalty.auto_approved"]);
  });

  it("a mint commitment is built from the approved royalty and receiver, not the policy rate", async () => {
    const ARTIST_WALLET = "0x00000000000000000000000000000000000000a7";
    const artist = await makeUser("artist");
    await makeProfile(artist.id, { wallet: ARTIST_WALLET });
    const chainAdmin = await makeUser("admin");
    await grantTestAdminRole(chainAdmin.id, "blockchain_admin");

    // Rate only: the receiver stays the artist's wallet.
    const art1 = await makeArtwork(artist.id);
    actAs(artist);
    expect((await requestRoyaltyChange({ artworkId: art1, royaltyBps: 900, reason: "rate" })).ok).toBe(true);
    if (!(await issueCertificate(art1)).ok) throw new Error("certificate");
    const c1 = await createMintCommitment(art1);
    if (!c1.ok) throw new Error(c1.error);
    const [row1] = await q<{ erc2981_royalty_bps: number; royalty_receiver: string; leaf_hash: string; token_id: string; metadata_hash: string }>(
      `select erc2981_royalty_bps, royalty_receiver, leaf_hash, token_id, metadata_hash from mint_commitments where id = $1`, [c1.data.id]);
    expect(row1).toMatchObject({ erc2981_royalty_bps: 900, royalty_receiver: ARTIST_WALLET });
    expect(row1.leaf_hash).toBe(computeLazyMintLeaf({
      tokenId: row1.token_id, owner: ARTIST_WALLET, metadataHash: row1.metadata_hash, nfcTagUidHash: ZERO_BYTES32, royaltyReceiver: ARTIST_WALLET, royaltyBps: 900,
    }));

    // An admin-set receiver goes into the leaf.
    const art2 = await makeArtwork(artist.id);
    actAs(chainAdmin);
    expect((await requestRoyaltyChange({ artworkId: art2, royaltyBps: 500, receiverAddress: WALLET, reason: "gallery" })).ok).toBe(true);
    actAs(artist);
    if (!(await issueCertificate(art2)).ok) throw new Error("certificate");
    const c2 = await createMintCommitment(art2);
    if (!c2.ok) throw new Error(c2.error);
    const [row2] = await q<{ erc2981_royalty_bps: number; royalty_receiver: string }>(
      `select erc2981_royalty_bps, royalty_receiver from mint_commitments where id = $1`, [c2.data.id]);
    expect(row2).toEqual({ erc2981_royalty_bps: 500, royalty_receiver: WALLET });
  });
});
