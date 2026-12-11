import { runCron } from "@/lib/cron";
import { runIndexer } from "@/features/blockchain/indexer-core";
import { pgIndexerStore } from "@/features/blockchain/indexer-store";
import { indexerConfig, viemIndexerChain } from "@/features/blockchain/indexer-chain";
import { newId } from "@/features/physical-wall/actions/shared";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { alertableSecurityEvents, securityAlert } from "@/features/blockchain/security-alert";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Reads confirmed on-chain events and writes them to provenance_events, and the
 * role, pause, upgrade and wiring changes from every contract to
 * chain_security_events with one admin alert per run. With the contracts or
 * CHAIN_INDEX_START_BLOCK not configured it does nothing.
 */
export async function GET(request: Request) {
  return runCron("chain-indexer", request, async () => {
    const cfg = indexerConfig();
    if (!cfg) return { processed: 0, skipped: "chain not configured" };
    const store = pgIndexerStore();
    const r = await runIndexer(store, viemIndexerChain(cfg.addresses), {
      startBlock: cfg.startBlock,
      newId: () => newId("prov"),
    });
    if (r.reorgAt !== undefined) {
      await alertAdmins(
        `chain-indexer.reorg:${r.reorgAt}`,
        "Chain indexer stopped: block reorganised",
        `Block ${r.reorgAt} changed after it was indexed. The indexer is paused until someone follows "Reorg" in docs/runbooks/chain-testnet-deploy.md.`,
      );
    }
    const roots = r.security.filter((e) => e.name === "RootPosted" || e.name === "RootCommitted").map((e) => e.args.root ?? "");
    const known = roots.length && store.knownRoots ? await store.knownRoots(roots) : new Set<string>();
    const alert = securityAlert(alertableSecurityEvents(r.security, known));
    if (alert) await alertAdmins(alert.key, alert.subject, alert.body);
    const { security, ...rest } = r;
    return { processed: r.inserted, errors: r.reorgAt === undefined ? 0 : 1, ...rest, securityEvents: security.length };
  });
}
