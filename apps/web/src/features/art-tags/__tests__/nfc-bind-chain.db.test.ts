import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPublicClient, http, parseAbi } from "viem";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { bindTagToArtwork, createTag, unbindTag } from "@/features/art-tags/actions";
import { outboxChainConfig, viemOutboxChain } from "@/features/blockchain/outbox-chain";
import { runOutbox } from "@/features/blockchain/outbox-core";
import { pgOutboxStore } from "@/features/blockchain/outbox-store";
import { nfcUidCommitment, tokenIdFor } from "@/features/blockchain/sale-chain";

/**
 * Binding an NFC tag queues the artwork's registration and the tag commitment.
 * With a local anvil configured (same env as indexer.db.test) it also drives the
 * outbox and reads the tag hash back from the real registry.
 */
const KEY = "test-nfc-hash-key-at-least-32-characters";
const rpcUrl = process.env.BASE_SEPOLIA_RPC_URL ?? "";
const cfg = rpcUrl.startsWith("http://127.0.0.1") ? outboxChainConfig() : null;
const made: string[] = [];
const hexUid = () => `04${randomBytes(6).toString("hex")}`;
const mine = (artworkId: string) => [`artwork:${tokenIdFor(artworkId)}`, `nfc:${tokenIdFor(artworkId)}:%`];
const queued = (artworkId: string) =>
  q<{ kind: string; status: string; idempotency_key: string; last_error: string | null }>(
    `select kind, status, idempotency_key, last_error from chain_outbox where idempotency_key = $1 or idempotency_key like $2 order by kind, created_at`,
    mine(artworkId),
  );
const movedAlerts = (artworkId: string) =>
  q<{ n: number }>(`select count(*)::int as n from pw_notifications where dedupe_key like $1`, [`chain.nfc-moved-tag:nfc:${tokenIdFor(artworkId)}:%`]).then((r) => r[0].n);
const alerts = (artworkId: string) =>
  q<{ n: number }>(`select count(*)::int as n from pw_notifications where dedupe_key like $1`, [`chain.nfc-second-tag:nfc:${tokenIdFor(artworkId)}:%`]).then((r) => r[0].n);

beforeEach(() => {
  vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
  vi.stubEnv("CHAIN_NFC_HASH_KEY", KEY);
  vi.stubEnv("ADMIN_EMAILS", "betest-nfc-admin@example.com");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const a of made) {
    await q(`delete from chain_outbox where idempotency_key = $1 or idempotency_key like $2`, mine(a));
    await q(`delete from pw_notifications where dedupe_key like $1 or dedupe_key like $2`, [
      `chain.nfc-second-tag:nfc:${tokenIdFor(a)}:%`,
      `chain.nfc-moved-tag:nfc:${tokenIdFor(a)}:%`,
    ]);
  }
  await purgeTestData();
});

async function setup() {
  const user = await makeUser("artist");
  const artworkId = await makeArtwork(user.id);
  made.push(artworkId);
  actAs(user);
  return artworkId;
}

async function newTag(input: Parameters<typeof createTag>[0]) {
  const created = await createTag(input);
  if (!created.ok) throw new Error(created.error);
  return created.data;
}

/** Run the worker until the rows settle (anvil mines on demand; `now` jumps past retry backoff). */
async function drain() {
  const chain = await viemOutboxChain(cfg!);
  const rpc = () =>
    fetch(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "anvil_mine", params: ["0x4"] }) });
  for (let i = 0; i < 3; i++) {
    await runOutbox(pgOutboxStore(), chain, new Date(Date.now() + (i + 1) * 3_600_000));
    await rpc();
    await new Promise((res) => setTimeout(res, 4_500)); // viem caches the block number for 4s
  }
}

