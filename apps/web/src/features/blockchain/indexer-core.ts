/**
 * On-chain event indexer (audit Phase 6). Reads confirmed logs from the
 * contracts and turns them into provenance_events rows, so the public timeline
 * is built from what the chain actually recorded rather than from what the app
 * believes it submitted. Pure: the chain, the store and the clock are injected.
 *
 * Safety properties:
 *  - Only blocks at least `confirmations` deep are read, so a shallow reorg
 *    cannot leave a phantom event in the timeline.
 *  - A deeper reorg is detected: the hash of the last block read is stored, and
 *    if the chain now disagrees the run writes nothing and reports it. It does
 *    not repair itself (the timeline is append-only), a person has to look.
 *  - Rows are keyed by (tx_hash, log_index); re-reading a range inserts nothing.
 *  - The cursor moves in the same statement as the inserts, so a crash either
 *    keeps both or neither and the next run re-reads the same range.
 *  - A token that no artwork maps to (someone else's, or written before the
 *    outbox carried artworkId) is skipped, never guessed at.
 */

export type ChainEventName =
  | "ArtworkRegistered"
  | "OwnershipTransferred"
  | "MetadataUpdated"
  | "StatusUpdated"
  | "SettlementRecorded";

export interface ChainEvent {
  name: ChainEventName;
  tokenId: string; // decimal string
  txHash: string;
  logIndex: number;
  blockNumber: number;
  args: Record<string, string>;
}

export interface ProvenanceInsert {
  id: string;
  artwork_id: string;
  event_type: string;
  label: string;
  metadata: Record<string, unknown>;
  tx_hash: string;
  log_index: number;
}

export interface IndexerChain {
  blockNumber(): Promise<number>;
  blockHash(block: number): Promise<string>;
  /** Decoded events with `from <= block <= to`, any order. */
  events(from: number, to: number): Promise<ChainEvent[]>;
}

export interface IndexerStore {
  getCursor(): Promise<number | null>;
  /** Hash of the cursor block as it was when read; null for a cursor saved before hashes were. */
  getCursorHash(): Promise<string | null>;
  /** token id (decimal) -> artwork id, for the tokens this app wrote. */
  resolveArtworks(tokenIds: string[]): Promise<Map<string, string>>;
  /** Insert the rows (idempotently) and set the cursor to `cursor`, atomically. Returns rows actually inserted. */
  apply(rows: ProvenanceInsert[], cursor: number, cursorHash: string): Promise<number>;
}

export interface IndexerOptions {
  /** First block to read when there is no cursor yet (the deploy block). */
  startBlock: number;
  confirmations?: number;
  /** Max blocks per getLogs call; public RPCs cap this. */
  chunk?: number;
  /** Max chunks per run, so a long backlog cannot outlive the cron's time limit. */
  maxChunks?: number;
  newId: () => string;
}

const STATUS = ["Active", "Frozen", "Retired"] as const;

/** Pure mapping from one chain event to the timeline row it produces. */
export function toProvenance(e: ChainEvent, artworkId: string, id: string): ProvenanceInsert {
  const base = { id, artwork_id: artworkId, tx_hash: e.txHash, log_index: e.logIndex };
  const meta = { txHash: e.txHash, blockNumber: e.blockNumber, source: "chain-indexer" };
  switch (e.name) {
    case "ArtworkRegistered":
      return { ...base, event_type: "registered", label: "Registered on-chain", metadata: { ...meta, metadataHash: e.args.metadataHash } };
    case "OwnershipTransferred":
      return { ...base, event_type: "transferred", label: "Ownership transferred on-chain", metadata: meta };
    case "MetadataUpdated":
      return {
        ...base,
        event_type: "metadata_updated",
        label: "Metadata updated on-chain",
        metadata: { ...meta, version: e.args.version, metadataHash: e.args.metadataHash },
      };
    case "StatusUpdated": {
      const status = STATUS[Number(e.args.status)] ?? `status-${e.args.status}`;
      return { ...base, event_type: "status_changed", label: `Status set to ${status}`, metadata: { ...meta, status } };
    }
    case "SettlementRecorded":
      return {
        ...base,
        event_type: "settled",
        label: "Sale settled on-chain",
        metadata: {
          ...meta,
          saleId: e.args.saleId,
          amountMinor: e.args.amountMinor,
          saleType: e.args.saleType === "0" ? "primary" : "secondary",
        },
      };
  }
}

export interface IndexerResult {
  from: number;
  to: number;
  events: number;
  inserted: number;
  skipped: number;
  /** Set when the chain no longer has the block the cursor points at. Nothing was read or written. */
  reorgAt?: number;
}

export async function runIndexer(store: IndexerStore, chain: IndexerChain, opts: IndexerOptions): Promise<IndexerResult> {
  const confirmations = opts.confirmations ?? 3;
  const chunk = opts.chunk ?? 2000;
  const maxChunks = opts.maxChunks ?? 5;

  const cursor = await store.getCursor();
  let from = cursor === null ? opts.startBlock : cursor + 1;
  const safeHead = (await chain.blockNumber()) - confirmations;
  const result: IndexerResult = { from, to: from - 1, events: 0, inserted: 0, skipped: 0 };

  if (cursor !== null) {
    const saved = await store.getCursorHash();
    if (saved && (await chain.blockHash(cursor)) !== saved) return { ...result, reorgAt: cursor };
  }

  for (let i = 0; i < maxChunks && from <= safeHead; i++) {
    const to = Math.min(from + chunk - 1, safeHead);
    // Hash first: a reorg landing after this line leaves the old hash stored, so the next run catches it.
    const toHash = await chain.blockHash(to);
    const events = (await chain.events(from, to)).sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
    const known = await store.resolveArtworks([...new Set(events.map((e) => e.tokenId))]);

    const rows: ProvenanceInsert[] = [];
    for (const e of events) {
      const artworkId = known.get(e.tokenId);
      if (!artworkId) {
        result.skipped++;
        continue;
      }
      rows.push(toProvenance(e, artworkId, opts.newId()));
    }

    result.inserted += await store.apply(rows, to, toHash);
    result.events += events.length;
    result.to = to;
    from = to + 1;
  }
  return result;
}
