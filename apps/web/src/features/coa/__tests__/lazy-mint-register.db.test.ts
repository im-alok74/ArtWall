import { afterAll, describe, expect, it, vi } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { createEdition, createMintCommitment, getChainRegistrationStatus, issueCertificate, requestOnChainRegistration } from "@/features/coa/actions";
import { buildMerkleTree, verifyMerkleProof } from "@/features/coa/merkle";
import { computeLazyMintLeaf, ZERO_BYTES32 } from "@/features/coa/hash";
import { committedRegisterWrite, resolveRegisterProof } from "@/features/blockchain/lazy-mint-register";
import { NotReadyError } from "@/features/blockchain/outbox-core";
import { tokenIdFor } from "@/features/blockchain/sale-chain";
import { enqueueChainWrite, pgOutboxStore } from "@/features/blockchain/outbox-store";
import { loadTrustDimensions } from "@/features/policy/trust";

/**
 * §14 against a real database: an artwork the artist committed to is
 * registered on chain with exactly the committed values, from its anchored
 * day root, and only one commitment can exist per artwork.
 */
const WALLET = "0x2222222222222222222222222222222222222222";
const roots: string[] = [];

afterAll(async () => {
  await q(`update mint_commitments set merkle_root_id = null where merkle_root_id = any($1::text[])`, [roots]);
  await q(`delete from merkle_roots where id = any($1::text[])`, [roots]);
  await purgeTestData();
});

async function committedArtwork(artistId: string) {
  const art = await makeArtwork(artistId);
  const cert = await issueCertificate(art);
  if (!cert.ok) throw new Error(cert.error);
  const created = await createMintCommitment(art);
  if (!created.ok) throw new Error(created.error);
  return { art, commitmentId: created.data.id, leaf: created.data.leafHash };
}

