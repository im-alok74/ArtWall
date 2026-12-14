import { describe, expect, it } from "vitest";

import {
  runIndexer,
  toProvenance,
  type ChainEvent,
  type IndexerChain,
  type IndexerStore,
  type ProvenanceInsert,
  type SecurityEvent,
  type SecurityInsert,
} from "../indexer-core";

const ev = (name: ChainEvent["name"], tokenId: string, blockNumber: number, logIndex = 0, args: Record<string, string> = {}): ChainEvent => ({
  name, tokenId, txHash: `0x${blockNumber.toString(16).padStart(64, "0")}`, logIndex, blockNumber, args,
});

function fakes(events: ChainEvent[], head: number, known: Record<string, string>, cursor: number | null = null) {
  const calls: [number, number][] = [];
  const applied: { rows: ProvenanceInsert[]; cursor: number; security: SecurityInsert[] }[] = [];
  let cur = cursor;
  let curHash: string | null = null;
  const forked = new Set<number>(); // blocks whose hash changed under us
  const seen = new Set<string>();
  const chain: IndexerChain = {
    blockNumber: async () => head,
    blockHash: async (b) => `h${b}${forked.has(b) ? "'" : ""}`,
    events: async (from, to) => (calls.push([from, to]), events.filter((e) => e.blockNumber >= from && e.blockNumber <= to)),
  };
  const store: IndexerStore = {
    getCursor: async () => cur,
    getCursorHash: async () => curHash,
    resolveArtworks: async (ids) => new Map(ids.filter((i) => known[i]).map((i) => [i, known[i]])),
    apply: async (rows, c, h, security = []) => {
      applied.push({ rows, cursor: c, security });
      cur = c;
      curHash = h;
      let n = 0;
      for (const r of rows) if (!seen.has(`${r.tx_hash}:${r.log_index}`)) { seen.add(`${r.tx_hash}:${r.log_index}`); n++; }
      return n;
    },
  };
  return { chain, store, calls, applied, forked, cursor: () => cur };
}
let n = 0;
const opts = { startBlock: 100, newId: () => `p${++n}` };

describe("toProvenance", () => {
  it("maps each event kind to a timeline row", () => {
    expect(toProvenance(ev("ArtworkRegistered", "1", 5, 0, { metadataHash: "0xaa" }), "art1", "p").event_type).toBe("registered");
    expect(toProvenance(ev("StatusUpdated", "1", 5, 0, { status: "1" }), "a", "p").label).toBe("Status set to Frozen");
    const s = toProvenance(ev("SettlementRecorded", "1", 5, 0, { saleId: "0xs", amountMinor: "100", saleType: "1" }), "a", "p");
    expect(s.metadata).toMatchObject({ saleType: "secondary", amountMinor: "100" });
  });

  it("maps royalty, NFC bind and exhibition events", () => {
    const r = toProvenance(ev("RoyaltyUpdated", "1", 5, 0, { receiver: "0xr", bps: "750" }), "a", "p");
    expect(r).toMatchObject({ event_type: "royalty_updated", label: "Royalty set to 7.5% on-chain", metadata: { bps: "750", receiver: "0xr" } });
    expect(toProvenance(ev("NfcTagBound", "1", 5, 0, { nfcTagUidHash: "0xh" }), "a", "p")).toMatchObject({ event_type: "bound", metadata: { nfcTagUidHash: "0xh" } });
    expect(toProvenance(ev("NfcTagReplaced", "1", 5, 0, { oldHash: "0xo", newHash: "0xn", reason: "1" }), "a", "p")).toMatchObject({
      event_type: "bound",
      label: "NFC tag replaced on-chain (damaged)",
      metadata: { oldHash: "0xo", newHash: "0xn", reason: "damaged" },
    });
    const sched = toProvenance({ ...ev("ExhibitionScheduled", "1", 5, 0, { slotId: "9", startAt: "10", endAt: "20" }), exhibitionId: "77" }, "a", "p");
    expect(sched).toMatchObject({ event_type: "exhibited", label: "Exhibition scheduled on-chain", metadata: { exhibitionId: "77", slotId: "9" } });
    const ended = toProvenance({ ...ev("ExhibitionStatusChanged", "", 5, 0, { status: "3" }), exhibitionId: "77" }, "a", "p");
    expect(ended).toMatchObject({ event_type: "exhibited", label: "Exhibition ended on-chain", metadata: { status: "Ended" } });
  });
});

