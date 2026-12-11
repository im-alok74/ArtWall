import { afterEach, describe, expect, it, vi } from "vitest";

const { sweep } = vi.hoisted(() => ({ sweep: vi.fn(async () => 4) }));
vi.mock("@/features/offers/wishlist", () => ({ sweepWishlistPriceChanges: sweep }));
vi.mock("@/features/physical-wall/notifications", () => ({ alertAdmins: vi.fn() }));

import { GET } from "@/app/api/cron/wishlist-price-sweep/route";

const req = (auth?: string) => new Request("http://x/api/cron/wishlist-price-sweep", { headers: auth ? { authorization: auth } : {} });

describe("GET /api/cron/wishlist-price-sweep", () => {
  afterEach(() => {
    sweep.mockClear();
    vi.restoreAllMocks();
    delete process.env.CRON_SECRET;
  });

  it("rejects a request without the cron secret and does not run the sweep", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    process.env.CRON_SECRET = "s3cret";
    expect((await GET(req())).status).toBe(401);
    expect((await GET(req("Bearer wrong"))).status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
  });

  it("runs the sweep with the secret and reports how many it queued", async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    process.env.CRON_SECRET = "s3cret";
    const res = await GET(req("Bearer s3cret"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ processed: 4 });
    expect(sweep).toHaveBeenCalledTimes(1);
  });
});
