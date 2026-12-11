/**
 * Chain settings that must be right before the app queues chain writes. Pure,
 * so it is unit tested. A problem never stops the site: src/instrumentation.ts
 * logs it and alerts the admins once at startup, chainOutboxEnabled() then
 * treats the outbox as off, the chain-outbox cron reports chain writes as
 * disabled, and an NFC bind is refused with a clear message.
 */
export type Env = Readonly<Record<string, string | undefined>>;

export function chainStartupProblems(env: Env): string[] {
  if (env.CHAIN_OUTBOX_ENABLED !== "true") return [];
  const problems: string[] = [];
  const key = env.CHAIN_NFC_HASH_KEY ?? "";
  // Same rule as nfcUidCommitment: the on-chain chip commitment is an HMAC under this key.
  if (key.length < 32) {
    problems.push(
      key === ""
        ? "CHAIN_NFC_HASH_KEY is not set but CHAIN_OUTBOX_ENABLED=true: NFC tag binds would fail. Set 32+ random characters (openssl rand -hex 32), and never rotate it."
        : "CHAIN_NFC_HASH_KEY is shorter than 32 characters but CHAIN_OUTBOX_ENABLED=true.",
    );
  }
  return problems;
}

/** CHAIN_OUTBOX_ENABLED is "true" but a setting it needs is wrong, so chain writes are off. */
export function chainOutboxMisconfigured(env: Env): boolean {
  return env.CHAIN_OUTBOX_ENABLED === "true" && chainStartupProblems(env).length > 0;
}

/** Shown to someone binding an NFC tag while the chain settings are wrong. */
export const NFC_BIND_DISABLED_MESSAGE =
  "NFC tags can't be bound right now because the chain settings are incomplete. The admins have been told; please try again later.";

/**
 * Run once at server start: log and alert on a problem, never throw. Returns the
 * problems so the caller (and tests) can see what was found.
 */
export async function reportChainStartup(env: Env, alert: (key: string, subject: string, body: string) => Promise<void>): Promise<string[]> {
  const problems = chainStartupProblems(env);
  if (problems.length === 0) return problems;
  console.error(JSON.stringify({ level: "alert", key: "chain-config.startup", problems }));
  try {
    // One alert per admin for this problem, however many instances start (alertAdmins dedupes on the key).
    await alert(
      `chain-config.startup:${problems.join("|")}`,
      "Chain writes are off: settings incomplete",
      `${problems.join(" ")} Until it is fixed, no chain writes are queued or sent and NFC tags cannot be bound; the rest of the site works. See "Wire the web app" in docs/runbooks/chain-testnet-deploy.md.`,
    );
  } catch (error) {
    console.error("[chain] could not alert admins about the chain settings", error);
  }
  return problems;
}
