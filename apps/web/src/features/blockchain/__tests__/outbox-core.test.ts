import { describe, expect, it } from "vitest";

import {
  AlreadyAppliedError,
  DailyCapReachedError,
  nextUtcMidnight,
  backoffMs,
  runOutbox,
  type OutboxChain,
  type OutboxRow,
  type OutboxStore,
  type Receipt,
} from "@/features/blockchain/outbox-core";

/** In-memory store with the same claim/stale semantics as the SQL one. */
class MemStore implements OutboxStore {
  rows = new Map<string, OutboxRow & { nextAttemptAt: Date; claimedAt: Date | null; error?: string; block?: number | null }>();
  add(id: string, over: Partial<OutboxRow> = {}) {
    this.rows.set(id, {
      id, idempotencyKey: id, kind: "settlement", payload: {}, status: "pending", attempts: 0,
      txHash: null, submittedAt: null, nextAttemptAt: new Date(0), claimedAt: null, ...over,
    });
  }
  get(id: string) { return this.rows.get(id)!; }
  async claimDue(now: Date, limit: number) {
    const out = [...this.rows.values()].filter((r) => r.status === "pending" && r.nextAttemptAt <= now).slice(0, limit);
    out.forEach((r) => (r.claimedAt = now));
    return out;
  }
  async listSubmitted(limit: number) { return [...this.rows.values()].filter((r) => r.status === "submitted").slice(0, limit); }
  async markSubmitted(id: string, tx: string, now: Date) { Object.assign(this.get(id), { status: "submitted", txHash: tx, submittedAt: now }); }
  async markConfirmed(id: string, _n: Date, block: number | null) { Object.assign(this.get(id), { status: "confirmed", block }); }
  async markRetry(id: string, attempts: number, next: Date, error: string) { Object.assign(this.get(id), { status: "pending", attempts, nextAttemptAt: next, error }); }
  async markDead(id: string, attempts: number, error: string) { Object.assign(this.get(id), { status: "dead", attempts, error }); }
}

function chain(over: Partial<OutboxChain> & { receipts?: Record<string, Receipt | null> } = {}): OutboxChain {
  return {
    submit: over.submit ?? (async (row) => `0xtx-${row.id}`),
    receipt: over.receipt ?? (async (h) => over.receipts?.[h] ?? null),
    blockNumber: over.blockNumber ?? (async () => 100),
  };
}

const T0 = new Date("2026-12-08T10:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

describe("outbox happy path", () => {
  it("submits, waits for confirmation depth, then confirms", async () => {
    const s = new MemStore();
    s.add("a");
    const c = chain({ receipts: { "0xtx-a": { status: "success", blockNumber: 99 } } });

    expect((await runOutbox(s, c, T0)).submitted).toBe(1);
    expect(s.get("a").status).toBe("submitted"); // depth 1 < 3

    const shallow = chain({ blockNumber: async () => 101, receipts: { "0xtx-a": { status: "success", blockNumber: 99 } } });
    await runOutbox(s, shallow, later(1000));
    expect(s.get("a").status).toBe("submitted"); // depth 2 < 3

    const deep = chain({ blockNumber: async () => 102, receipts: { "0xtx-a": { status: "success", blockNumber: 99 } } });
    expect((await runOutbox(s, deep, later(2000))).confirmed).toBe(1);
    expect(s.get("a").status).toBe("confirmed");
    expect(s.get("a").block).toBe(99);
  });
});

describe("failures lose nothing", () => {
  it("RPC down: retries with backoff, then dead-letters at max attempts", async () => {
    const s = new MemStore();
    s.add("a");
    const down = chain({ submit: async () => { throw new Error("rpc unreachable"); } });

    let now = T0;
    for (let i = 1; i < 3; i++) {
      await runOutbox(s, down, now, { maxAttempts: 3 });
      expect(s.get("a").status).toBe("pending");
      expect(s.get("a").attempts).toBe(i);
      expect(s.get("a").nextAttemptAt.getTime()).toBe(now.getTime() + backoffMs(i));
      now = new Date(s.get("a").nextAttemptAt.getTime());
    }
    const res = await runOutbox(s, down, now, { maxAttempts: 3 });
    expect(res.dead).toBe(1);
    expect(s.get("a").status).toBe("dead");
    expect(s.get("a").error).toContain("rpc unreachable");
  });

  it("not due yet: a backing-off row is left alone", async () => {
    const s = new MemStore();
    s.add("a", { attempts: 2, } );
    s.get("a").nextAttemptAt = later(60_000);
    const res = await runOutbox(s, chain(), T0);
    expect(res.submitted).toBe(0);
    expect(s.get("a").status).toBe("pending");
  });

  it("worker killed after broadcast, before markSubmitted: re-run hits AlreadyApplied and confirms, no duplicate", async () => {
    const s = new MemStore();
    s.add("a");
    // First run: the chain accepted the tx but the process died before the DB update.
    await s.claimDue(T0, 10); // claimed, never marked
    // Second run (after restart): contract says the id exists.
    const applied = chain({ submit: async () => { throw new AlreadyAppliedError(); } });
    const res = await runOutbox(s, applied, later(1000));
    expect(res.confirmed).toBe(1);
    expect(s.get("a").status).toBe("confirmed");
  });

  it("an already-applied write that differs on chain is confirmed and reported", async () => {
    const s = new MemStore();
    s.add("a");
    const c = chain({ submit: async () => { throw new AlreadyAppliedError(undefined, "registered to 0xb, commitment says 0xa"); } });
    const res = await runOutbox(s, c, later(1000));
    expect(res.confirmed).toBe(1);
    expect(s.get("a").status).toBe("confirmed");
    expect(res.mismatches).toEqual([{ key: s.get("a").idempotencyKey, message: "registered to 0xb, commitment says 0xa" }]);
  });

  it("reverted tx is dead-lettered, not retried forever", async () => {
    const s = new MemStore();
    s.add("a", { status: "submitted", txHash: "0xbad", submittedAt: T0 });
    const c = chain({ receipts: { "0xbad": { status: "reverted", blockNumber: 50 } } });
    expect((await runOutbox(s, c, later(1000))).dead).toBe(1);
    expect(s.get("a").status).toBe("dead");
  });

  it("dropped/reorged tx: no receipt past the deadline re-queues it, before that it waits", async () => {
    const s = new MemStore();
    s.add("a", { status: "submitted", txHash: "0xlost", submittedAt: T0 });
    expect((await runOutbox(s, chain(), later(60_000))).requeued).toBe(0);
    expect(s.get("a").status).toBe("submitted");
    expect((await runOutbox(s, chain(), later(16 * 60_000))).requeued).toBe(1);
    expect(s.get("a").status).toBe("pending");
  });

  it("RPC dies mid-batch: rows already submitted stay submitted; the rest retry", async () => {
    const s = new MemStore();
    s.add("a");
    s.add("b");
    let n = 0;
    const flaky = chain({ submit: async (row) => { if (++n === 2) throw new Error("socket hang up"); return `0xtx-${row.id}`; } });
    const res = await runOutbox(s, flaky, T0);
    expect(res).toMatchObject({ submitted: 1, retried: 1 });
    expect(s.get("a").status).toBe("submitted");
    expect(s.get("b").status).toBe("pending");
  });
});

describe("backoffMs", () => {
  it("doubles and caps at one hour", () => {
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(2)).toBe(60_000);
    expect(backoffMs(3)).toBe(120_000);
    expect(backoffMs(20)).toBe(3_600_000);
  });
});

