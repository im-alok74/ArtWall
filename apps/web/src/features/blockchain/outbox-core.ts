/**
 * Chain outbox state machine (audit Phase 3). Pure: the store and the chain are
 * injected, so every failure mode below is unit-tested without a database or an
 * RPC. The Drizzle store lives in outbox-store.ts.
 *
 *   pending --submit ok--> submitted --receipt+depth--> confirmed
 *      |  \--AlreadyApplied------------------------------> confirmed
 *      |  \--submit fails--> pending (backoff) ... --max attempts--> dead
 *   submitted --reverted--> dead      submitted --lost/reorged--> pending
 *   pending --DailyWriteCapReached--> pending (just after 00:00 UTC, attempt not counted)
 *   pending --NotReady--> pending (later, attempt not counted: e.g. a lazy mint waiting for its day's root)
 *
 * Nothing is lost if the process dies at any arrow: rows are durable, a claim
 * goes stale and is re-taken, and re-submitting an already-applied write is a
 * success (the contract's own single-use check answers it), never a duplicate.
 */

export type OutboxStatus = "pending" | "submitted" | "confirmed" | "dead";

export interface OutboxRow {
  id: string;
  idempotencyKey: string;
  kind: string;
  payload: unknown;
  status: OutboxStatus;
  attempts: number;
  txHash: string | null;
  submittedAt: Date | null;
}

export interface OutboxStore {
  /**
   * Take up to `limit` pending rows due at `now` (stale claims included),
   * skipping rows whose prerequisite (depends_on) is not yet confirmed and,
   * when `kinds` is given, rows of any other kind.
   */
  claimDue(now: Date, limit: number, kinds?: readonly string[]): Promise<OutboxRow[]>;
  listSubmitted(limit: number): Promise<OutboxRow[]>;
  markSubmitted(id: string, txHash: string, now: Date): Promise<void>;
  markConfirmed(id: string, now: Date, blockNumber: number | null): Promise<void>;
  /** Back to pending with a retry time; `attempts` is the new total. */
  markRetry(id: string, attempts: number, nextAttemptAt: Date, error: string): Promise<void>;
  markDead(id: string, attempts: number, error: string): Promise<void>;
}

export type Receipt = { status: "success" | "reverted"; blockNumber: number };

export interface OutboxChain {
  /** Broadcast the write; returns the tx hash. Throws AlreadyAppliedError if the chain already has it. */
  submit(row: OutboxRow): Promise<string>;
  /** null = not mined (yet, or dropped). */
  receipt(txHash: string): Promise<Receipt | null>;
  blockNumber(): Promise<number>;
}

/**
 * The contract rejected the write because that id is already recorded. `mismatch`
 * says how what is on chain differs from what this write would have recorded,
 * when the chain read for it found a difference (the row is still confirmed:
 * the id is taken either way, and a person has to look).
 */
export class AlreadyAppliedError extends Error {
  constructor(
    message = "already applied on chain",
    readonly mismatch?: string,
  ) {
    super(message);
    this.name = "AlreadyAppliedError";
  }
}

/**
 * The contract refused the write because its §118 daily write cap is used up.
 * Not the write's fault: the cap resets at 00:00 UTC, so the row waits for
 * that without spending one of its attempts.
 */
export class DailyCapReachedError extends Error {
  constructor(message = "daily write cap reached on chain") {
    super(message);
    this.name = "DailyCapReachedError";
  }
}

/**
 * The write cannot be built yet, through no fault of its own: a lazy-mint
 * registration whose day's root is not anchored on MerkleVerifier yet. It
 * waits `retryAfterMs` without spending an attempt.
 */
export class NotReadyError extends Error {
  constructor(message: string, readonly retryAfterMs: number = 60 * 60_000) {
    super(message);
    this.name = "NotReadyError";
  }
}

/** One minute past the next 00:00 UTC (the contract counts days as timestamp / 1 day). */
export function nextUtcMidnight(now: Date): Date {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 1, 0));
  return d;
}

