import { runCron } from "@/lib/cron";
import { runIndexer } from "@/features/blockchain/indexer-core";
import { pgIndexerStore } from "@/features/blockchain/indexer-store";
import { indexerConfig, viemIndexerChain } from "@/features/blockchain/indexer-chain";
import { newId } from "@/features/physical-wall/actions/shared";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reads confirmed on-chain events and writes them to provenance_events. With the
 * contracts or CHAIN_INDEX_START_BLOCK not configured it does nothing.
 */
export async function GET(request: Request) {
  return runCron("chain-indexer", request, async () => {
    const cfg = indexerConfig();
    if (!cfg) return { processed: 0, skipped: "chain not configured" };
    const r = await runIndexer(pgIndexerStore(), viemIndexerChain(cfg.addresses), {
      startBlock: cfg.startBlock,
      newId: () => newId("prov"),
    });
    return { processed: r.inserted, ...r };
  });
}
