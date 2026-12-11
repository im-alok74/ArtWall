import { afterAll, describe, expect, it, vi } from "vitest";
import { createPublicClient, http, parseAbi } from "viem";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { bindTagToArtwork, createTag } from "@/features/art-tags/actions";
import { outboxChainConfig, viemOutboxChain } from "@/features/blockchain/outbox-chain";
import { runOutbox } from "@/features/blockchain/outbox-core";
import { pgOutboxStore } from "@/features/blockchain/outbox-store";
import { buildNfcBindWrite, tokenIdFor } from "@/features/blockchain/sale-chain";

/**
 * Binding an NFC tag queues the artwork's registration and the tag commitment.
 * With a local anvil configured (same env as indexer.db.test) it also drives the
 * outbox and reads the tag hash back from the real registry.
 */
const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL ?? "";
const cfg = rpcUrl.startsWith("http://127.0.0.1") ? outboxChainConfig() : null;
const made: string[] = [];
const queued = (artworkId: string) =>
  q<{ kind: string; status: string }>(`select kind, status from chain_outbox where idempotency_key = any($1) order by kind`, [
    [`artwork:${tokenIdFor(artworkId)}`, `nfc:${tokenIdFor(artworkId)}`],
  ]);
const hexUid = () => Buffer.from(tid("uid")).toString("hex");

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const a of made) await q(`delete from chain_outbox where idempotency_key = any($1)`, [[`artwork:${tokenIdFor(a)}`, `nfc:${tokenIdFor(a)}`]]);
  await purgeTestData();
});

async function setup() {
  const user = await makeUser("artist");
  const artworkId = await makeArtwork(user.id);
  made.push(artworkId);
  actAs(user);
  return artworkId;
}

describe("NFC bind -> chain outbox", () => {
  it("queues nothing while the outbox is off, and nothing for a QR tag", async () => {
    const artworkId = await setup();
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "false");
    expect((await createTag({ tagType: "nfc", tagUid: hexUid(), artworkId })).ok).toBe(true);
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
    expect((await createTag({ tagType: "qr", tagUid: tid("qr"), artworkId })).ok).toBe(true);
    expect(await queued(artworkId)).toEqual([]);
  });

  it("queues register + bind when an NFC tag is created already bound", async () => {
    const artworkId = await setup();
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
    expect((await createTag({ tagType: "nfc", tagUid: hexUid(), artworkId })).ok).toBe(true);
    expect((await queued(artworkId)).map((r) => r.kind)).toEqual(["artwork_register", "nfc_bind"]);
  });

  it("queues them once when a provisioned tag is bound later, even if bound twice", async () => {
    const artworkId = await setup();
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
    const uid = hexUid();
    const created = await createTag({ tagType: "nfc", tagUid: uid });
    if (!created.ok) throw new Error("createTag failed");
    expect(await queued(artworkId)).toEqual([]);
    expect((await bindTagToArtwork(created.data, artworkId)).ok).toBe(true);
    expect((await bindTagToArtwork(created.data, artworkId)).ok).toBe(true);
    expect((await queued(artworkId)).map((r) => r.kind)).toEqual(["artwork_register", "nfc_bind"]);

    if (!cfg) return;
    const chain = await viemOutboxChain(cfg);
    const rpc = (method: string, params: unknown[]) =>
      fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    for (let i = 0; i < 4; i++) {
      await runOutbox(pgOutboxStore(), chain, new Date(Date.now() + i * 10 * 60_000));
      await rpc("anvil_mine", ["0x4"]);
      await new Promise((res) => setTimeout(res, 4_500));
    }
    expect((await queued(artworkId)).map((r) => r.status)).toEqual(["confirmed", "confirmed"]);
    const bound = await createPublicClient({ transport: http(rpcUrl) }).readContract({
      address: cfg.addresses.artworkRegistry,
      abi: parseAbi(["function artworkByNfcTagHash(bytes32) view returns (uint256)"]),
      functionName: "artworkByNfcTagHash",
      args: [(buildNfcBindWrite(artworkId, uid).payload as { nfcTagUidHash: `0x${string}` }).nfcTagUidHash],
    });
    expect(bound.toString()).toBe(tokenIdFor(artworkId));
  });
});
