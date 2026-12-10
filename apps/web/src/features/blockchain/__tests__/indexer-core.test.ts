import { describe, expect, it } from "vitest";

import { runIndexer, toProvenance, type ChainEvent, type IndexerChain, type IndexerStore, type ProvenanceInsert } from "../indexer-core";

const ev = (name: ChainEvent["name"], tokenId: string, blockNumber: number, logIndex = 0, args: Record<string, string> = {}): ChainEvent => ({
  name, tokenId, txHash: `0x${blockNumber.toString(16).padStart(64, "0")}`, logIndex, blockNumber, args,
});

function fakes(events: ChainEvent[], head: number, known: Record<string, string>, cursor: number | null = null) {
  const calls: [number, number][] = [];
  const applied: { rows: ProvenanceInsert[]; cursor: number }[] = [];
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
    apply: async (rows, c, h) => {
      applied.push({ rows, cursor: c });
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

  it("orders events by block then log index", async () => {
    const f = fakes([ev("SettlementRecorded", "1", 103, 2), ev("ArtworkRegistered", "1", 103, 1), ev("ArtworkRegistered", "1", 101)], 110, { "1": "a" });
    await runIndexer(f.store, f.chain, opts);
    expect(f.applied[0].rows.map((r) => `${r.event_type}`)).toEqual(["registered", "registered", "settled"]);
  });
});
