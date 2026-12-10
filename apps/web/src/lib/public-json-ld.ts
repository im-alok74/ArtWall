import { siteConfig } from "@/config/site";

/**
 * Structured data for the public exhibition and collection pages. Each builder
 * names the fields it copies, so an owner id or a price added to the input later
 * does not reach the markup.
 */

const abs = (path: string) => new URL(path, siteConfig.url).toString();

export function exhibitionJsonLd(
  id: string,
  e: { title: string; description: string | null; artistName: string; venue: string | null; startDate: string | null; endDate: string | null; artworks: { imageUrl: string | null }[] }
) {
  return {
    "@context": "https://schema.org",
    "@type": "ExhibitionEvent",
    name: e.title,
    description: e.description ?? undefined,
    url: abs(`/exhibitions/${id}`),
    startDate: e.startDate ?? undefined,
    endDate: e.endDate ?? undefined,
    location: e.venue ? { "@type": "Place", name: e.venue } : undefined,
    performer: { "@type": "Person", name: e.artistName },
    image: e.artworks.find((w) => w.imageUrl)?.imageUrl ?? undefined,
  };
}

export function collectionJsonLd(c: { slug: string; title: string; description: string | null; thesis: string | null; artworks: { imageUrl: string | null }[] }) {
  return {
    "@context": "https://schema.org",
    "@type": "CollectionPage",
    name: c.title,
    description: c.thesis ?? c.description ?? undefined,
    url: abs(`/collections/${c.slug}`),
    image: c.artworks.find((w) => w.imageUrl)?.imageUrl ?? undefined,
  };
}
