import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ArtworkTile } from "@/features/home/artwork-card";
import { listSavedArtworks } from "@/features/social/actions";
import { RemoveSavedButton } from "@/features/social/remove-saved-button";
import { getSessionUser } from "@/lib/session";
import { signInRedirectPath } from "@/lib/sign-in-redirect";

export const metadata: Metadata = { title: "Your wishlist", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function WishlistPage() {
  if (!(await getSessionUser())) redirect(signInRedirectPath("/wishlist"));
  const saved = await listSavedArtworks();

  return (
    <div className="mx-auto max-w-5xl px-6 py-12">
      <h1 className="font-heading text-display">Your wishlist</h1>
      {saved.length === 0 ? (
        <p className="text-ink-muted mt-6">
          Nothing saved yet. <Link href="/discover" className="underline">Discover artworks</Link>.
        </p>
      ) : (
        <ul className="mt-8 grid grid-cols-2 gap-6 sm:grid-cols-3">
          {saved.map((s) => (
            <li key={s.id}>
              {s.item ? (
                <ArtworkTile item={s.item} sizes="(min-width:640px) 33vw, 50vw" />
              ) : (
                <>
                  <div className="bg-band text-ink-muted flex aspect-[4/3] items-center justify-center rounded-lg text-sm">Unavailable</div>
                  <p className="mt-3 text-sm font-medium wrap-anywhere">{s.title}</p>
                </>
              )}
              <RemoveSavedButton artworkId={s.id} title={s.title} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
