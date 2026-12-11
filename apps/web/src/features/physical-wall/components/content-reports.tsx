"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { listContentReports, setReportStatus, type ContentReportRow } from "@/features/physical-wall/actions/content-reports";
import { SubmitButton } from "@/features/physical-wall/components/form-bits";

const NEXT_STEPS: Record<string, [string, string][]> = {
  open: [["reviewing", "Start review"]],
  reviewing: [["actioned", "Mark actioned"], ["dismissed", "Dismiss"]],
};

/** Content admins: reports from visitors, newest first. The reporter is shown to staff only. */
export function ContentReports() {
  const [items, setItems] = useState<ContentReportRow[]>([]);
  const [error, setError] = useState("");
  const [why, setWhy] = useState<Record<string, string>>({});

  const refresh = () => listContentReports().then(setItems);
  useEffect(() => {
    let live = true;
    listContentReports().then((d) => live && setItems(d));
    return () => { live = false; };
  }, []);

  async function move(reportId: string, status: string) {
    const r = await setReportStatus({ reportId, status: status as "reviewing" | "actioned" | "dismissed", justification: why[reportId] });
    setError(r.ok ? "" : r.error);
    if (r.ok) await refresh();
  }

  return (
    <section aria-labelledby="content-reports" className="flex flex-col gap-4">
      <h2 id="content-reports" className="font-heading text-section">Reports</h2>
      <p className="text-ink-muted text-sm leading-6">Reports from visitors. Changing a status takes no action on the work itself and sends no message.</p>
      {error && <p role="alert" className="text-sm">{error}</p>}
      {items.length === 0 ? (
        <p className="text-ink-muted text-sm">No reports.</p>
      ) : (
        <ul className="flex max-w-xl flex-col gap-3">
          {items.map((r) => (
            <li key={r.id} className="border-hairline flex flex-wrap items-start justify-between gap-3 rounded-md border p-4">
              <div className="min-w-0 flex-1 text-sm">
                <p><Link className="underline" href={r.subjectPath}>{r.subjectType} {r.subjectId}</Link> · {r.reason} · <strong>{r.status}</strong></p>
                {r.note && <p className="text-ink-muted mt-1 break-words">{r.note}</p>}
                <p className="text-ink-muted mt-1 text-xs break-all">Reporter (staff only): {r.reporterUserId ?? "none"} · {new Date(r.createdAt).toLocaleDateString("en-IN", { dateStyle: "medium" })}</p>
              </div>
              {r.status === "reviewing" && (
                <input aria-label="Justification" placeholder="Justification (required to close)" className="border-hairline rounded border px-2 py-1 text-sm" minLength={5} maxLength={500} value={why[r.id] ?? ""} onChange={(e) => setWhy({ ...why, [r.id]: e.target.value })} />
              )}
              {(NEXT_STEPS[r.status] ?? []).map(([s, label]) => (
                <form key={s} action={() => move(r.id, s)}><SubmitButton variant="quiet">{label}</SubmitButton></form>
              ))}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
