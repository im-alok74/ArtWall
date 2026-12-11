import { runCron } from "@/lib/cron";
import { runOutbox } from "@/features/blockchain/outbox-core";
import { pgOutboxStore } from "@/features/blockchain/outbox-store";
import { outboxChainConfig, viemOutboxChain } from "@/features/blockchain/outbox-chain";
import { alertAdmins } from "@/features/physical-wall/notifications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Drains chain_outbox: submits due writes, tracks submitted ones to
 * confirmation, retries with backoff, dead-letters at max attempts. With the
 * contracts or the operator key not configured it does nothing (rows stay
 * queued, nothing is lost) and says so in the response.
 */
export async function GET(request: Request) {
  return runCron("chain-outbox", request, async () => {
    const cfg = outboxChainConfig();
    if (!cfg) return { processed: 0, skipped: "chain not configured" };
    const now = new Date();
    const r = await runOutbox(pgOutboxStore(), await viemOutboxChain(cfg), now);
    if (r.capped > 0) {
      // One alert per UTC day: alertAdmins dedupes on the key.
      const day = now.toISOString().slice(0, 10);
      await alertAdmins(
        `chain-outbox.daily-cap:${day}`,
        "Chain writes hit the daily cap",
        `A contract's daily write cap was reached on ${day} (UTC). ${r.capped} write(s) will retry just after midnight UTC without losing an attempt. If real volume is this high, the Safe can raise the cap with setDailyWriteCap. If you did not expect it, follow "Daily cap used up" in docs/runbooks/chain-testnet-deploy.md: a leaked operator key may be spending it.`,
      );
    }
    for (const m of r.mismatches) {
      // Once per row: the key is the row's idempotency key.
      await alertAdmins(
        `chain-outbox.registered-mismatch:${m.key}`,
        "Artwork already registered on chain with different details",
        `${m.message}. The write was marked confirmed because the token id is taken. Check the token on the explorer; an admin royalty change since registration explains a royalty difference, anything else needs a person.`,
      );
    }
    const { mismatches, ...rest } = r;
    return { processed: r.submitted + r.confirmed, ...rest, mismatches: mismatches.length };
  });
}
