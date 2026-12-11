import type { Metadata } from "next";
import { and, desc, eq, inArray } from "drizzle-orm";
import type { Address } from "viem";

import { Page, Stat, Table } from "@/features/blockchain-admin/ui";
import { tokenIdFor } from "@/features/blockchain/sale-chain";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { RoyaltyReviewButtons } from "@/features/royalty/review-buttons";
import { formatBps, MAX_ROYALTY_BPS, safeSetRoyaltyCall } from "@/features/royalty/royalty";
import { RoyaltyRequestForm } from "@/features/royalty/request-form";
import { db } from "@/lib/db/index";
import { artworkRoyalties, artworkRoyaltyRequests, artworks, chainOutbox, mintCommitments } from "@/lib/db/schema";

export const metadata: Metadata = { title: "Royalties", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const DEFAULT_BPS = () => Number(process.env.CHAIN_DEFAULT_ROYALTY_BPS ?? 400);

/**
 * 0101: royalty change requests. Approve or reject; an approved royalty is what
 * the artwork's next on-chain registration uses. For an artwork already on
 * chain, the Safe must also call setRoyalty (admin-only on chain): the call is
 * shown ready for the Safe Transaction Builder.
 */
export default async function RoyaltiesPage() {
  await requireAnyAdminRolePage(["blockchain_admin"], "/physical-wall/admin/console/blockchain-admin/royalties");

  const [pending, approved] = await Promise.all([
    db
      .select({ r: artworkRoyaltyRequests, title: artworks.title })
      .from(artworkRoyaltyRequests)
      .innerJoin(artworks, eq(artworks.id, artworkRoyaltyRequests.artworkId))
      .where(eq(artworkRoyaltyRequests.status, "pending"))
      .orderBy(artworkRoyaltyRequests.createdAt)
      .limit(100),
    db
      .select({ a: artworkRoyalties, title: artworks.title })
      .from(artworkRoyalties)
      .innerJoin(artworks, eq(artworks.id, artworkRoyalties.artworkId))
      .orderBy(desc(artworkRoyalties.updatedAt))
      .limit(100),
  ]);

  const currentOf = new Map(approved.map(({ a }) => [a.artworkId, a.royaltyBps]));
  // Which approved artworks are already registered on chain (their register write is confirmed).
  const keys = approved.map(({ a }) => `artwork:${tokenIdFor(a.artworkId)}`);
  const registered = keys.length
    ? await db
        .select({ key: chainOutbox.idempotencyKey, payload: chainOutbox.payload, status: chainOutbox.status, kind: chainOutbox.kind })
        .from(chainOutbox)
        .where(inArray(chainOutbox.idempotencyKey, keys))
    : [];
  type Reg = { status: string; kind: string; royaltyReceiver?: string; owner?: string; royaltyBps?: number };
  const registeredByKey = new Map<string, Reg>(
    registered.map((r) => [r.key, { status: r.status, kind: r.kind, ...(r.payload as Omit<Reg, "status" | "kind">) }]),
  );
  const registry = process.env.ARTWORK_REGISTRY_ADDRESS as Address | undefined;
  // A lazy-minted artwork registers with its commitment's royalty, which may predate the approval.
  const proofArtworks = approved.filter(({ a }) => registeredByKey.get(`artwork:${tokenIdFor(a.artworkId)}`)?.kind === "artwork_register_proof").map(({ a }) => a.artworkId);
  const commitments = proofArtworks.length
    ? await db
        .select({
          artworkId: mintCommitments.artworkId,
          wallet: mintCommitments.walletAddress,
          receiver: mintCommitments.royaltyReceiver,
          bps: mintCommitments.erc2981RoyaltyBps,
        })
        .from(mintCommitments)
        .where(and(inArray(mintCommitments.artworkId, proofArtworks), eq(mintCommitments.leafVersion, 2)))
    : [];
  const commitmentOf = new Map(commitments.map((c) => [c.artworkId, { receiver: (c.receiver ?? c.wallet) as Address | null, bps: c.bps }]));

  return (
    <Page
      title="Royalties"
      scope="Artwork royalties, up to the contract's 10% cap. An artist's change of rate applies at once (Bible §A2); a change of receiving wallet waits here for a Blockchain Admin. The approved royalty is used when the artwork is registered on chain. For an artwork already on chain, the Safe applies a change with the setRoyalty call shown below; this page cannot send it."
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Waiting for review" value={pending.length} />
        <Stat label="Approved royalties" value={approved.length} />
        <Stat label="Default royalty" value={formatBps(DEFAULT_BPS())} />
      </div>

      <Table
        title="Waiting for review"
        head={["Artwork", "Now", "Asked for", "Receiver", "Reason", "Asked", ""]}
        empty="No royalty requests are waiting."
        rows={pending.map(({ r, title }) => [
          title,
          formatBps(currentOf.get(r.artworkId) ?? DEFAULT_BPS()),
          formatBps(r.royaltyBps),
          <span key="w" className="font-mono text-xs">{r.receiverAddress ?? "artist's on-chain address"}</span>,
          r.reason,
          new Date(r.createdAt).toLocaleString("en-IN"),
          <RoyaltyReviewButtons key="b" id={r.id} summary={`${formatBps(r.royaltyBps)} for "${title}"`} />,
        ])}
      />

      <Table
        title="Approved"
        head={["Artwork", "Royalty", "On chain", "Safe call (to / data)"]}
        empty="No approved royalties yet."
        rows={approved.map(({ a, title }) => {
          const reg = registeredByKey.get(`artwork:${tokenIdFor(a.artworkId)}`);
          const receiver = (a.receiverAddress ?? reg?.royaltyReceiver ?? reg?.owner) as Address | undefined;
          let call: string = "Applies when the artwork is registered on chain.";
          if (reg?.kind === "artwork_register_proof") {
            // Registered with the commitment's royalty and receiver; the approval may have come after it.
            const c = commitmentOf.get(a.artworkId);
            const target = (a.receiverAddress ?? c?.receiver ?? undefined) as Address | undefined;
            const matches = c && c.bps === a.royaltyBps && (!a.receiverAddress || a.receiverAddress.toLowerCase() === c.receiver?.toLowerCase());
            if (matches) call = reg.status === "confirmed" ? "Registered with this royalty." : "Queued with this royalty.";
            else if (reg.status !== "confirmed") call = "Lazy-minted with an earlier royalty; once registered, the Safe call appears here.";
            else if (registry && target) {
              const tx = safeSetRoyaltyCall(registry, tokenIdFor(a.artworkId), target, a.royaltyBps);
              call = `${tx.to} / ${tx.data}`;
            } else call = "Registered; set ARTWORK_REGISTRY_ADDRESS to show the Safe call.";
          } else if (reg && reg.status !== "confirmed") {
            call = reg.royaltyBps === a.royaltyBps ? "Queued with this royalty." : "Queued with the earlier royalty; once registered, the Safe call appears here.";
          } else if (reg && registry && receiver) {
            if (reg.royaltyBps === a.royaltyBps && (!a.receiverAddress || a.receiverAddress.toLowerCase() === reg.royaltyReceiver?.toLowerCase())) {
              call = "Registered with this royalty.";
            } else {
              const tx = safeSetRoyaltyCall(registry, tokenIdFor(a.artworkId), receiver, a.royaltyBps);
              call = `${tx.to} / ${tx.data}`;
            }
          } else if (reg) {
            call = "Registered; set ARTWORK_REGISTRY_ADDRESS to show the Safe call.";
          }
          return [
            title,
            formatBps(a.royaltyBps),
            !reg ? "not yet" : reg.status === "confirmed" ? "registered" : reg.status,
            <span key="c" className="break-all font-mono text-xs">{call}</span>,
          ];
        })}
      />
      <section className="grid gap-2">
        <h2 className="text-base font-medium">Set a royalty</h2>
        <p className="text-sm">As a Blockchain Admin your change applies at once, receiver included, and is audited.</p>
        <RoyaltyRequestForm maxBps={MAX_ROYALTY_BPS} />
      </section>
    </Page>
  );
}
