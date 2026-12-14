import type { Metadata } from "next";

import { Page, Stat, Table } from "@/features/blockchain-admin/ui";
import { ResolveCommissionButtons } from "@/features/consignments/buttons";
import { heldGalleryCommissions } from "@/features/consignments/data";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { formatINR } from "@/features/physical-wall/money";

export const metadata: Metadata = { title: "Gallery commissions", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const TRANSFER_LABEL: Record<string, string> = {
  pending: "Transfer queued",
  submitted: "Transfer sent, waiting for confirmation",
  confirmed: "Transfer confirmed (paid on the next daily run)",
  dead: "Transfer failed: check the chain outbox",
};

/**
 * §A15: gallery commissions held at escrow release. Each is paid automatically
 * once its certificate transfer confirms. One with no transfer (the buyer has
 * no wallet, or chain writes are off) waits here for a Finance Admin decision.
 */
export default async function GalleryCommissionsPage() {
  await requireAnyAdminRolePage(["finance_admin"], "/physical-wall/admin/console/finance-admin/gallery-commissions");
  const rows = await heldGalleryCommissions();
  const total = rows.reduce((a, r) => a + r.amountPaise, 0);
  return (
    <Page
      title="Gallery commissions"
      scope="Commissions held for consigning galleries. Paid automatically when the certificate transfer confirms; decide the rest here, with a reason."
    >
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Stat label="Held" value={rows.length} />
        <Stat label="Amount held" value={formatINR(total)} />
      </div>
      <Table
        title="Held"
        head={["Order", "Work", "Gallery", "Amount", "Certificate", ""]}
        empty="Nothing is held."
        rows={rows.map((r) => [
          r.orderNumber,
          r.title,
          r.galleryName ?? "",
          formatINR(r.amountPaise),
          r.transferStatus ? (TRANSFER_LABEL[r.transferStatus] ?? r.transferStatus) : "No transfer (buyer has no wallet, or chain writes are off)",
          <ResolveCommissionButtons key={r.id} id={r.id} summary={`${formatINR(r.amountPaise)} on ${r.orderNumber}`} />,
        ])}
      />
    </Page>
  );
}
