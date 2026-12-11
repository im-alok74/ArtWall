import { afterAll, describe, expect, it } from "vitest";

import { makeProfile, makeUser, purgeTestData, q } from "@/test/fixtures";
import { getPublicArtistProfile, getPublishedArtistProfiles } from "@/lib/artist-profiles";

afterAll(purgeTestData);

describe("public artist profile shape", () => {
  it("never carries the linked wallet address", async () => {
    const artist = await makeUser();
    await makeProfile(artist.id, { published: true, wallet: "0x1111111111111111111111111111111111111111" });
    const [{ handle: h }] = await q<{ handle: string }>(`select handle from artist_profiles where "userId" = $1`, [artist.id]);

    const one = await getPublicArtistProfile(h);
    expect(one?.profile).toBeTruthy();
    expect(one?.profile).not.toHaveProperty("walletAddress");

    const list = await getPublishedArtistProfiles();
    expect(list.length).toBeGreaterThan(0);
    for (const row of list) expect(row).not.toHaveProperty("walletAddress");
  });
});
