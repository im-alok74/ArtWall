import type { Metadata } from "next";
import Link from "next/link";

import { EndConsignmentButton, ProposeConsignmentForm } from "@/features/consignments/buttons";
import { KIND_LABEL, type ConsignmentKind } from "@/features/consignments/consignment";
import { consignmentsForGallery, isActiveCurator } from "@/features/consignments/data";
import { getActiveCommissionPolicy } from "@/features/policy/commission";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "Consignments", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * §A15: a gallery records the works it consigns or represents. Once the artist
 * confirms, the gallery is the facilitator on every order for that work, and
 * its commission is paid when the certificate transfers to the buyer.
 */
export default async function GalleryConsignmentsPage() {
  const user = await requireUser("/curator/consignments");
  if (!(await isActiveCurator(user.id))) {
    return (
      <div className="mx-auto max-w-2xl px-5 pt-6 pb-24 sm:px-8 sm:pt-14">
        <h1 className="font-heading text-display">Consignments</h1>
        <p className="text-ink-muted mt-4 text-sm">
          Only an approved curator or gallery can record consignments. <Link href="/curator/apply">Apply to be a curator</Link>.
        </p>
      </div>
    );
  }
  const [rows, consignmentCap, galleryCap] = await Promise.all([
    consignmentsForGallery(user.id),
    getActiveCommissionPolicy("consignment_commission").catch(() => null),
    getActiveCommissionPolicy("gallery_commission").catch(() => null),
  ]);
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-8 px-5 pt-6 pb-24 sm:px-8 sm:pt-14">
      <div>
        <h1 className="font-heading text-display">Consignments</h1>
        <p className="text-ink-muted mt-3 text-sm leading-6">
          Your commission is earned only when the work&rsquo;s certificate is transferred to the buyer. It is held until then.
        </p>
      </div>
      {consignmentCap && galleryCap ? (
        <ProposeConsignmentForm consignmentCapPct={consignmentCap.rateBps / 100} galleryCapPct={galleryCap.rateBps / 100} />
      ) : (
        <p className="text-ink-muted text-sm">Consignment rates are not set yet. Ask ArtWall to set them.</p>
      )}
      <ul className="flex flex-col gap-3">
        {rows.map((c) => (
          <li key={c.id} className="border-hairline flex flex-wrap items-center justify-between gap-3 rounded-md border p-4 text-sm">
            <div>
              <p className="font-medium">{c.title ?? c.artworkId}</p>
              <p className="text-ink-muted text-xs">
                {KIND_LABEL[c.kind as ConsignmentKind] ?? c.kind} · {c.commissionBps / 100}% · {c.counterpartyName ?? "artist"} · {c.status}
              </p>
            </div>
            {(c.status === "proposed" || c.status === "active") && <EndConsignmentButton id={c.id} />}
          </li>
        ))}
        {rows.length === 0 && <li className="text-ink-muted text-sm">No consignments yet.</li>}
      </ul>
    </div>
  );
}
