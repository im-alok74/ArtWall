/**
 * Next.js runs register() once when a server instance starts. Chain settings that
 * would break NFC binds are reported here (logged, admins alerted once) instead
 * of waiting for a user's bind to fail; they never stop the server
 * (features/blockchain/startup-check.ts). Node runtime only: the edge runtime
 * never queues chain writes.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { reportChainStartup } = await import("@/features/blockchain/startup-check");
  await reportChainStartup(process.env, async (key, subject, body) => {
    const { alertAdmins } = await import("@/features/physical-wall/notifications");
    await alertAdmins(key, subject, body);
  });
}
