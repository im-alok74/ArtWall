import { desc, eq } from "drizzle-orm";

import { RoyaltyRequestForm } from "@/features/royalty/request-form";
import { formatBps, MAX_ROYALTY_BPS } from "@/features/royalty/royalty";
import { db } from "@/lib/db/index";
import { artworkRoyalties, artworkRoyaltyRequests } from "@/lib/db/schema";

/** The artwork's royalty, its latest change, and a form to change it (0110, Bible §A2). */
export async function RoyaltyPanel({ artworkId }: { artworkId: string }) {
  let rows;
  try {
    rows = await Promise.all([
      db.select().from(artworkRoyalties).where(eq(artworkRoyalties.artworkId, artworkId)).limit(1),
      db
        .select()
        .from(artworkRoyaltyRequests)
        .where(eq(artworkRoyaltyRequests.artworkId, artworkId))
        .orderBy(desc(artworkRoyaltyRequests.createdAt))
        .limit(1),
    ]);
  } catch (error) {
    // Migration 0110 not applied yet: leave the rest of the page working.
    console.error("[royalty] Could not read royalties", error);
    return null;
  }
  const [[current], [latest]] = rows;
  const defaultBps = Number(process.env.CHAIN_DEFAULT_ROYALTY_BPS ?? 400);
  return (
    <section className="studio-card grid gap-3 p-6 md:p-8">
      <h2 className="text-lg font-medium">Resale royalty</h2>
      <p className="text-sm">
        Now: {formatBps(current?.royaltyBps ?? defaultBps)}
        {current ? "" : " (the default)"}. This is the royalty recorded on chain when the work is registered.
      </p>
      {latest && (
        <p className="text-sm">
          Your last change, to {formatBps(latest.royaltyBps)}, is {latest.status === "pending" ? "waiting for an admin (new receiving wallet)" : latest.status}
          {latest.reviewNote ? `: ${latest.reviewNote}` : "."}
        </p>
      )}
      {latest?.status !== "pending" && <RoyaltyRequestForm artworkId={artworkId} maxBps={MAX_ROYALTY_BPS} />}
    </section>
  );
}
