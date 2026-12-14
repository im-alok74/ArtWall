import { afterAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";

import { getSql } from "@/lib/db";
import { pgIndexerStore } from "@/features/blockchain/indexer-store";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

/**
 * The Postgres side of the indexer (0112) without a chain: tokens registered by
 * the §14 proof path and exhibitions the app scheduled resolve to artworks, and
 * apply stores provenance and security rows once, with the cursor, in one statement.
 */
describe("indexer store (0112)", () => {
  const sql = getSql();
  const cursor = tid("cursor");
  const keys: string[] = [];
  const tx = () => `0x${randomBytes(32).toString("hex")}`;
  const txs: string[] = [];

  afterAll(async () => {
    await q(`delete from chain_outbox where idempotency_key = any($1::text[])`, [keys]);
    await q(`delete from chain_security_events where tx_hash = any($1::text[])`, [txs]);
    await q(`delete from chain_index_cursor where name = $1`, [cursor]);
    await purgeTestData();
  });

  it("resolves proof-registered tokens and app-scheduled exhibitions", async () => {
    const user = await makeUser("artist");
    const artworkId = await makeArtwork(user.id);
    const tokenId = `9${Date.now()}${randomBytes(2).readUInt16BE(0)}`;
    const exhibitionId = `7${Date.now()}`;
    const regKey = `artwork:${tokenId}`;
    const exKey = `${tid("ex")}:schedule`;
    keys.push(regKey, exKey);
    await q(`insert into chain_outbox (id, idempotency_key, kind, payload) values ($1, $2, 'artwork_register_proof', $3)`, [
      tid("ob"), regKey, JSON.stringify({ artworkId, tokenId, commitmentId: "c1" }),
    ]);
    await q(`insert into chain_outbox (id, idempotency_key, kind, payload) values ($1, $2, 'exhibition_schedule', $3)`, [
      tid("ob"), exKey, JSON.stringify({ exhibitionId, artworkTokenId: tokenId, slotId: "1", startAt: "1", endAt: "2", bookingId: "b" }),
    ]);

    const store = pgIndexerStore(cursor);
    expect(await store.resolveArtworks([tokenId, "123"])).toEqual(new Map([[tokenId, artworkId]]));
    expect(await store.resolveExhibitions!([exhibitionId, "456"])).toEqual(new Map([[exhibitionId, tokenId]]));

    const royaltyTx = tx();
    const secTx = tx();
    txs.push(secTx);
    const rows = [
      { id: tid("prov"), artwork_id: artworkId, event_type: "royalty_updated", label: "Royalty set to 5% on-chain", metadata: { bps: "500" }, tx_hash: royaltyTx, log_index: 0 },
    ];
    const security = [
      { id: tid("sec"), contract: "ArtworkRegistry", address: "0x1111111111111111111111111111111111111111", event_name: "RoleGranted", args: { role: "0x00" }, tx_hash: secTx, log_index: 1, block_number: 50 },
    ];
    expect(await store.apply(rows, 50, "0xhash50", security)).toBe(1);
    // Same range again (new ids, same logs): nothing new, cursor unchanged.
    expect(await store.apply(rows.map((r) => ({ ...r, id: tid("prov") })), 50, "0xhash50", security.map((s) => ({ ...s, id: tid("sec") })))).toBe(0);

    expect(await store.getCursor()).toBe(50);
    expect(await store.getCursorHash()).toBe("0xhash50");
    const sec = await sql.query(`select contract, event_name, block_number::int as block from chain_security_events where tx_hash = $1`, [secTx]);
    expect(sec).toEqual([{ contract: "ArtworkRegistry", event_name: "RoleGranted", block: 50 }]);
    const prov = await sql.query(`select event_type from provenance_events where tx_hash = $1`, [royaltyTx]);
    expect(prov).toEqual([{ event_type: "royalty_updated" }]);
  });

  it("an indexed registration redeems the artwork's v2 commitment, even when the outbox had no tx hash", async () => {
    const user = await makeUser("artist");
    const artworkId = await makeArtwork(user.id);
    const commitmentId = tid("mint");
    await q(
      `insert into mint_commitments (id, artwork_id, user_id, leaf_hash, status, leaf_version, token_id, metadata_hash, wallet_address)
       values ($1, $2, $3, $4, 'committed', 2, '42', $5, '0x00000000000000000000000000000000000000a1')`,
      [commitmentId, artworkId, user.id, `0x${randomBytes(32).toString("hex")}`, `0x${randomBytes(32).toString("hex")}`],
    );
    const regTx = tx();
    const store = pgIndexerStore(cursor);
    const rows = [{ id: tid("prov"), artwork_id: artworkId, event_type: "registered", label: "Registered on-chain", metadata: {}, tx_hash: regTx, log_index: 0 }];
    expect(await store.apply(rows, 60, "0xhash60")).toBe(1);
    expect(await q(`select status, mint_tx_hash from mint_commitments where id = $1`, [commitmentId])).toEqual([{ status: "minted", mint_tx_hash: regTx }]);
  });

  it("knows the Merkle roots the app posted, case-insensitively, and no others", async () => {
    const rootId = tid("mr");
    const root = `0x${randomBytes(32).toString("hex")}`;
    await q(`insert into merkle_roots (id, root_hash, leaf_count, status) values ($1, $2, 1, 'confirmed')`, [rootId, root]);
    try {
      const other = `0x${randomBytes(32).toString("hex")}`;
      const known = await pgIndexerStore(cursor).knownRoots!([root.toUpperCase().replace("0X", "0x"), other]);
      expect([...known]).toEqual([root.toLowerCase()]);
    } finally {
      await q(`delete from merkle_roots where id = $1`, [rootId]);
    }
  });
});
