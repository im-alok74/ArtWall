import type { Metadata } from "next";
import Link from "next/link";
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/index";
import { user as userTable } from "@/lib/db/schema";
import { WalletProviders } from "@/components/blockchain/wallet-providers";
import { WalletLinkPanel } from "@/components/blockchain/wallet-link-panel";
import { requireBuyerPage } from "@/features/orders/authorize";

export const metadata: Metadata = { title: "Your wallet", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * Where a buyer links a wallet so the artwork they buy is recorded as theirs on
 * chain. Optional: with no wallet the sale and the certificate work as before.
 * The wallet libraries load on this page only (not on the orders list).
 */
export default async function BuyerWalletPage() {
  const buyer = await requireBuyerPage("/orders/wallet");
  const [row] = await db.select({ wallet: userTable.walletAddress }).from(userTable).where(eq(userTable.id, buyer.id)).limit(1);
  const wallet = row?.wallet ?? null;
  return (
    <div className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="font-heading text-display">Your wallet</h1>
      <p className="mt-2 text-sm">
        <Link href="/orders" className="underline">
          Back to your orders
        </Link>
      </p>
      <p className="text-ink-muted mt-6 text-sm">
        Optional. Link a wallet and, when a seller completes an order, the artwork is recorded on chain as owned by that
        wallet. You prove you control it by signing a short message; nothing is paid and no transaction is sent from your
        wallet. Without a wallet your purchase works exactly the same. Linking a new wallet replaces the old one, and
        it applies to future orders only.
      </p>
      <div className="mt-6 rounded-lg bg-zinc-50 px-4 py-3 font-mono text-sm dark:bg-zinc-800" data-testid="linked-wallet">
        {wallet ? <span title={wallet}>{wallet.slice(0, 6)}...{wallet.slice(-4)}</span> : <span className="text-zinc-400">No wallet linked yet</span>}
      </div>
      <div className="mt-4">
        <WalletProviders>
          <WalletLinkPanel linkedWallet={wallet} />
        </WalletProviders>
      </div>
    </div>
  );
}
