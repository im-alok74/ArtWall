import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { createArtwork } from "@/app/actions/artworks";

afterAll(purgeTestData);

const image = () => `https://res.cloudinary.com/${process.env.CLOUDINARY_CLOUD_NAME}/image/upload/artwall/artwork/x.jpg`;

describe("artwork facts (weight, condition, edition, signed)", () => {
  it("are saved and read back; blank means not given", async () => {
    const artist = await makeUser();
    actAs(artist);
    const title = `betest ${tid("f")}`;
    const r = await createArtwork({
      title, imageUrl: image(), isPublic: false,
      weightGrams: "2500", condition: "excellent", editionSize: "50", editionNumber: "3", isSigned: true,
    });
    expect(r, JSON.stringify(r)).toEqual({ ok: true });
    const [row] = await q(`select weight_grams, condition, edition_size, edition_number, is_signed from artworks where title = $1`, [title]);
    expect(row).toEqual({ weight_grams: 2500, condition: "excellent", edition_size: 50, edition_number: 3, is_signed: true });

    const plain = `betest ${tid("f")}`;
    await createArtwork({ title: plain, imageUrl: image(), isPublic: false, weightGrams: "", condition: "" });
    const [none] = await q(`select weight_grams, condition, edition_size, edition_number, is_signed from artworks where title = $1`, [plain]);
    expect(none).toEqual({ weight_grams: null, condition: null, edition_size: null, edition_number: null, is_signed: false });
  });

  it("refuses an edition number above the size, in the action and in the database", async () => {
    const artist = await makeUser();
    actAs(artist);
    const bad = await createArtwork({ title: `betest ${tid("f")}`, imageUrl: image(), isPublic: false, editionSize: "10", editionNumber: "11" });
    expect(bad.ok).toBe(false);
    const alone = await createArtwork({ title: `betest ${tid("f")}`, imageUrl: image(), isPublic: false, editionNumber: "2" });
    expect(alone.ok).toBe(false);

    const art = await makeArtwork(artist.id);
    await expect(q(`update artworks set edition_size = 10, edition_number = 11 where id = $1`, [art])).rejects.toThrow(/artworks_edition_number_in_size/);
    await expect(q(`update artworks set weight_grams = 0 where id = $1`, [art])).rejects.toThrow(/artworks_weight_positive/);
    await expect(q(`update artworks set condition = 'broken' where id = $1`, [art])).rejects.toThrow(/artworks_condition_known/);
  });
});
