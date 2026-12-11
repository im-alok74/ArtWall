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
 *  - Security events (roles, pause, upgrades, the write cap, contract wiring)
 *    from every contract go to their own table in the same statement, and the
 *    run returns them so the cron can alert an admin.
 */

export type ChainEventName =
  | "ArtworkRegistered"
  | "OwnershipTransferred"
  | "MetadataUpdated"
  | "StatusUpdated"
  | "RoyaltyUpdated"
  | "NfcTagBound"
  | "NfcTagReplaced"
  | "SettlementRecorded"
  | "ExhibitionScheduled"
  | "ExhibitionStatusChanged";

export interface ChainEvent {
  name: ChainEventName;
  /** Decimal token id. Empty for ExhibitionStatusChanged, which names only the exhibition. */
  tokenId: string;
  /** Decimal exhibition id, for the two exhibition events. */
  exhibitionId?: string;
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

/** Logs that change who controls a contract or how it behaves. */
export const SECURITY_EVENTS = [
  "RoleGranted",
  "RoleRevoked",
  "RoleAdminChanged",
  "Paused",
  "Unpaused",
  "UpgradeScheduled",
  "UpgradeCancelled",
  "Upgraded",
  "DailyWriteCapUpdated",
  "RegistriesUpdated",
  "MerkleVerifierUpdated",
  "AllowedCoaUpdated",
  "MaxSaleValueUpdated",
  "MintCapUpdated",
  "SlotOwnerUpdated",
  "SlotRevenueShareUpdated",
  "RootPosted",
  "RootCommitted",
] as const;
export type SecurityEventName = (typeof SECURITY_EVENTS)[number];

export interface SecurityEvent {
  name: SecurityEventName;
  /** Which of our contracts emitted it, e.g. "ArtworkRegistry". */
  contract: string;
  address: string; // lowercase
  txHash: string;
  logIndex: number;
  blockNumber: number;
  args: Record<string, string>;
}

export interface SecurityInsert {
  id: string;
  contract: string;
  address: string;
  event_name: string;
  args: Record<string, string>;
  tx_hash: string;
  log_index: number;
  block_number: number;
}

export interface IndexerChain {
  blockNumber(): Promise<number>;
  blockHash(block: number): Promise<string>;
  /** Decoded events with `from <= block <= to`, any order. */
  events(from: number, to: number): Promise<ChainEvent[]>;
  /** Security events from every configured contract in the same range, any order. */
  securityEvents?(from: number, to: number): Promise<SecurityEvent[]>;
}

export interface IndexerStore {
  getCursor(): Promise<number | null>;
  /** Hash of the cursor block as it was when read; null for a cursor saved before hashes were. */
  getCursorHash(): Promise<string | null>;
  /** token id (decimal) -> artwork id, for the tokens this app wrote. */
  resolveArtworks(tokenIds: string[]): Promise<Map<string, string>>;
  /** exhibition id (decimal) -> artwork token id (decimal), for exhibitions this app scheduled. */
  resolveExhibitions?(exhibitionIds: string[]): Promise<Map<string, string>>;
  /** Of these Merkle roots, the ones this app posted itself (lowercase). */
  knownRoots?(roots: string[]): Promise<Set<string>>;
  /**
   * Insert the rows and the security rows (idempotently) and set the cursor to `cursor`,
   * atomically. Returns provenance rows actually inserted.
   */
  apply(rows: ProvenanceInsert[], cursor: number, cursorHash: string, security?: SecurityInsert[]): Promise<number>;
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
const NFC_REPLACE_REASON: Record<number, string> = { 1: "damaged", 2: "lost", 3: "tampered", 4: "other" };
const EXHIBITION_STATUS = ["None", "Scheduled", "Active", "Ended", "Cancelled"] as const;
const EXHIBITION_LABEL: Record<string, string> = {
  Scheduled: "Exhibition scheduled on-chain",
  Active: "Exhibition started on-chain",
  Ended: "Exhibition ended on-chain",
  Cancelled: "Exhibition cancelled on-chain",
};

/** "1000" bps -> "10%", "250" -> "2.5%". */
const percent = (bps: string) => `${Number(bps) / 100}%`;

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
    case "RoyaltyUpdated":
      return {
        ...base,
        event_type: "royalty_updated",
        label: `Royalty set to ${percent(e.args.bps)} on-chain`,
        metadata: { ...meta, receiver: e.args.receiver, bps: e.args.bps },
      };
    case "NfcTagBound":
      return { ...base, event_type: "bound", label: "NFC tag bound on-chain", metadata: { ...meta, nfcTagUidHash: e.args.nfcTagUidHash } };
    case "NfcTagReplaced": {
      const reason = NFC_REPLACE_REASON[Number(e.args.reason)] ?? `reason ${e.args.reason}`;
      return {
        ...base,
        event_type: "bound",
        label: `NFC tag replaced on-chain (${reason})`,
        metadata: { ...meta, oldHash: e.args.oldHash, newHash: e.args.newHash, reason },
      };
    }
    case "ExhibitionScheduled":
      return {
        ...base,
        event_type: "exhibited",
        label: EXHIBITION_LABEL.Scheduled,
        metadata: { ...meta, exhibitionId: e.exhibitionId, slotId: e.args.slotId, startAt: e.args.startAt, endAt: e.args.endAt, status: "Scheduled" },
      };
    case "ExhibitionStatusChanged": {
      const status = EXHIBITION_STATUS[Number(e.args.status)] ?? `status-${e.args.status}`;
      return {
        ...base,
        event_type: "exhibited",
        label: EXHIBITION_LABEL[status] ?? `Exhibition set to ${status} on-chain`,
        metadata: { ...meta, exhibitionId: e.exhibitionId, status },
      };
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
  /** Security events read in this run, oldest first (also stored). */
  security: SecurityEvent[];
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
  const result: IndexerResult = { from, to: from - 1, events: 0, inserted: 0, skipped: 0, security: [] };

  if (cursor !== null) {
    const saved = await store.getCursorHash();
    if (saved && (await chain.blockHash(cursor)) !== saved) return { ...result, reorgAt: cursor };
  }

  for (let i = 0; i < maxChunks && from <= safeHead; i++) {
    const to = Math.min(from + chunk - 1, safeHead);
    // Hash first: a reorg landing after this line leaves the old hash stored, so the next run catches it.
    const toHash = await chain.blockHash(to);
    const byOrder = <T extends { blockNumber: number; logIndex: number }>(a: T, b: T) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex;
    const events = (await chain.events(from, to)).sort(byOrder);
    const security = chain.securityEvents ? (await chain.securityEvents(from, to)).sort(byOrder) : [];

    // A status change names only the exhibition: take its token from a schedule in this
    // range, else from what the app scheduled. One the app never scheduled is skipped.
    const exhibitionToken = new Map<string, string>();
    for (const e of events) if (e.name === "ExhibitionScheduled" && e.exhibitionId) exhibitionToken.set(e.exhibitionId, e.tokenId);
    const unknownExhibitions = [
      ...new Set(events.filter((e) => e.name === "ExhibitionStatusChanged" && e.exhibitionId && !exhibitionToken.has(e.exhibitionId)).map((e) => e.exhibitionId!)),
    ];
    if (unknownExhibitions.length && store.resolveExhibitions) {
      for (const [ex, token] of await store.resolveExhibitions(unknownExhibitions)) exhibitionToken.set(ex, token);
    }
    const tokenOf = (e: ChainEvent) => (e.name === "ExhibitionStatusChanged" ? (exhibitionToken.get(e.exhibitionId ?? "") ?? "") : e.tokenId);

    const known = await store.resolveArtworks([...new Set(events.map(tokenOf).filter(Boolean))]);

    const rows: ProvenanceInsert[] = [];
    for (const e of events) {
      const artworkId = known.get(tokenOf(e));
      if (!artworkId) {
        result.skipped++;
        continue;
      }
      rows.push(toProvenance(e, artworkId, opts.newId()));
    }
    const securityRows: SecurityInsert[] = security.map((s) => ({
      id: opts.newId(),
      contract: s.contract,
      address: s.address.toLowerCase(),
      event_name: s.name,
      args: s.args,
      tx_hash: s.txHash,
      log_index: s.logIndex,
      block_number: s.blockNumber,
    }));

    result.inserted += await store.apply(rows, to, toHash, securityRows);
    result.security.push(...security);
    result.events += events.length;
    result.to = to;
    from = to + 1;
  }
  return result;
}
