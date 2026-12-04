"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { formatINR } from "@/features/physical-wall/money";
import { acceptOffer, counterOffer, declineOffer } from "./actions";

/** Accept / decline / counter the live message of a thread, when it is your turn. */
export function OfferActions({ threadId, amountPaise, canCounter }: { threadId: string; amountPaise: number; canCounter: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [rupees, setRupees] = useState("");
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<{ ok: true; data: unknown } | { ok: false; error: string }>) {
    setError(null);
    start(async () => {
      const result = await action();
      if (!result.ok) setError(result.error);
      else setRupees("");
      // Either way: a refusal usually means the thread moved on.
      router.refresh();
    });
  }

  return (
    <div className="mt-4">
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          disabled={pending}
          className="studio-button"
          onClick={() => {
            if (window.confirm(`Accept ${formatINR(amountPaise)}?`)) run(() => acceptOffer(threadId));
          }}
        >
          Accept
        </button>
        <button
          type="button"
          disabled={pending}
          className="text-sm underline"
          onClick={() => {
            if (window.confirm("Decline this offer? This closes the thread.")) run(() => declineOffer(threadId));
          }}
        >
          Decline
        </button>
      </div>
      {canCounter && (
        <form
          className="mt-3 flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            run(() => counterOffer({ threadId, amountPaise: Math.round(Number(rupees) * 100) }));
          }}
        >
          <label className="text-sm">
            Counter (₹)
            <input
              type="number"
              min={1}
              step="any"
              required
              value={rupees}
              onChange={(event) => setRupees(event.target.value)}
              className="studio-input ml-2 w-36"
            />
          </label>
          <button type="submit" disabled={pending} className="studio-button">
            Send counter
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-destructive mt-2 text-sm">
          {error}
        </p>
      )}
    </div>
  );
}
