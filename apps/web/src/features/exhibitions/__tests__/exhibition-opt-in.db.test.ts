import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { addArtworkToExhibition, createExhibition, publishExhibition } from "@/features/exhibitions/actions";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeTestData);

const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);

describe("per-artwork exhibition opt-in", () => {
  it("an opted-out work cannot be added to an exhibition; flipping it back allows it", async () => {
    const owner = await makeUser();
    actAs(owner);
    const art = await makeArtwork(owner.id);
    const exh = await createExhibition({ title: `betest ${tid("show")}`, startDate: "2033-01-01", endDate: "2033-01-31", kind: "virtual" });
    expect(exh.ok).toBe(true);
    const exhId = (exh as { ok: true; data: string }).data;

    await q(`update artworks set exhibition_opt_in = false where id = $1`, [art]);
    expect(errorOf(await addArtworkToExhibition(exhId, art))).toMatch(/not be exhibited/);
    expect(await q(`select 1 from exhibition_artworks where artwork_id = $1`, [art])).toHaveLength(0);

    await q(`update artworks set exhibition_opt_in = true where id = $1`, [art]);
    expect((await addArtworkToExhibition(exhId, art)).ok).toBe(true);

    // Opting out after it was added stops the show being published.
    await q(`update artworks set exhibition_opt_in = false where id = $1`, [art]);
    expect(errorOf(await publishExhibition(exhId))).toMatch(/not be exhibited/);
    await q(`update artworks set exhibition_opt_in = true where id = $1`, [art]);
    expect((await publishExhibition(exhId)).ok).toBe(true);
  });
});
