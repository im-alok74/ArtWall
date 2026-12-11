import { runCron } from "@/lib/cron";
import { sweepWishlistPriceChanges } from "@/features/offers/wishlist";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Wishlist price-change sweep (Bible §16/§17): queues one notification per saved work whose price
 * moved since the saver was last told. The sweep only writes to the pw_notifications outbox;
 * mail goes out later through deliver-notifications. Idempotent: a per-save price watermark
 * means a second run the same day queues nothing new.
 */
export async function GET(request: Request) {
  return runCron("wishlist-price-sweep", request, async () => ({ processed: await sweepWishlistPriceChanges() }));
}
