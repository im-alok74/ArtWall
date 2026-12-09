import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { listMyOfferThreads, type OfferThreadView } from "@/features/offers/actions";
import { OfferActions } from "@/features/offers/offer-actions";
import { formatINR } from "@/features/physical-wall/money";
import { getSessionUser } from "@/lib/session";
import { signInRedirectPath } from "@/lib/sign-in-redirect";

export const metadata: Metadata = { title: "Your offers", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

function statusLabel(thread: OfferThreadView, now: Date): string {
  if (thread.status === "pending") {
    if (thread.expiresAt <= now) return "Expired";
    return thread.viewerCanRespond ? "Waiting for you" : "Waiting for a reply";
  }
  return thread.status.charAt(0).toUpperCase() + thread.status.slice(1);
}

export default async function OffersPage() {
  if (!(await getSessionUser())) redirect(signInRedirectPath("/offers"));
  const threads = await listMyOfferThreads();
  const now = new Date();

  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="font-heading text-display">Your offers</h1>
      {threads.length === 0 ? (
        <p className="text-ink-muted mt-6">
          No offers yet. <Link href="/discover" className="underline">Discover artworks</Link>.
        </p>
      ) : (
        threads.map((thread) => {
          const live = thread.messages[thread.messages.length - 1];
          return (
            <section key={thread.threadId} className="border-hairline mt-8 rounded-md border p-4" data-testid="offer-thread">
              <div className="flex items-baseline justify-between gap-4">
                <h2 className="font-heading text-card">
                  <Link href={`/artwork/${thread.artworkId}`} className="hover:underline">
                    {thread.artworkTitle}
                  </Link>
                </h2>
                <span className="text-sm font-medium">{statusLabel(thread, now)}</span>
              </div>
              <p className="text-ink-muted text-xs">
                {thread.viewerSide === "seller" ? "Offer on your work" : "Your offer"} · valid until{" "}
                {thread.expiresAt.toLocaleDateString("en-IN")}
              </p>
              <ol className="mt-3 space-y-1 text-sm">
                {thread.messages.map((m) => (
                  <li key={m.round}>
                    <span className="font-medium">{m.authorSide === thread.viewerSide ? "You" : m.authorSide === "buyer" ? "Buyer" : "Artist"}</span>{" "}
                    {m.round === 0 ? "offered" : "countered with"} {formatINR(m.amountPaise)}
                    {m.message && <span className="text-ink-muted"> · “{m.message}”</span>}
                  </li>
                ))}
              </ol>
              {thread.status === "accepted" && (
                <div className="mt-3 text-sm">
                  <p>Agreed at {formatINR(live.amountPaise)}.</p>
                  {thread.viewerSide === "seller" && <p className="text-ink-muted">The buyer can pay online at this price.</p>}
                  {thread.payState === "pay" && thread.payUntil && (
                    <p className="mt-2">
                      <Link href={`/checkout?offer=${encodeURIComponent(thread.threadId)}`} className="studio-button">
                        Pay now {formatINR(live.amountPaise)}
                      </Link>{" "}
                      <span className="text-ink-muted">Pay by {thread.payUntil.toLocaleString("en-IN")}.</span>
                    </p>
                  )}
                  {thread.payState === "used" && <p className="text-ink-muted">Checkout started. Find it in your orders.</p>}
                  {thread.payState === "expired" && <p className="text-ink-muted">The time to pay at this price has passed.</p>}
                </div>
              )}
              {thread.viewerCanRespond && (
                <OfferActions threadId={thread.threadId} amountPaise={live.amountPaise} canCounter={thread.countersLeft > 0} />
              )}
            </section>
          );
        })
      )}
    </div>
  );
}
