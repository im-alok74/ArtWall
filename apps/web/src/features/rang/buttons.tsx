"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { payRangWithdrawal, rejectRangWithdrawal, requestRangWithdrawal } from "@/features/rang/actions";
import { formatRang, rangToPaise } from "@/features/rang/rang";

/** Withdraw Rang to the bank (1 Rang = ₹1). */
export function WithdrawForm({ balancePaise }: { balancePaise: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="flex flex-wrap items-end gap-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const value = String(new FormData(e.currentTarget).get("amount") ?? "");
        let amountPaise: number;
        try {
          amountPaise = rangToPaise(value);
        } catch (err) {
          setError((err as Error).message);
          return;
        }
        if (amountPaise > balancePaise) {
          setError(`You have ${formatRang(balancePaise)}.`);
          return;
        }
        start(async () => {
          const r = await requestRangWithdrawal({ amountPaise });
          setError(r.ok ? null : r.error);
          if (r.ok) {
            setMsg(`Asked to send ₹${value} to your bank. ArtWall's finance team pays it and you'll see it here.`);
            router.refresh();
          }
        });
      }}
    >
      <label className="flex flex-col gap-1">
        Rang to withdraw
        <input name="amount" inputMode="decimal" required className="studio-input" placeholder="500" />
      </label>
      <button type="submit" disabled={pending} className="studio-button">
        Withdraw to bank
      </button>
      {msg && <p className="w-full text-xs">{msg}</p>}
      {error && <p role="alert" className="text-destructive w-full text-xs">{error}</p>}
    </form>
  );
}

/** Finance Admin: mark a withdrawal paid (with the bank reference) or turn it down. */
export function WithdrawalDecision({ id, summary }: { id: string; summary: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : r.error);
      if (r.ok) router.refresh();
    });
  return (
    <div className="flex flex-wrap gap-2">
      <button
        type="button"
        disabled={pending}
        className="studio-button"
        onClick={() => {
          const utr = window.prompt(`Paid ${summary}? Enter the bank reference (UTR):`, "");
          if (utr) run(() => payRangWithdrawal({ withdrawalId: id, utr }));
        }}
      >
        Mark paid
      </button>
      <button
        type="button"
        disabled={pending}
        className="studio-button"
        onClick={() => {
          const note = window.prompt(`Turn down ${summary}? The Rang goes back to their wallet. Reason (required):`, "");
          if (note) run(() => rejectRangWithdrawal({ withdrawalId: id, note }));
        }}
      >
        Turn down
      </button>
      {error && <p role="alert" className="text-destructive mt-1 w-full text-xs">{error}</p>}
    </div>
  );
}
