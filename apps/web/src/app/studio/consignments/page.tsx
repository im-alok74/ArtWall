import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { StudioPageHeader } from "@/components/dashboard/studio-shell";
import { EndConsignmentButton, RespondButtons } from "@/features/consignments/buttons";
import { KIND_LABEL, type ConsignmentKind } from "@/features/consignments/consignment";
import { consignmentsForArtist } from "@/features/consignments/data";
import { auth } from "@/lib/auth";

export const dynamic = "force-dynamic";

/**
 * §A15: galleries that want to consign or represent your work. Accepting makes
 * the gallery the facilitator on orders for that work; its commission comes out
 * of your share and is paid only once the certificate transfers to the buyer.
 */
export default async function StudioConsignmentsPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/sign-in?callbackUrl=%2Fstudio%2Fconsignments");
  const rows = await consignmentsForArtist(session.user.id);
  return (
    <div className="flex flex-col gap-8">
      <StudioPageHeader
        eyebrow="Business"
        title="Consignments"
        description="Galleries that consign or represent your work. A gallery's commission is taken only when a sale's certificate is transferred to the buyer."
      />
      <ul className="flex flex-col gap-3">
        {rows.map((c) => {
          const kind = KIND_LABEL[c.kind as ConsignmentKind] ?? c.kind;
          const summary = `${kind.toLowerCase()} of "${c.title ?? c.artworkId}" by ${c.counterpartyName ?? "this gallery"} at ${c.commissionBps / 100}%`;
          return (
            <li key={c.id} className="border-hairline flex flex-wrap items-center justify-between gap-3 rounded-md border p-4 text-sm">
              <div>
                <p className="font-medium">{c.title ?? c.artworkId}</p>
                <p className="text-ink-muted text-xs">
                  {kind} · {c.commissionBps / 100}% · {c.counterpartyName ?? "gallery"} · {c.status}
                </p>
                {c.note && <p className="text-ink-muted mt-1 text-xs">{c.note}</p>}
              </div>
              {c.status === "proposed" && <RespondButtons id={c.id} summary={summary} />}
              {c.status === "active" && <EndConsignmentButton id={c.id} />}
            </li>
          );
        })}
        {rows.length === 0 && <li className="text-ink-muted text-sm">No gallery has proposed a consignment of your work.</li>}
      </ul>
    </div>
  );
}
