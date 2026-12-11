import type { Metadata } from "next";

import { WithdrawForm } from "@/features/rang/buttons";
import { walletFor } from "@/features/rang/data";
import { ENTRY_LABEL, formatRang } from "@/features/rang/rang";
import { requireUser } from "@/lib/session";

export const metadata: Metadata = { title: "Rang wallet", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const WITHDRAWAL_STATUS: Record<string, string> = { requested: "Waiting to be paid", paid: "Paid to your bank", rejected: "Returned to your wallet" };

/**
 * Rang (0115): what an artist, gallery or curator has earned on ArtWall,
 * 1 Rang = ₹1. Withdraw it to a bank, or spend it on ArtWall.
 */
export default async function WalletPage() {
  const user = await requireUser("/wallet");
  const w = await walletFor(user.id);
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-8 px-5 pt-6 pb-24 sm:px-8 sm:pt-14">
      <div>
        <h1 className="font-heading text-display">Rang wallet</h1>
        <p className="text-ink-muted mt-3 text-sm leading-6">
          Your earnings on ArtWall arrive here as Rang. 1 Rang is ₹1. Withdraw to your bank, or spend it on ArtWall.
        </p>
      </div>
      <div className="border-hairline rounded-md border p-5">
        <p className="text-label text-ink-muted tracking-wider uppercase">Balance</p>
        <p className="font-heading text-section mt-2 tabular-nums" data-testid="rang-balance">
          {formatRang(w.balancePaise)}
        </p>
        <div className="mt-4">
          {w.identityVerified ? (
            w.balancePaise > 0 ? (
              <WithdrawForm balancePaise={w.balancePaise} />
            ) : (
              <p className="text-ink-muted text-xs">Nothing to withdraw yet.</p>
            )
          ) : (
            <p className="text-ink-muted text-xs">Verify your identity to withdraw to a bank account.</p>
          )}
        </div>
      </div>
      {w.withdrawals.length > 0 && (
        <section>
          <h2 className="font-heading text-card">Withdrawals</h2>
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {w.withdrawals.map((x) => (
              <li key={x.id} className="border-hairline flex justify-between gap-3 rounded-md border p-3">
                <span>
                  {WITHDRAWAL_STATUS[x.status] ?? x.status}
                  {x.note ? ` · ${x.note}` : ""}
                </span>
                <span className="tabular-nums">{formatRang(x.amountPaise)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section>
        <h2 className="font-heading text-card">History</h2>
        {w.entries.length === 0 ? (
          <p className="text-ink-muted mt-3 text-sm">No Rang yet. Earnings from your sales and commissions will show here.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2 text-sm">
            {w.entries.map((e) => (
              <li key={e.id} className="border-hairline flex justify-between gap-3 rounded-md border p-3">
                <span>
                  {ENTRY_LABEL[e.kind] ?? e.kind}
                  <span className="text-ink-muted block text-xs">{new Date(e.createdAt).toLocaleDateString("en-IN")}</span>
                </span>
                <span className="tabular-nums">{e.amountPaise > 0 ? `+${formatRang(e.amountPaise)}` : formatRang(e.amountPaise)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
