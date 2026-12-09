import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { grantTestAdminRole, makeArtwork, makeProfile, makeUser, purgeTestData, q } from "@/test/fixtures";
import { submitReport } from "@/features/reports/actions";
import { listContentReports, setReportStatus } from "@/features/physical-wall/actions/content-reports";

afterAll(purgeTestData);

describe("staff queue for content reports", () => {
  it("refuses non-staff, moves status along the allowed path with an audit row, keeps other columns immutable", async () => {
    const owner = await makeUser();
    await makeProfile(owner.id, { published: true });
    const art = await makeArtwork(owner.id);
    const reporter = await makeUser();
    actAs(reporter);
    expect((await submitReport({ subjectType: "artwork", subjectId: art, reason: "spam" })).ok).toBe(true);
    const [{ id }] = await q<{ id: string }>(`select id from content_reports where subject_id = $1`, [art]);

    // non-staff: list is empty, status change refused
    expect(await listContentReports()).toEqual([]);
    expect((await setReportStatus({ reportId: id, status: "reviewing" })).ok).toBe(false);
    const plainAdmin = await makeUser("admin");
    actAs(plainAdmin);
    expect((await setReportStatus({ reportId: id, status: "reviewing" })).ok).toBe(false);

    const staff = await makeUser("admin");
    await grantTestAdminRole(staff.id, "content_admin");
    actAs(staff);
    const listed = (await listContentReports()).find((r) => r.id === id);
    expect(listed?.reporterUserId).toBe(reporter.id);
    expect((await setReportStatus({ reportId: id, status: "dismissed" })).ok).toBe(false); // open -> dismissed not allowed
    expect((await setReportStatus({ reportId: id, status: "reviewing" })).ok).toBe(true);
    expect((await setReportStatus({ reportId: id, status: "actioned" })).ok).toBe(false); // no justification
    expect((await setReportStatus({ reportId: id, status: "actioned", justification: "work removed by owner" })).ok).toBe(true);
    expect((await setReportStatus({ reportId: id, status: "reviewing" })).ok).toBe(false);
    expect(await q(`select 1 from pw_audit_log where action = 'report.status' and subject_id = $1`, [id])).toHaveLength(2);
    const [last] = await q<{ justification: string; user_agent: string }>(`select justification, user_agent from pw_audit_log where action = 'report.status' and subject_id = $1 order by id desc limit 1`, [id]);
    expect(last).toEqual({ justification: "work removed by owner", user_agent: "vitest-agent/1.0" });

    await expect(q(`update content_reports set reason = 'other' where id = $1`, [id])).rejects.toThrow(/append-only/);
    await expect(q(`update content_reports set reporter_user_id = $2 where id = $1`, [id, staff.id])).rejects.toThrow(/append-only/);
  });
});
