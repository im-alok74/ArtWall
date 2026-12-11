import type { Metadata } from "next";
import Link from "next/link";

import { CloudinaryImage as Image } from "@/components/media/cloudinary-image";
import { requireBuyerPage } from "@/features/orders/authorize";
import { getOwnedWorks } from "@/features/orders/data";
import { formatINR } from "@/features/physical-wall/money";

export const metadata: Metadata = { title: "Your collection", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

export default async function OwnedCollectionPage() {
  const buyer = await requireBuyerPage("/collection");
  const works = await getOwnedWorks(buyer.id);

  return (
    <div className="mx-auto max-w-5xl px-6 py-12">
      <h1 className="font-heading text-display">Your collection</h1>
      {works.length === 0 ? (
        <p className="text-ink-muted mt-6">
          Works you buy appear here. <Link href="/discover" className="underline">Discover artworks</Link>.
        </p>
      ) : (
        <ul className="mt-8 grid grid-cols-2 gap-6 sm:grid-cols-3">
          {works.map((w) => {
            const picture = (
              <div className="bg-band relative aspect-[4/3] overflow-hidden rounded-lg">
                {w.imageUrl ? (
                  <Image src={w.imageUrl} alt={w.title} fill sizes="(min-width:640px) 33vw, 50vw" className="object-cover" />
                ) : (
                  <div className="text-ink-muted flex h-full items-center justify-center text-xs">No image</div>
                )}
              </div>
            );
            return (
              <li key={w.itemId} className="wrap-anywhere">
                {w.artworkId ? <Link href={`/artwork/${w.artworkId}`} aria-label={w.title}>{picture}</Link> : picture}
                <h2 className="mt-3 text-sm font-medium">{w.title}</h2>
                {w.artistName && <p className="text-ink-muted text-xs">{w.artistName}</p>}
                <p className="mt-1 text-xs font-medium">Paid {formatINR(w.pricePaidPaise)}</p>
                <p className="mt-1 flex gap-3 text-sm">
                  <Link href={`/orders/${w.orderNumber}`} className="underline">Order</Link>
                  {w.certificateHash && (
                    <Link href={`/verify/${w.certificateHash}`} className="underline">Certificate</Link>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
