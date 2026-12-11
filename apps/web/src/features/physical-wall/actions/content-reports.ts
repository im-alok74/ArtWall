"use server";

import { z } from "zod";

import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";
import { attempt, inTransaction, parseInput, PreconditionError, readSafely, type Result } from "@/features/physical-wall/actions/shared";
import { pool } from "@/lib/db/index";

export interface ContentReportRow {
  id: string;
  subjectType: "artwork" | "exhibition" | "profile";
  subjectId: string;
  subjectPath: string;
  reason: string;
  note: string | null;
  status: string;
  /** Staff only. Never returned by a non-staff query. */
  reporterUserId: string | null;
  createdAt: string;
}

const STATUSES = ["open", "reviewing", "actioned", "dismissed"] as const;
// open -> reviewing -> actioned | dismissed
const NEXT: Record<string, readonly string[]> = { open: ["reviewing"], reviewing: ["actioned", "dismissed"] };

const statusSchema = z
  .object({ reportId: z.string().trim().min(1).max(64), status: z.enum(STATUSES), justification: z.string().trim().max(500).optional() })
  .refine((v) => !["actioned", "dismissed"].includes(v.status) || (v.justification?.length ?? 0) >= 5, {
    path: ["justification"],
    message: "Write a justification (at least 5 characters).",
  });

const pathFor = (type: string, id: string) =>
  type === "artwork" ? `/artwork/${id}` : type === "exhibition" ? `/exhibitions/${id}` : `/artist/${id}`;

/** Content admin only: reports newest first. */
export async function listContentReports(): Promise<ContentReportRow[]> {
  return readSafely("listContentReports", [], async () => {
    await requireAdminRole("content_admin");
    const { rows } = await pool.query<{
      id: string; subject_type: ContentReportRow["subjectType"]; subject_id: string; reason: string;
      note: string | null; status: string; reporter_user_id: string | null; created_at: Date;
    }>(`select id, subject_type, subject_id, reason, note, status, reporter_user_id, created_at
        from content_reports order by created_at desc limit 200`);
    return rows.map((r) => ({
      id: r.id, subjectType: r.subject_type, subjectId: r.subject_id, subjectPath: pathFor(r.subject_type, r.subject_id),
      reason: r.reason, note: r.note, status: r.status, reporterUserId: r.reporter_user_id, createdAt: r.created_at.toISOString(),
    }));
  });
}

/** Content admin only. No automatic action: this only records the review outcome. */
export async function setReportStatus(raw: z.input<typeof statusSchema>): Promise<Result> {
  return attempt("setReportStatus", async () => {
    const input = parseInput(statusSchema, raw);
    const actor = await requireAdminRole("content_admin");
    await inTransaction(async (client) => {
      const cur = await client.query<{ status: string }>("select status from content_reports where id = $1 for update", [input.reportId]);
      if (!cur.rowCount) throw new PreconditionError("Report not found.");
      const from = cur.rows[0].status;
      if (!NEXT[from]?.includes(input.status)) throw new PreconditionError(`A ${from} report cannot become ${input.status}.`);
      await client.query("update content_reports set status = $2 where id = $1", [input.reportId, input.status]);
      await recordAuditIn(client, {
        actor, action: "report.status", subjectType: "content_report", subjectId: input.reportId,
        before: { status: from }, after: { status: input.status }, justification: input.justification || null,
      });
    });
    return null;
  });
}
