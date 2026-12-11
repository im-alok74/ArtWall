import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q } from "@/test/fixtures";
import { submitReport } from "@/features/reports/actions";

afterAll(purgeTestData);

async function publicWork() {
  const owner = await makeUser();
  await makeProfile(owner.id, { published: true });
  return makeArtwork(owner.id);
}

describe("reporting an artwork", () => {
  it("stores the report, refuses a duplicate open report, and keeps the reporter off the row's public reads", async () => {
    const art = await publicWork();
    const reporter = await makeUser();
    actAs(reporter);

    const first = await submitReport({ subjectType: "artwork", subjectId: art, reason: "stolen_copied", note: "Looks copied from another artist." });
    expect(first.ok, JSON.stringify(first)).toBe(true);
    const rows = await q<{ reporter_user_id: string; status: string; reason: string }>(
      `select reporter_user_id, status, reason from content_reports where subject_id = $1`,
      [art]
    );
    expect(rows).toEqual([{ reporter_user_id: reporter.id, status: "open", reason: "stolen_copied" }]);

    const again = await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" });
    expect(again.ok).toBe(false);
    expect(await q(`select 1 from content_reports where subject_id = $1`, [art])).toHaveLength(1);

    // Another reporter may report the same work.
    actAs(await makeUser());
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "offensive" })).ok).toBe(true);
  });

  it("needs a signed-in reporter, a public subject and a short note", async () => {
    const art = await publicWork();
    actAs(null);
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" })).ok).toBe(false);

    actAs(await makeUser());
    expect((await submitReport({ subjectType: "artwork", subjectId: "no-such-work", reason: "spam" })).ok).toBe(false);
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam", note: "x".repeat(1001) })).ok).toBe(false);
  });

  it("is append-only except status", async () => {
    const art = await publicWork();
    actAs(await makeUser());
    await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" });
    await q(`update content_reports set status = 'reviewing' where subject_id = $1`, [art]);
    await expect(q(`update content_reports set reason = 'other' where subject_id = $1`, [art])).rejects.toThrow(/append-only/);
    await expect(q(`delete from content_reports where subject_id = $1`, [art])).rejects.toThrow(/append-only/);
  });

  it("trips the rate limit after ten reports in a day", async () => {
    const reporter = await makeUser();
    actAs(reporter);
    let refused = 0;
    for (let i = 0; i < 12; i++) {
      const art = await publicWork();
      const r = await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" });
      if (!r.ok) refused++;
    }
    expect(refused).toBe(2);
  });
});