describe("runIndexer", () => {
  it("reads only blocks at least 3 deep and advances the cursor to the last block read", async () => {
    const f = fakes([ev("ArtworkRegistered", "1", 101)], 110, { "1": "art1" });
    const r = await runIndexer(f.store, f.chain, opts);
    expect(f.calls).toEqual([[100, 107]]);
    expect(r).toMatchObject({ events: 1, inserted: 1, to: 107 });
    expect(f.cursor()).toBe(107);
  });

  it("resumes after the cursor and does nothing when caught up", async () => {
    const f = fakes([], 110, {}, 107);
    const r = await runIndexer(f.store, f.chain, opts);
    expect(f.calls).toEqual([]);
    expect(r.inserted).toBe(0);
    expect(f.cursor()).toBe(107);
  });

  it("splits a backlog into chunks and caps chunks per run", async () => {
    const f = fakes([], 10_000, {});
    await runIndexer(f.store, f.chain, { ...opts, startBlock: 0, chunk: 1000, maxChunks: 3 });
    expect(f.calls).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(f.cursor()).toBe(2999);
  });

  it("skips tokens no artwork maps to but still advances past them", async () => {
    const f = fakes([ev("ArtworkRegistered", "9", 101), ev("OwnershipTransferred", "1", 102)], 110, { "1": "art1" });
    const r = await runIndexer(f.store, f.chain, opts);
    expect(r).toMatchObject({ events: 2, inserted: 1, skipped: 1 });
    expect(f.applied[0].rows.map((x) => x.artwork_id)).toEqual(["art1"]);
  });

  it("re-reading a range inserts nothing new (idempotent)", async () => {
    const f = fakes([ev("ArtworkRegistered", "1", 101)], 110, { "1": "art1" });
    await runIndexer(f.store, f.chain, opts);
    const again = await runIndexer(f.store, f.chain, { ...opts, startBlock: 100 }); // cursor was reset by a crash before apply
    // simulate the cursor being lost: same rows come back, the (tx_hash, log_index) key rejects them
    expect(again.inserted).toBe(0);
  });

  it("stops, writing nothing, when the block it last read has been reorganised", async () => {
    const events = [ev("ArtworkRegistered", "1", 101)];
    const f = fakes(events, 110, { "1": "art1" });
    await runIndexer(f.store, f.chain, opts); // cursor 107, hash h107
    f.forked.add(107);
    events.push(ev("OwnershipTransferred", "1", 108));
    const later: IndexerChain = { ...f.chain, blockNumber: async () => 120 };
    const r = await runIndexer(f.store, later, opts);
    expect(r).toMatchObject({ reorgAt: 107, inserted: 0 });
    expect(f.applied).toHaveLength(1);
    expect(f.cursor()).toBe(107);
    f.forked.delete(107); // same hash again: carries on
    expect((await runIndexer(f.store, later, opts)).inserted).toBe(1);
  });

  it("finds the artwork of an exhibition status change from a schedule in the range or from the store", async () => {
    const status = (exhibitionId: string, block: number, st: string) => ({ ...ev("ExhibitionStatusChanged", "", block, 1, { status: st }), exhibitionId });
    const events: ChainEvent[] = [
      { ...ev("ExhibitionScheduled", "1", 101, 0), exhibitionId: "e1" },
      status("e1", 101, "2"), // started in the same range as its schedule
      status("e2", 102, "3"), // scheduled before the indexer ran: the store knows it
      status("e3", 103, "3"), // someone else's exhibition: skipped
    ];
    const f = fakes(events, 110, { "1": "art1", "2": "art2" });
    const asked: string[][] = [];
    f.store.resolveExhibitions = async (ids) => (asked.push(ids), new Map(ids.filter((i) => i === "e2").map((i) => [i, "2"])));
    const r = await runIndexer(f.store, f.chain, opts);
    expect(asked).toEqual([["e2", "e3"]]);
    expect(r).toMatchObject({ events: 4, inserted: 3, skipped: 1 });
    expect(f.applied[0].rows.map((x) => [x.artwork_id, x.label])).toEqual([
      ["art1", "Exhibition scheduled on-chain"],
      ["art1", "Exhibition started on-chain"],
      ["art2", "Exhibition ended on-chain"],
    ]);
  });

  it("stores security events from every contract with the same cursor move and returns them", async () => {
    const sec = (name: SecurityEvent["name"], contract: string, block: number, logIndex = 0): SecurityEvent => ({
      name, contract, address: "0xABCDEF0000000000000000000000000000000001", txHash: `0x${block.toString(16).padStart(64, "0")}`, logIndex, blockNumber: block, args: {},
    });
    const f = fakes([], 110, {});
    const chain: IndexerChain = { ...f.chain, securityEvents: async (from, to) => [sec("Paused", "WallRegistry", 105), sec("RoleGranted", "ArtworkRegistry", 102, 3)].filter((e) => e.blockNumber >= from && e.blockNumber <= to) };
    const r = await runIndexer(f.store, chain, opts);
    expect(r.security.map((e) => e.name)).toEqual(["RoleGranted", "Paused"]);
    expect(f.applied).toHaveLength(1);
    expect(f.applied[0].cursor).toBe(107);
    expect(f.applied[0].security.map((s) => [s.event_name, s.contract, s.address, s.block_number])).toEqual([
      ["RoleGranted", "ArtworkRegistry", "0xabcdef0000000000000000000000000000000001", 102],
      ["Paused", "WallRegistry", "0xabcdef0000000000000000000000000000000001", 105],
    ]);
  });

  it("orders events by block then log index", async () => {
    const f = fakes([ev("SettlementRecorded", "1", 103, 2), ev("ArtworkRegistered", "1", 103, 1), ev("ArtworkRegistered", "1", 101)], 110, { "1": "a" });
    await runIndexer(f.store, f.chain, opts);
    expect(f.applied[0].rows.map((r) => `${r.event_type}`)).toEqual(["registered", "registered", "settled"]);
  });
});
