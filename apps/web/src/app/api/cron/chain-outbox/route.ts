import { runCron } from "@/lib/cron";
import { runOutbox } from "@/features/blockchain/outbox-core";
import { pgOutboxStore } from "@/features/blockchain/outbox-store";
import { ChainConfigError, kindsFor, outboxChainConfig, verifyOutboxContracts, viemOutboxChain } from "@/features/blockchain/outbox-chain";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { pipelineState } from "@/features/blockchain/pipeline-pause";
import { chainStartupProblems } from "@/features/blockchain/startup-check";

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
    // 0111: an admin paused the pipeline. Nothing is sent; queued writes wait.
    const pause = await pipelineState();
    if (pause.paused) return { processed: 0, skipped: "paused", reason: pause.reason };
    // Settings incomplete (reported at startup): chain writes are off, nothing is sent.
    const startup = process.env.CHAIN_OUTBOX_ENABLED === "true" ? chainStartupProblems(process.env) : [];
    if (startup.length > 0) return { processed: 0, skipped: "chain writes disabled", problems: startup };
    const now = new Date();
    const day = now.toISOString().slice(0, 10);
    let cfg: ReturnType<typeof outboxChainConfig>;
    try {
      cfg = outboxChainConfig();
    } catch (err) {
      if (!(err instanceof ChainConfigError)) throw err;
      // §118 allowlist: sign nothing until the addresses are fixed. One alert per day.
      await alertAdmins(
        `chain-outbox.allowlist:${day}`,
        "Chain writes stopped: contract addresses failed the allowlist",
        `Nothing was sent to the chain. Problems: ${err.problems.join("; ")}. Fix the address variables or CHAIN_ALLOWED_CONTRACTS (see "Contract allowlist" in docs/runbooks/chain-testnet-deploy.md). Queued writes are kept and go out once this passes.`,
      );
      return { processed: 0, skipped: "allowlist", problems: err.problems };
    }
    if (!cfg) return { processed: 0, skipped: "chain not configured" };
    const problems = await verifyOutboxContracts(cfg);
    if (problems.length > 0) {
      await alertAdmins(
        `chain-outbox.contract-check:${day}`,
        "Chain writes stopped: a contract failed its on-chain check",
        `Nothing was sent to the chain. ${problems.join("; ")}. Check the address variables against contracts/deployments/<chainid>.json and the operator's roles (see "Contract allowlist" in docs/runbooks/chain-testnet-deploy.md).`,
      );
      return { processed: 0, skipped: "contract check", problems };
    }
    const r = await runOutbox(pgOutboxStore(), await viemOutboxChain(cfg), now, { kinds: kindsFor(cfg) });
    if (r.capped > 0) {
      // One alert per UTC day: alertAdmins dedupes on the key.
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