describe("daily write cap (§118)", () => {
  it("defers to just after 00:00 UTC without counting an attempt", async () => {
    const s = new MemStore();
    s.add("a", { attempts: 2 });
    const capped = chain({ submit: async () => { throw new DailyCapReachedError(); } });

    const res = await runOutbox(s, capped, T0, { maxAttempts: 3 });
    expect(res.capped).toBe(1);
    expect(res.dead).toBe(0);
    expect(s.get("a").status).toBe("pending");
    expect(s.get("a").attempts).toBe(2); // unchanged, even one short of maxAttempts
    expect(s.get("a").nextAttemptAt.toISOString()).toBe("2026-12-09T00:01:00.000Z");

    // Many capped runs in a row still never dead-letter it.
    for (let i = 0; i < 10; i++) await runOutbox(s, capped, later(i * 60_000), { maxAttempts: 3 });
    expect(s.get("a").status).toBe("pending");
    expect(s.get("a").attempts).toBe(2);

    // After midnight the write goes through.
    const ok = chain();
    expect((await runOutbox(s, ok, new Date("2026-12-09T00:02:00Z"))).submitted).toBe(1);
    expect(s.get("a").status).toBe("submitted");
  });

  it("nextUtcMidnight rolls over month and year ends", () => {
    expect(nextUtcMidnight(new Date("2026-12-31T23:59:59Z")).toISOString()).toBe("2027-01-01T00:01:00.000Z");
    expect(nextUtcMidnight(new Date("2026-02-28T05:00:00Z")).toISOString()).toBe("2026-03-01T00:01:00.000Z");
  });
});

describe("not ready yet", () => {
  it("waits without spending an attempt, however often it is tried", async () => {
    const { NotReadyError } = await import("@/features/blockchain/outbox-core");
    const s = new MemStore();
    s.add("a");
    const waiting = chain({ submit: async () => { throw new NotReadyError("root not anchored yet", 3_600_000); } });
    const res = await runOutbox(s, waiting, T0, { maxAttempts: 2 });
    expect(res.waiting).toBe(1);
    expect(s.get("a")).toMatchObject({ status: "pending", attempts: 0, nextAttemptAt: later(3_600_000) });
    for (let i = 1; i <= 5; i++) await runOutbox(s, waiting, later(i * 3_600_000), { maxAttempts: 2 });
    expect(s.get("a")).toMatchObject({ status: "pending", attempts: 0 });
  });
});

describe("claim filters", () => {
  it("passes the configured kinds to the store", async () => {
    const s = new MemStore();
    const seen: (readonly string[] | undefined)[] = [];
    const orig = s.claimDue.bind(s);
    s.claimDue = async (now: Date, limit: number, kinds?: readonly string[]) => {
      seen.push(kinds);
      return orig(now, limit);
    };
    await runOutbox(s, chain(), T0, { kinds: ["settlement"] });
    await runOutbox(s, chain(), T0);
    expect(seen).toEqual([["settlement"], undefined]);
  });
});
