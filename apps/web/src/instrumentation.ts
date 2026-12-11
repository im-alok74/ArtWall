/**
 * Next.js runs register() once when a server instance starts. Fail fast on
 * chain settings that would otherwise only break when a user binds an NFC tag
 * (features/blockchain/startup-check.ts). Node runtime only: the edge runtime
 * never queues chain writes.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { assertChainStartup } = await import("@/features/blockchain/startup-check");
  assertChainStartup(process.env);
}