describe("NFC bind -> chain outbox", () => {
  it("queues nothing while the outbox is off, and nothing for a QR tag", async () => {
    const artworkId = await setup();
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "false");
    await newTag({ tagType: "nfc", tagUid: hexUid(), artworkId });
    vi.stubEnv("CHAIN_OUTBOX_ENABLED", "true");
    await newTag({ tagType: "qr", tagUid: tid("qr"), artworkId });
    expect(await queued(artworkId)).toEqual([]);
  });

  it("refuses an NFC bind, queuing nothing, while the outbox is on but the hash key is missing; QR still binds", async () => {
    const artworkId = await setup();
    vi.stubEnv("CHAIN_NFC_HASH_KEY", "");
    const tag = await newTag({ tagType: "nfc", tagUid: hexUid() }); // provisioning, no artwork: allowed
    expect(await bindTagToArtwork(tag, artworkId)).toMatchObject({ ok: false, error: expect.stringMatching(/can't be bound right now/) });
    expect(await createTag({ tagType: "nfc", tagUid: hexUid(), artworkId })).toMatchObject({ ok: false, error: expect.stringMatching(/can't be bound right now/) });
    expect(await q(`select artwork_id from art_tags where id = $1`, [tag])).toEqual([{ artwork_id: null }]);
    expect((await createTag({ tagType: "qr", tagUid: tid("qr"), artworkId })).ok).toBe(true);
    expect(await queued(artworkId)).toEqual([]);
  });

  it("stores one spelling of the UID and rejects anything that is not 7 bytes", async () => {
    const artworkId = await setup();
    const uid = hexUid();
    const spelled = uid.toUpperCase().match(/../g)!.join(":");
    const id = await newTag({ tagType: "nfc", tagUid: spelled, artworkId });
    expect(await q(`select tag_uid from art_tags where id = $1`, [id])).toEqual([{ tag_uid: uid }]);
    expect((await createTag({ tagType: "nfc", tagUid: uid })).ok).toBe(false); // same chip, other spelling
    expect((await createTag({ tagType: "nfc", tagUid: "04a1b2c3d4" })).ok).toBe(false);
    expect((await createTag({ tagType: "nfc", tagUid: `${uid}ab` })).ok).toBe(false);
  });

  it("queues register + bind once, even if bound twice", async () => {
    const artworkId = await setup();
    const tag = await newTag({ tagType: "nfc", tagUid: hexUid() });
    expect(await queued(artworkId)).toEqual([]);
    expect((await bindTagToArtwork(tag, artworkId)).ok).toBe(true);
    expect((await bindTagToArtwork(tag, artworkId)).ok).toBe(true);
    expect((await queued(artworkId)).map((r) => r.kind)).toEqual(["artwork_register", "nfc_bind"]);
    expect(await alerts(artworkId)).toBe(0);
  });

  it("bind A, unbind, bind B: B gets its own row and an admin alert; on chain A stays and B is not confirmed", async () => {
    const artworkId = await setup();
    const [uidA, uidB] = [hexUid(), hexUid()];
    const a = await newTag({ tagType: "nfc", tagUid: uidA, artworkId });
    expect((await unbindTag(a)).ok).toBe(true);
    const b = await newTag({ tagType: "nfc", tagUid: uidB });
    expect((await bindTagToArtwork(b, artworkId)).ok).toBe(true);

    const binds = (await queued(artworkId)).filter((r) => r.kind === "nfc_bind");
    expect(binds.map((r) => r.idempotency_key.split(":")[2])).toEqual([nfcUidCommitment(uidA, KEY), nfcUidCommitment(uidB, KEY)]);
    expect(await alerts(artworkId)).toBe(1);

    if (!cfg) return;
    await drain();
    const [rowA, rowB] = (await queued(artworkId)).filter((r) => r.kind === "nfc_bind");
    expect(rowA.status).toBe("confirmed");
    expect(rowB.status).not.toBe("confirmed");
    expect(rowB.last_error).toContain("TagAlreadySet");
    const read = (uid: string) =>
      createPublicClient({ transport: http(rpcUrl) }).readContract({
        address: cfg.addresses.artworkRegistry,
        abi: parseAbi(["function artworkByNfcTagHash(bytes32) view returns (uint256)"]),
        functionName: "artworkByNfcTagHash",
        args: [nfcUidCommitment(uid, KEY)],
      });
    expect((await read(uidA)).toString()).toBe(tokenIdFor(artworkId));
    expect(await read(uidB)).toBe(0n);

    // Lost receipt: the same bind is submitted again. The chain says "already set" with this hash, so it is done, not dead.
    await q(`update chain_outbox set status = 'pending', tx_hash = null, submitted_at = null, claimed_at = null, next_attempt_at = now() where idempotency_key = $1`, [rowA.idempotency_key]);
    await drain();
    expect((await queued(artworkId)).find((r) => r.idempotency_key === rowA.idempotency_key)?.status).toBe("confirmed");
  }, 120_000);

  it("a chip moved to another artwork alerts the admins (the chain never moves a chip)", async () => {
    const user = await makeUser("artist");
    const first = await makeArtwork(user.id);
    const second = await makeArtwork(user.id);
    made.push(first, second);
    actAs(user);
    const tag = await newTag({ tagType: "nfc", tagUid: hexUid(), artworkId: first });
    expect((await unbindTag(tag)).ok).toBe(true);
    expect((await bindTagToArtwork(tag, second)).ok).toBe(true);
    expect(await movedAlerts(second)).toBe(1);
    expect(await alerts(second)).toBe(0); // not a second chip for the second artwork
    expect((await queued(second)).map((r) => r.kind)).toEqual(["artwork_register", "nfc_bind"]);
  });
});
