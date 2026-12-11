import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { addArtworkToExhibition, createExhibition, getPublicExhibition, publishExhibition } from "@/features/exhibitions/actions";
import { blockArtwork, listBlockedArtworks, unblockArtwork } from "@/features/physical-wall/actions/artwork-block";
import type { Result } from "@/features/physical-wall/action-state";

afterAll(purgeTestData);

function data<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const errorOf = (r: Result<unknown>) => (r.ok ? null : r.error);

// A virtual show: no binding or anchor gate, so only the block can refuse it.
const show = { startDate: "2033-01-01", endDate: "2033-01-31", kind: "virtual" as const };

describe("blocked artwork", () => {
  it("only a content admin can block", async () => {
    const owner = await makeUser();
    const art = await makeArtwork(owner.id);
    const plainAdmin = await makeUser("admin");
    for (const who of [owner, plainAdmin]) {
      actAs(who);
      expect((await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "staff review of the report" })).ok).toBe(false);
    }
  });

  it("needs a justification, which the audit row keeps with the user agent", async () => {
    const owner = await makeUser();
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const art = await makeArtwork(owner.id);
    actAs(admin);
    expect((await blockArtwork({ artworkId: art, reason: "reported as a copy" } as never)).ok).toBe(false);
    expect((await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "abc" })).ok).toBe(false);
    expect((await q(`select 1 from artwork_blocks where artwork_id = $1`, [art])).length).toBe(0);
    data(await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "checked the original source" }));
    const rows = await q<{ justification: string; user_agent: string }>(`select justification, user_agent from pw_audit_log where action = 'artwork.block' and subject_id = $1`, [art]);
    expect(rows).toEqual([{ justification: "checked the original source", user_agent: "vitest-agent/1.0" }]);
    expect((await unblockArtwork(art, "")).ok).toBe(false);
  });

  it("cannot be published, added or shown until the block is lifted", async () => {
    const owner = await makeUser();
    const admin = await makeUser("admin");
    await grantTestAdminRole(admin.id, "content_admin");
    const art = await makeArtwork(owner.id);

    actAs(owner);
    const exh = data(await createExhibition({ title: `betest ${tid("show")}`, ...show }));
    const other = data(await createExhibition({ title: `betest ${tid("show")}`, ...show }));
    data(await addArtworkToExhibition(exh, art));

    actAs(admin);
    data(await blockArtwork({ artworkId: art, reason: "reported as a copy", justification: "staff review of the report" }));
    expect(errorOf(await blockArtwork({ artworkId: art, reason: "reported again", justification: "staff review of the report" }))).toMatch(/already blocked/);
    expect((await listBlockedArtworks()).map((b) => b.artworkId)).toContain(art);

    actAs(owner);
    expect(await listBlockedArtworks()).toEqual([]);
    expect(errorOf(await publishExhibition(exh))).toMatch(/ARTWORK_BLOCKED/);
    expect(errorOf(await addArtworkToExhibition(other, art))).toMatch(/blocked/);
    await expect(
      q(`insert into exhibition_artworks (exhibition_id, artwork_id) values ($1, $2)`, [other, art])
    ).rejects.toThrow(/ARTWORK_BLOCKED/);

    actAs(admin);
    data(await unblockArtwork(art, "report withdrawn"));
    actAs(owner);
    data(await publishExhibition(exh));
    expect((await getPublicExhibition(exh))?.artworks).toHaveLength(1);
    // The public shape carries no internal ids or fields.
    const pub = (await getPublicExhibition(exh)) as Record<string, unknown>;
    for (const key of ["userId", "wallSlotId", "status"]) expect(pub).not.toHaveProperty(key);

    actAs(admin);
    data(await blockArtwork({ artworkId: art, reason: "confirmed copy", justification: "staff review of the report" }));
    expect((await getPublicExhibition(exh))?.artworks).toHaveLength(0);
  });
});
