import type { Metadata } from "next";

import { Page, Stat, Table } from "@/features/blockchain-admin/ui";
import { requireAnyAdminRolePage } from "@/features/physical-wall/authorize";
import { WithdrawalDecision } from "@/features/rang/buttons";
import { openWithdrawals } from "@/features/rang/data";
import { formatRang } from "@/features/rang/rang";

export const metadata: Metadata = { title: "Rang withdrawals", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** 0115: earners asking to have their Rang paid to their bank (1 Rang = ₹1). Pay by bank, then record the UTR. */
export default async function RangWithdrawalsPage() {
  await requireAnyAdminRolePage(["finance_admin"], "/physical-wall/admin/console/finance-admin/rang-withdrawals");
  const rows = await openWithdrawals();
  const total = rows.reduce((a, r) => a + r.amountPaise, 0);
  return (
    <Page title="Rang withdrawals" scope="Pay each to the earner's bank account (1 Rang = ₹1), then mark it paid with the UTR. Turning one down returns the Rang to their wallet.">
      <div className="grid grid-cols-2 gap-3 sm:max-w-md">
        <Stat label="Waiting" value={rows.length} />
        <Stat label="To pay" value={formatRang(total)} />
      </div>
      <Table
        title="Waiting to be paid"
        head={["Earner", "Amount", "Identity", "Asked on", ""]}
        empty="No withdrawals are waiting."
        rows={rows.map((r) => [
          `${r.name ?? ""} ${r.email ? `(${r.email})` : ""}`.trim(),
          formatRang(r.amountPaise),
          r.identityVerified ? "Verified" : "Not verified",
          new Date(r.createdAt).toLocaleDateString("en-IN"),
          <WithdrawalDecision key={r.id} id={r.id} summary={`${formatRang(r.amountPaise)} to ${r.name ?? "this earner"}`} />,
        ])}
      />
    </Page>
  );
}
