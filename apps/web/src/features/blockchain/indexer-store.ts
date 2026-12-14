import "server-only";

import { getSql } from "@/lib/db";
import type { IndexerStore } from "@/features/blockchain/indexer-core";

const CURSOR = "chain";

/** `cursorName` exists for tests, so they never move the real cursor. */
export function pgIndexerStore(cursorName: string = CURSOR): IndexerStore {
  const sql = getSql();
  return {
    async getCursor() {
      const rows = (await sql.query(`select last_block from chain_index_cursor where name = $1`, [cursorName])) as { last_block: string }[];
      return rows.length ? Number(rows[0].last_block) : null;
    },
    async getCursorHash() {
      const rows = (await sql.query(`select last_hash from chain_index_cursor where name = $1`, [cursorName])) as { last_hash: string | null }[];
      return rows[0]?.last_hash ?? null;
    },
    // The outbox registered each artwork under idempotency key `artwork:<tokenId>` and kept the
    // off-chain artworkId in its payload, whether as a plain register or the §14 proof register. Joining artworks drops a deleted artwork here, so one
    // dangling id can never fail the whole batch (provenance_events.artwork_id is a foreign key)
    // and leave the cursor stuck.
    async resolveArtworks(tokenIds) {
      const out = new Map<string, string>();
      if (!tokenIds.length) return out;
      const rows = (await sql.query(
        `select o.idempotency_key, a.id as artwork_id
         from chain_outbox o join artworks a on a.id = o.payload->>'artworkId'
         where o.kind in ('artwork_register', 'artwork_register_proof') and o.idempotency_key = any($1::text[])`,
        [tokenIds.map((t) => `artwork:${t}`)],
      )) as { idempotency_key: string; artwork_id: string }[];
      for (const r of rows) out.set(r.idempotency_key.slice("artwork:".length), r.artwork_id);
      return out;
    },
    // The roots this app anchored itself (lowercase), so a RootPosted from anyone else stands out.
    async knownRoots(roots: string[]) {
      if (!roots.length) return new Set<string>();
      const rows = (await sql.query(`select lower(root_hash) as root from merkle_roots where lower(root_hash) = any($1::text[])`, [
        roots.map((r) => r.toLowerCase()),
      ])) as { root: string }[];
      return new Set(rows.map((r) => r.root));
    },
    // The app scheduled each exhibition through the outbox with the token in its payload.
    async resolveExhibitions(exhibitionIds) {
      const out = new Map<string, string>();
      if (!exhibitionIds.length) return out;
      const rows = (await sql.query(
        `select payload->>'exhibitionId' as exhibition_id, payload->>'artworkTokenId' as token_id
           from chain_outbox
          where kind = 'exhibition_schedule' and payload->>'exhibitionId' = any($1::text[])`,
        [exhibitionIds],
      )) as { exhibition_id: string; token_id: string }[];
      for (const r of rows) if (r.token_id) out.set(r.exhibition_id, r.token_id);
      return out;
    },
    // One statement: the inserts and the cursor move commit together or not at all.
    async apply(rows, cursor, cursorHash, security = []) {
      const res = (await sql.query(
        `with sec as (
           insert into chain_security_events (id, contract, address, event_name, args, tx_hash, log_index, block_number)
           select id, contract, address, event_name, args, tx_hash, log_index, block_number
           from jsonb_to_recordset($5::jsonb)
             as s(id text, contract text, address text, event_name text, args jsonb, tx_hash text, log_index int, block_number bigint)
           on conflict (tx_hash, log_index) do nothing
           returning 1
         ), ins as (
           insert into provenance_events (id, artwork_id, event_type, label, metadata, tx_hash, log_index)
           select id, artwork_id, event_type, label, metadata, tx_hash, log_index
           from jsonb_to_recordset($1::jsonb)
             as r(id text, artwork_id text, event_type text, label text, metadata jsonb, tx_hash text, log_index int)
           where exists (select 1 from artworks a where a.id = r.artwork_id)
           on conflict (tx_hash, log_index) where tx_hash is not null and log_index is not null do nothing
           returning 1
         ), redeemed as (
           -- §14: the token is on chain, so its artwork's v2 commitment is redeemed. Covers a
           -- registration the outbox confirmed as already applied (no tx hash there).
           update mint_commitments m set status = 'minted', mint_tx_hash = r.tx_hash
             from jsonb_to_recordset($1::jsonb) as r(artwork_id text, event_type text, tx_hash text, metadata jsonb)
            where r.event_type = 'registered' and m.artwork_id = r.artwork_id and m.leaf_version = 2
              and m.token_id is not null and m.status <> 'minted'
           returning m.id, m.artwork_id, m.token_id, r.tx_hash
         ), minted as (
           -- Rule 43: "minted" provenance, written once when the commitment is redeemed (same id as the outbox path).
           insert into provenance_events (id, artwork_id, event_type, label, metadata, tx_hash)
           select 'prov_' || substr(md5(id || ':minted'), 1, 20), artwork_id, 'minted', 'Registered on chain',
                  jsonb_build_object('mintCommitmentId', id, 'tokenId', token_id), tx_hash
             from redeemed
           on conflict (id) do nothing
         ), cur as (
           insert into chain_index_cursor (name, last_block, last_hash) values ($2, $3, $4)
           on conflict (name) do update
             set last_block = greatest(chain_index_cursor.last_block, excluded.last_block),
                 last_hash = case when excluded.last_block >= chain_index_cursor.last_block then excluded.last_hash else chain_index_cursor.last_hash end,
                 updated_at = now()
         )
         select (select count(*)::int from ins) as inserted, (select count(*)::int from sec) as security`,
        [JSON.stringify(rows), cursorName, cursor, cursorHash, JSON.stringify(security)],
      )) as { inserted: number }[];
      return Number(res[0].inserted);
    },
  };
}
