/**
 * Chain settings that must be right before the server takes traffic. Pure, so
 * it is unit tested; src/instrumentation.ts runs it once at startup and stops
 * the server on a problem, instead of the first NFC bind failing for a user.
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

export class ChainStartupError extends Error {
  constructor(readonly problems: string[]) {
    super(`chain configuration: ${problems.join(" ")}`);
    this.name = "ChainStartupError";
  }
}

/** Throws when the chain settings are unsafe to start with. */
export function assertChainStartup(env: Env): void {
  const problems = chainStartupProblems(env);
  if (problems.length > 0) throw new ChainStartupError(problems);
}
