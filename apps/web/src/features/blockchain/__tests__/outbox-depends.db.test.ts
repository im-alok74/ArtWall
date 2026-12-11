import { afterAll, describe, expect, it } from "vitest";

import { getSql } from "@/lib/db";
import { enqueueChainWrite, pgOutboxStore } from "@/features/blockchain/outbox-store";
import { tid } from "@/test/fixtures";

/**
 * 0100 against a real database: a queued write waits, without spending an
 * attempt, until every row it depends on is confirmed; the kinds filter keeps
 * rows for unconfigured contracts in the queue.
 */
describe("chain_outbox depends_on and kinds (0100)", () => {
  const keys: string[] = [];
  const sql = getSql();
  const query = (text: string, params: unknown[]) => sql.query(text, params);
  const key = (name: string) => {
    const k = `${tid("deptest")}:${name}`;
    keys.push(k);
    return k;
  };
  // Far in the future so only this test's rows are due among any others.
  const NOW = new Date("2099-01-01T00:00:00Z");
  const claimMine = async (kinds?: readonly string[]) =>
    (await pgOutboxStore().claimDue(NOW, 500, kinds)).filter((r) => keys.includes(r.idempotencyKey));
  const release = () => sql.query(`update chain_outbox set claimed_at = null where idempotency_key = any($1::text[])`, [keys]);

  afterAll(async () => {
    await sql.query(`delete from chain_outbox where idempotency_key = any($1::text[])`, [keys]);
  });

  it("holds a row until all of its prerequisites are confirmed", async () => {
    const a = key("a");
    const b = key("b");
    const c = key("c");
    await enqueueChainWrite(query, { idempotencyKey: a, kind: "slot_register", payload: {} });
    await enqueueChainWrite(query, { idempotencyKey: b, kind: "exhibition_attest", payload: {} });
    await enqueueChainWrite(query, { idempotencyKey: c, kind: "exhibition_schedule", payload: {}, dependsOn: [a, b] });

    expect((await claimMine()).map((r) => r.idempotencyKey).sort()).toEqual([a, b].sort());
    await release();

    await sql.query(`update chain_outbox set status = 'confirmed' where idempotency_key = $1`, [a]);
    expect((await claimMine()).map((r) => r.idempotencyKey)).toEqual([b]); // c still waits on b
    await release();

    await sql.query(`update chain_outbox set status = 'dead' where idempotency_key = $1`, [b]);
    expect(await claimMine()).toEqual([]); // a dead prerequisite keeps it waiting
    await release();

    await sql.query(`update chain_outbox set status = 'confirmed' where idempotency_key = $1`, [b]);
    const claimed = await claimMine();
    expect(claimed.map((r) => r.idempotencyKey)).toEqual([c]);
    expect(claimed[0].attempts).toBe(0); // waiting cost no attempt
    await release();
  });

  it("claims only the configured kinds", async () => {
    const s = key("settle");
    const w = key("wall");
    await enqueueChainWrite(query, { idempotencyKey: s, kind: "settlement", payload: {} });
    await enqueueChainWrite(query, { idempotencyKey: w, kind: "slot_active", payload: {} });
    const only = (await claimMine(["settlement"])).map((r) => r.idempotencyKey);
    expect(only).toContain(s);
    expect(only).not.toContain(w);
    await release();
  });

  it("keeps the first enqueue's prerequisites on a replay", async () => {
    const p = key("p");
    const r = key("r");
    await enqueueChainWrite(query, { idempotencyKey: r, kind: "settlement", payload: {}, dependsOn: [p] });
    await enqueueChainWrite(query, { idempotencyKey: r, kind: "settlement", payload: {} });
    const [row] = await sql.query<{ depends_on: string[] | null }>(`select depends_on from chain_outbox where idempotency_key = $1`, [r]);
    expect(row.depends_on).toEqual([p]);
  });
});