export interface OutboxOptions {
  maxAttempts: number;
  /** Blocks on top of the receipt before a row counts as confirmed (reorg safety). */
  confirmations: number;
  /** A submitted row with no receipt for this long is treated as dropped and re-queued. */
  lostAfterMs: number;
  batch: number;
  /** Only claim rows of these kinds (the ones whose contracts are configured). All kinds when unset. */
  kinds?: readonly string[];
}

export const DEFAULT_OUTBOX_OPTIONS: OutboxOptions = {
  maxAttempts: 8,
  confirmations: 3,
  lostAfterMs: 15 * 60_000,
  batch: 25,
};

/** 30s, 1m, 2m ... capped at 1h. */
export function backoffMs(attempts: number): number {
  return Math.min(30_000 * 2 ** Math.max(0, attempts - 1), 3_600_000);
}

export interface OutboxRunResult {
  submitted: number;
  confirmed: number;
  retried: number;
  dead: number;
  requeued: number;
  /** Rows deferred to the next UTC day because the contract's daily cap is used up. */
  capped: number;
  /** Rows deferred because what they need is not ready yet (NotReadyError). */
  waiting: number;
  /** Rows confirmed as already on chain whose on-chain record differs from the row. */
  mismatches: { key: string; message: string }[];
}

export async function runOutbox(
  store: OutboxStore,
  chain: OutboxChain,
  now: Date,
  options: Partial<OutboxOptions> = {},
): Promise<OutboxRunResult> {
  const o = { ...DEFAULT_OUTBOX_OPTIONS, ...options };
  const r: OutboxRunResult = { submitted: 0, confirmed: 0, retried: 0, dead: 0, requeued: 0, capped: 0, waiting: 0, mismatches: [] };

  // 1. Submit what is due.
  for (const row of await store.claimDue(now, o.batch, o.kinds)) {
    try {
      const txHash = await chain.submit(row);
      await store.markSubmitted(row.id, txHash, now);
      r.submitted++;
    } catch (err) {
      if (err instanceof AlreadyAppliedError) {
        await store.markConfirmed(row.id, now, null);
        r.confirmed++;
        if (err.mismatch) r.mismatches.push({ key: row.idempotencyKey, message: err.mismatch });
        continue;
      }
      if (err instanceof NotReadyError) {
        await store.markRetry(row.id, row.attempts, new Date(now.getTime() + err.retryAfterMs), err.message);
        r.waiting++;
        continue;
      }
      if (err instanceof DailyCapReachedError) {
        // Attempts unchanged: a cap that resets at midnight must not dead-letter real sales.
        await store.markRetry(row.id, row.attempts, nextUtcMidnight(now), err.message);
        r.capped++;
        continue;
      }
      const attempts = row.attempts + 1;
      const message = err instanceof Error ? err.message : String(err);
      if (attempts >= o.maxAttempts) {
        await store.markDead(row.id, attempts, message);
        r.dead++;
      } else {
        await store.markRetry(row.id, attempts, new Date(now.getTime() + backoffMs(attempts)), message);
        r.retried++;
      }
    }
  }

  // 2. Track submitted rows to confirmation.
  const submitted = await store.listSubmitted(o.batch);
  if (submitted.length === 0) return r;
  const head = await chain.blockNumber();
  for (const row of submitted) {
    if (!row.txHash) continue;
    const receipt = await chain.receipt(row.txHash);
    if (!receipt) {
      const age = row.submittedAt ? now.getTime() - row.submittedAt.getTime() : 0;
      if (age >= o.lostAfterMs) {
        // Dropped from the mempool or reorged out: queue it again. Re-submission is
        // safe because an id already on chain answers AlreadyApplied.
        await store.markRetry(row.id, row.attempts, now, "no receipt; re-queued");
        r.requeued++;
      }
      continue;
    }
    if (receipt.status === "reverted") {
      await store.markDead(row.id, row.attempts + 1, `tx ${row.txHash} reverted`);
      r.dead++;
      continue;
    }
    if (head - receipt.blockNumber >= o.confirmations) {
      await store.markConfirmed(row.id, now, receipt.blockNumber);
      r.confirmed++;
    }
  }
  return r;
}
