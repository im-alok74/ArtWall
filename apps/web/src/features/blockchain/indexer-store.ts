import "server-only";

import { getSql } from "@/lib/db";
import type { IndexerStore } from "@/features/blockchain/indexer-core";

const CURSOR = "chain";

export function pgIndexerStore(): IndexerStore {
  const sql = getSql();
  return {
    async getCursor() {
      const rows = (await sql.query(`select last_block from chain_index_cursor where name = $1`, [CURSOR])) as { last_block: string }[];
      return rows.length ? Number(rows[0].last_block) : null;
    },
    async getCursorHash() {
      const rows = (await sql.query(`select last_hash from chain_index_cursor where name = $1`, [CURSOR])) as { last_hash: string | null }[];
      return rows[0]?.last_hash ?? null;
    },
    // The outbox registered each artwork under idempotency key `artwork:<tokenId>` and kept the
    // off-chain artworkId in its payload. Joining artworks drops a deleted artwork here, so one
    // dangling id can never fail the whole batch (provenance_events.artwork_id is a foreign key)
    // and leave the cursor stuck.
    async resolveArtworks(tokenIds) {
      const out = new Map<string, string>();
      if (!tokenIds.length) return out;
      const rows = (await sql.query(
        `select o.idempotency_key, a.id as artwork_id
         from chain_outbox o join artworks a on a.id = o.payload->>'artworkId'
         where o.kind = 'artwork_register' and o.idempotency_key = any($1::text[])`,
        [tokenIds.map((t) => `artwork:${t}`)],
      )) as { idempotency_key: string; artwork_id: string }[];
      for (const r of rows) out.set(r.idempotency_key.slice("artwork:".length), r.artwork_id);
      return out;
    },
    // One statement: the inserts and the cursor move commit together or not at all.
    async apply(rows, cursor, cursorHash) {
      const res = (await sql.query(
        `with ins as (
           insert into provenance_events (id, artwork_id, event_type, label, metadata, tx_hash, log_index)
           select id, artwork_id, event_type, label, metadata, tx_hash, log_index
           from jsonb_to_recordset($1::jsonb)
             as r(id text, artwork_id text, event_type text, label text, metadata jsonb, tx_hash text, log_index int)
           where exists (select 1 from artworks a where a.id = r.artwork_id)
           on conflict (tx_hash, log_index) where tx_hash is not null and log_index is not null do nothing
           returning 1
         ), cur as (
           insert into chain_index_cursor (name, last_block, last_hash) values ($2, $3, $4)
           on conflict (name) do update
             set last_block = greatest(chain_index_cursor.last_block, excluded.last_block),
                 last_hash = case when excluded.last_block >= chain_index_cursor.last_block then excluded.last_hash else chain_index_cursor.last_hash end,
                 updated_at = now()
         )
         select count(*)::int as inserted from ins`,
        [JSON.stringify(rows), CURSOR, cursor, cursorHash],
      )) as { inserted: number }[];
      return Number(res[0].inserted);
    },
  };
}
