import { afterAll, expect, test } from "vitest";

import { discoverArtworks } from "@/features/marketplace/actions";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

test("certified and on-exhibition filters keep only matching, unblocked works", async () => {
  const artist = await makeUser();
  await makeProfile(artist.id, { published: true });
  const category = tid("cat");
  const make = async () => {
    const id = await makeArtwork(artist.id);
    await q(`update artworks set category = $2 where id = $1`, [id, category]);
    return id;
  };
  const certify = async (artworkId: string, status: "draft" | "issued") => {
    const id = tid("coa");
    await q(`insert into coa_certificates (id, artwork_id, user_id, metadata_hash, status) values ($1, $2, $3, $1, 'draft')`, [id, artworkId, artist.id]);
    if (status === "issued") await q(`update coa_certificates set status = 'issued', issued_at = now() where id = $1`, [id]);
  };
  const exhibit = async (artworkId: string, status: string, kind = "physical") => {
    const id = tid("exh");
    await q(`insert into exhibitions (id, user_id, title, status, kind) values ($1, $2, 'Show', $3, $4)`, [id, artist.id, status, kind]);
    await q(`insert into exhibition_artworks (exhibition_id, artwork_id) values ($1, $2)`, [id, artworkId]);
  };

  const [certified, draftCert, shown, paused, virtual, both, blocked] = [await make(), await make(), await make(), await make(), await make(), await make(), await make()];
  await certify(certified, "issued");
  await certify(draftCert, "draft");
  await exhibit(shown, "published");
  await exhibit(paused, "paused");
  await exhibit(virtual, "published", "virtual");
  for (const id of [both, blocked]) {
    await certify(id, "issued");
    await exhibit(id, "published");
  }
  const admin = await makeUser("admin");
  await q(`insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, 'test block', $3)`, [tid("abk"), blocked, admin.id]);

  const ids = async (f: { certified?: boolean; onExhibition?: boolean }) => (await discoverArtworks({ category, ...f })).items.map((i) => i.id).sort();
  expect(await ids({ certified: true })).toEqual([certified, both].sort());
  expect(await ids({ onExhibition: true })).toEqual([shown, both].sort());
  expect(await ids({ certified: true, onExhibition: true })).toEqual([both]);
  expect(await ids({})).toHaveLength(6);
});
