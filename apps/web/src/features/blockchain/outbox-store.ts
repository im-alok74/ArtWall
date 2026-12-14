import "server-only";

import { newId } from "@/features/physical-wall/actions/shared";
import { getSql } from "@/lib/db";
import type { OutboxRow, OutboxStore } from "@/features/blockchain/outbox-core";

/**
 * Enqueue a chain write. Call it inside the SAME transaction as the business
 * change (pass that transaction's `query` function) so the two commit or roll
 * back together. `idempotencyKey` is the on-chain id (saleId, exhibition id,
 * token id): enqueueing the same one twice returns the existing row's id.
 */
export async function enqueueChainWrite(
  query: (text: string, params: unknown[]) => Promise<unknown[]>,
  input: { idempotencyKey: string; kind: string; payload: unknown },
): Promise<string> {
  const id = newId("cob");
  const rows = (await query(
    `insert into chain_outbox (id, idempotency_key, kind, payload)
     values ($1, $2, $3, $4::jsonb)
     on conflict (idempotency_key) do update set idempotency_key = excluded.idempotency_key
     returning id`,
    [id, input.idempotencyKey, input.kind, JSON.stringify(input.payload)],
  )) as { id: string }[];
  return rows[0].id;
}

type Raw = {
  id: string;
  idempotency_key: string;
  kind: string;
  payload: unknown;
  status: OutboxRow["status"];
  attempts: number;
  tx_hash: string | null;
  submitted_at: string | null;
};

const toRow = (r: Raw): OutboxRow => ({
  id: r.id,
  idempotencyKey: r.idempotency_key,
  kind: r.kind,
  payload: r.payload,
  status: r.status,
  attempts: Number(r.attempts),
  txHash: r.tx_hash,
  submittedAt: r.submitted_at ? new Date(r.submitted_at) : null,
});

const COLS = "id, idempotency_key, kind, payload, status, attempts, tx_hash, submitted_at";

export function pgOutboxStore(): OutboxStore {
  const sql = getSql();
  return {
    // A claim goes stale after 10 minutes (worker died mid-flight) and is re-taken;
    // FOR UPDATE SKIP LOCKED keeps two overlapping runs on disjoint rows.
    async claimDue(now, limit) {
      const rows = (await sql.query(
        `update chain_outbox set claimed_at = $1::timestamptz, updated_at = now()
         where id in (
           select id from chain_outbox
           where status = 'pending' and next_attempt_at <= $1::timestamptz
             and (claimed_at is null or claimed_at < $1::timestamptz - interval '10 minutes')
           order by created_at limit $2 for update skip locked)
         returning ${COLS}`,
        [now.toISOString(), limit],
      )) as Raw[];
      return rows.map(toRow);
    },
    async listSubmitted(limit) {
      const rows = (await sql.query(
        `select ${COLS} from chain_outbox where status = 'submitted' order by submitted_at limit $1`,
        [limit],
      )) as Raw[];
      return rows.map(toRow);
    },
    async markSubmitted(id, txHash, now) {
      await sql.query(
        `update chain_outbox set status = 'submitted', tx_hash = $2, submitted_at = $3::timestamptz,
           claimed_at = null, last_error = null, updated_at = now() where id = $1`,
        [id, txHash, now.toISOString()],
      );
    },
    // §14: confirming the registration of a committed artwork redeems its v2 commitment, so
    // trust and canExhibit see it on chain (status 'minted' needs the tx hash: 0029). Same
    // statement as the confirm. A row confirmed as already applied has no tx hash; the
    // indexer marks that commitment from the ArtworkRegistered log instead.
    async markConfirmed(id, now, blockNumber) {
      await sql.query(
        `with c as (
           update chain_outbox set status = 'confirmed', confirmed_at = $2::timestamptz, block_number = $3,
             claimed_at = null, updated_at = now() where id = $1
           returning kind, payload, tx_hash
         )
         update mint_commitments m set status = 'minted', mint_tx_hash = c.tx_hash
           from c
          where c.kind in ('artwork_register', 'artwork_register_proof') and c.tx_hash is not null
            and m.artwork_id = c.payload->>'artworkId' and m.leaf_version = 2
            and m.token_id = c.payload->>'tokenId' and m.status <> 'minted'`,
        [id, now.toISOString(), blockNumber],
      );
    },
    async markRetry(id, attempts, nextAttemptAt, error) {
      await sql.query(
        `update chain_outbox set status = 'pending', attempts = $2, next_attempt_at = $3::timestamptz,
           last_error = $4, claimed_at = null, tx_hash = null, submitted_at = null, updated_at = now()
         where id = $1`,
        [id, attempts, nextAttemptAt.toISOString(), error.slice(0, 500)],
      );
    },
    async markDead(id, attempts, error) {
      await sql.query(
        `update chain_outbox set status = 'dead', attempts = $2, last_error = $3, claimed_at = null,
           updated_at = now() where id = $1`,
        [id, attempts, error.slice(0, 500)],
      );
    },
  };
}
