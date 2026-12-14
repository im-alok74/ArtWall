import { afterAll, expect, test } from "vitest";

import { computeProvenanceLevel } from "@/features/policy/levels";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);

test("P1 covers every issued certificate status; draft and revoked stay P0", async () => {
  const artist = await makeUser();
  const certified = async () => {
    const art = await makeArtwork(artist.id);
    const id = tid("coa");
    await q(`insert into coa_certificates (id, artwork_id, user_id, metadata_hash, status) values ($1, $2, $3, $1, 'draft')`, [id, art, artist.id]);
    return { art, id };
  };

  const draft = await certified();
  expect(await computeProvenanceLevel(draft.art)).toBe("P0");

  const pinned = await certified();
  await q(`update coa_certificates set status = 'metadata_pinned' where id = $1`, [pinned.id]);
  expect(await computeProvenanceLevel(pinned.art)).toBe("P1");

  await q(`update coa_certificates set status = 'revoked', revoked_at = now() where id = $1`, [pinned.id]);
  expect(await computeProvenanceLevel(pinned.art)).toBe("P0");
});