describe("lazy mint registration (§14)", () => {
  it("one commitment per artwork, even with several editions", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { wallet: WALLET });
    const art = await makeArtwork(artist.id);
    actAs(artist);
    const e1 = await createEdition({ artworkId: art, editionType: "limited", totalEditions: 2 });
    if (!e1.ok) throw new Error(e1.error);
    await issueCertificate(art, e1.data);
    const first = await createMintCommitment(art);
    const second = await createMintCommitment(art);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.data.id).toBe(first.data.id);
    // The database holds the line too.
    await expect(
      q(
        `insert into mint_commitments (id, artwork_id, user_id, leaf_hash, leaf_version, token_id, metadata_hash, wallet_address)
         values ($1, $2, $3, $4, 2, $5, $4, $6)`,
        [tid("mint"), art, artist.id, `0x${"ef".repeat(32)}`, tokenIdFor(art), WALLET],
      ),
    ).rejects.toThrow(/mint_commitments_v2_artwork_uidx/);
  });

  it("registers from the anchored root with exactly the committed values, and waits until it is anchored", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { wallet: WALLET });
    actAs(artist);
    const a = await committedArtwork(artist.id);
    const b = await committedArtwork(artist.id); // a second leaf, so the proof is a real path

    const verifierEnv = { MERKLE_VERIFIER_ADDRESS: `0x${"11".repeat(20)}` };
    const query = (text: string, params: unknown[]) => q(text, params);
    const write = await committedRegisterWrite(query, a.art, verifierEnv);
    expect(write).toEqual({
      idempotencyKey: `artwork:${tokenIdFor(a.art)}`,
      kind: "artwork_register_proof",
      payload: { artworkId: a.art, tokenId: tokenIdFor(a.art), commitmentId: a.commitmentId },
    });

    // Committed but not batched yet: the write waits.
    await expect(resolveRegisterProof(write!.payload)).rejects.toBeInstanceOf(NotReadyError);

    // Batch both into one verifier root for a day, as the merkle-root cron does.
    const { root, proofs } = buildMerkleTree([a.leaf, b.leaf]);
    const rootId = tid("mr");
    roots.push(rootId);
    const day = 20_000 + Math.floor(Math.random() * 10_000);
    await q(`insert into merkle_roots (id, root_hash, leaf_count, status, anchor_target, day_index) values ($1, $2, 2, 'submitted', 'verifier', $3)`, [rootId, root, day]);
    for (const c of [a, b]) {
      await q(`update mint_commitments set status = 'committed', merkle_root_id = $2, merkle_proof = $3::jsonb where id = $1`, [
        c.commitmentId,
        rootId,
        JSON.stringify(proofs.get(c.leaf.toLowerCase() as `0x${string}`)),
      ]);
    }
    // Submitted, not confirmed: still waits.
    await expect(resolveRegisterProof(write!.payload)).rejects.toBeInstanceOf(NotReadyError);

    await q(`update merkle_roots set status = 'confirmed' where id = $1`, [rootId]);
    const resolved = await resolveRegisterProof(write!.payload);
    const [row] = await q<{ metadata_hash: string; erc2981_royalty_bps: number }>(
      `select metadata_hash, erc2981_royalty_bps from mint_commitments where id = $1`,
      [a.commitmentId],
    );
    // The registry will hold the artist's wallet, the certificate's metadata hash and the mint royalty.
    expect(resolved).toMatchObject({
      tokenId: BigInt(tokenIdFor(a.art)),
      owner: WALLET,
      royaltyReceiver: WALLET,
      metadataHash: row.metadata_hash,
      royaltyBps: Number(row.erc2981_royalty_bps),
      nfcTagUidHash: ZERO_BYTES32,
      dayIndex: BigInt(day),
    });
    const leaf = computeLazyMintLeaf({ ...resolved, tokenId: resolved.tokenId });
    expect(leaf.toLowerCase()).toBe(a.leaf.toLowerCase());
    expect(verifyMerkleProof(leaf, resolved.proof, root)).toBe(true);
    expect(resolved.proof.length).toBeGreaterThan(0);

    // The registration confirms: the commitment is redeemed, so trust sees the artwork on chain.
    expect((await loadTrustDimensions(a.art)).blockchainAnchored).toBe(false);
    await enqueueChainWrite(query, write!);
    const [ob] = await q<{ id: string }>(`select id from chain_outbox where idempotency_key = $1`, [write!.idempotencyKey]);
    try {
      const store = pgOutboxStore();
      const tx = `0x${"ab".repeat(32)}`;
      await store.markSubmitted(ob.id, tx, new Date());
      await store.markConfirmed(ob.id, new Date(), 123);
      const [c] = await q<{ status: string; mint_tx_hash: string }>(`select status, mint_tx_hash from mint_commitments where id = $1`, [a.commitmentId]);
      expect(c).toEqual({ status: "minted", mint_tx_hash: tx });
      expect((await loadTrustDimensions(a.art)).blockchainAnchored).toBe(true);
      // b was never registered: unchanged.
      const [other] = await q<{ status: string }>(`select status from mint_commitments where id = $1`, [b.commitmentId]);
      expect(other.status).toBe("committed");
    } finally {
      await q(`delete from chain_outbox where id = $1`, [ob.id]);
    }
  });

  it("without MerkleVerifier, a committed artwork registers plainly but with the committed values; others are left to the caller", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { wallet: WALLET });
    actAs(artist);
    const a = await committedArtwork(artist.id);
    const query = (text: string, params: unknown[]) => q(text, params);
    const w = await committedRegisterWrite(query, a.art, { MERKLE_VERIFIER_ADDRESS: "" });
    expect(w?.kind).toBe("artwork_register");
    expect(w?.payload).toMatchObject({ owner: WALLET, royaltyReceiver: WALLET });

    const uncommitted = await makeArtwork(artist.id);
    expect(await committedRegisterWrite(query, uncommitted, { MERKLE_VERIFIER_ADDRESS: "" })).toBeNull();
  });

  it("the artist's own request registers the work on chain (lazy-mint trigger), once", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { wallet: WALLET });
    actAs(artist);
    const art = await makeArtwork(artist.id);
    const cert = await issueCertificate(art);
    if (!cert.ok) throw new Error(cert.error);
    const key = `artwork:${tokenIdFor(art)}`;
    try {
      vi.stubEnv("CHAIN_OUTBOX_ENABLED", "false");
      expect(await requestOnChainRegistration(art)).toEqual({ ok: true, data: { status: "chain-off" } });
      vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
      vi.stubEnv("CHAIN_NFC_HASH_KEY", "k".repeat(32));
      vi.stubEnv("MERKLE_VERIFIER_ADDRESS", "");
      expect(await requestOnChainRegistration(art)).toEqual({ ok: true, data: { status: "queued" } });
      const rows = await q<{ kind: string; payload: { owner: string } }>(`select kind, payload from chain_outbox where idempotency_key = $1`, [key]);
      expect(rows).toHaveLength(1);
      expect(rows[0].kind).toBe("artwork_register");
      expect(rows[0].payload.owner.toLowerCase()).toBe(WALLET);
      expect(await requestOnChainRegistration(art)).toEqual({ ok: true, data: { status: "already-queued" } });
      // The certificate page shows the queued state.
      expect((await getChainRegistrationStatus())[art]).toBe("pending");

      // Rule 43: the request is recorded as a request; nothing says "minted" yet.
      const events = async () =>
        (await q<{ event_type: string }>(`select event_type from provenance_events where artwork_id = $1 order by created_at`, [art])).map((e) => e.event_type);
      expect(await events()).toContain("registration_requested");
      expect(await events()).not.toContain("minted");
      // The chain confirms the registration: now, and only now, provenance says "minted" (once).
      const [ob] = await q<{ id: string }>(`select id from chain_outbox where idempotency_key = $1`, [key]);
      const store = pgOutboxStore();
      await store.markSubmitted(ob.id, `0x${"cd".repeat(32)}`, new Date());
      await store.markConfirmed(ob.id, new Date(), 456);
      await store.markConfirmed(ob.id, new Date(), 456);
      expect((await events()).filter((e) => e === "minted")).toHaveLength(1);
      expect((await getChainRegistrationStatus())[art]).toBe("confirmed");

      // Someone else's work: not found.
      actAs(await makeUser());
      expect(await requestOnChainRegistration(art)).toMatchObject({ ok: false, error: "Artwork not found" });
    } finally {
      vi.unstubAllEnvs();
      await q(`delete from chain_outbox where idempotency_key = $1`, [key]);
    }
  });
});
