import "server-only";

import { discoverArtworks, type MarketplaceFilters, type MarketplacePage } from "@/features/marketplace/actions";
import { cachedCatalog, type Cached } from "@/lib/catalog-cache";

/**
 * `discoverArtworks` behind the catalogue cache. A failed read is thrown inside
 * the cache, so it is never stored, then handed back as `failed`: otherwise one
 * database blip is served to everyone as an empty catalogue for the whole TTL.
 */
export function cachedDiscover(key: string, revalidateSeconds: number) {
  const load = cachedCatalog(
    async (filters: MarketplaceFilters) => {
      const page = await discoverArtworks(filters);
      if (page.failed) throw new Error("catalogue unavailable");
      return page;
    },
    key,
    revalidateSeconds
  );
  return (filters: MarketplaceFilters): Promise<Cached<MarketplacePage>> =>
    load(filters).catch(() => ({ items: [], nextCursor: null, failed: true }));
}
