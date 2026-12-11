import { notFound } from "next/navigation";

import { getArtworks } from "@/app/actions/artworks";
import { ArtworkForm } from "@/components/dashboard/artwork-form";
import { StudioPageHeader } from "@/components/dashboard/studio-shell";
import { RoyaltyPanel } from "@/features/royalty/panel";

export default async function EditArtworkPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // Owner-scoped list, so someone else's id is simply not found.
  const artwork = (await getArtworks()).find((item) => item.id === id);
  if (!artwork) notFound();

  return (
    <div className="flex flex-col gap-8">
      <StudioPageHeader eyebrow="Catalogue" title="Edit artwork" description={artwork.title} />
      <ArtworkForm artwork={artwork} />
      <RoyaltyPanel artworkId={artwork.id} />
    </div>
  );
}
