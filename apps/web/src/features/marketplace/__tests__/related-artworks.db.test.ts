import { afterAll, expect, test } from "vitest";

import { relatedArtworks } from "@/features/marketplace/related";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

test("related works: same artist first, then category; never the current, blocked or private ones", async () => {
  const artist = await makeUser();
  await makeProfile(artist.id, { published: true });
  const other = await makeUser();
  await makeProfile(other.id, { published: true });
  const hidden = await makeUser();
  await makeProfile(hidden.id, { published: false });
  const category = tid("cat");
  const make = async (owner: string, opts: { isPublic?: boolean; category?: string } = {}) => {
    const id = await makeArtwork(owner, { isPublic: opts.isPublic });
    await q(`update artworks set category = $2 where id = $1`, [id, opts.category ?? category]);
    return id;
  };

  const current = await make(artist.id);
  const mine = await make(artist.id, { category: tid("cat") });
  const sameCategory = await make(other.id);
  const privateWork = await make(artist.id, { isPublic: false });
  const unpublished = await make(hidden.id);
  const unrelated = await make(other.id, { category: tid("cat") });
  const blocked = await make(artist.id);
  const admin = await makeUser("admin");
  await q(`insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, 'test block', $3)`, [tid("abk"), blocked, admin.id]);

  const ids = (await relatedArtworks(current)).map((w) => w.id);
  expect(ids).toEqual([mine, sameCategory]);
  for (const id of [current, privateWork, unpublished, unrelated, blocked]) expect(ids).not.toContain(id);
});
