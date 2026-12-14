import { afterAll, expect, test } from "vitest";

import { listSavedArtworks } from "@/features/social/actions";
import { actAs } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

test("the wishlist lists only the viewer's saves and gives only a title for unavailable works", async () => {
  const artist = await makeUser();
  await makeProfile(artist.id, { published: true });
  const [open, sold, hidden, blocked, notMine] = [
    await makeArtwork(artist.id, { pricePaise: 500_000 }),
    await makeArtwork(artist.id),
    await makeArtwork(artist.id, { isPublic: false }),
    await makeArtwork(artist.id),
    await makeArtwork(artist.id),
  ];
  await q(`update artworks set status = 'sold' where id = $1`, [sold]);
  const admin = await makeUser("admin");
  await q(`insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, 'test block', $3)`, [tid("abk"), blocked, admin.id]);

  const buyer = await makeUser();
  const stranger = await makeUser();
  for (const id of [open, sold, hidden, blocked]) {
    await q(`insert into artwork_saves (user_id, artwork_id) values ($1, $2)`, [buyer.id, id]);
  }
  await q(`insert into artwork_saves (user_id, artwork_id) values ($1, $2)`, [stranger.id, notMine]);

  actAs(buyer);
  const saved = await listSavedArtworks();
  const byId = new Map(saved.map((s) => [s.id, s]));
  expect([...byId.keys()].sort()).toEqual([open, sold, hidden, blocked].sort());
  expect(byId.get(open)!.item).toMatchObject({ id: open, pricePaise: 500_000 });
  for (const id of [sold, hidden, blocked]) {
    expect(Object.keys(byId.get(id)!).sort()).toEqual(["id", "item", "title"]);
    expect(byId.get(id)!.item).toBeNull();
  }
});
