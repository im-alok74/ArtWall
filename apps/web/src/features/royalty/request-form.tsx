"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { requestRoyaltyChange } from "@/features/royalty/actions";

/** Change the royalty on one artwork: a rate within the cap applies at once, a new receiver waits for an admin. */
export function RoyaltyRequestForm({ artworkId, maxBps }: { artworkId?: string; maxBps: number }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <form
      className="grid gap-3 sm:max-w-md"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const form = e.currentTarget;
        start(async () => {
          const r = await requestRoyaltyChange({
            artworkId: artworkId ?? f.get("artworkId"),
            royaltyBps: f.get("royaltyBps"),
            receiverAddress: f.get("receiverAddress"),
            reason: f.get("reason"),
          });
          setMessage(
            r.ok
              ? r.data.status === "approved"
                ? { ok: true, text: "Saved. This royalty is used when the work is registered on chain." }
                : { ok: true, text: "Sent for review: a change of receiving wallet needs an admin's approval." }
              : { ok: false, text: r.error },
          );
          if (r.ok) {
            form.reset();
            router.refresh();
          }
        });
      }}
    >
      {!artworkId && (
        <label className="grid gap-1 text-sm">
          Artwork id
          <input name="artworkId" required className="studio-input font-mono" autoComplete="off" />
        </label>
      )}
      <label className="grid gap-1 text-sm">
        Royalty in basis points (100 bps = 1%, at most {maxBps})
        <input name="royaltyBps" type="number" min={0} max={maxBps} step={1} required className="studio-input" />
      </label>
      <label className="grid gap-1 text-sm">
        Receiving wallet (optional; a new wallet needs an admin&apos;s approval)
        <input name="receiverAddress" placeholder="0x…" className="studio-input font-mono" autoComplete="off" />
      </label>
      <label className="grid gap-1 text-sm">
        Why
        <textarea name="reason" required maxLength={500} rows={2} className="studio-input" />
      </label>
      <button type="submit" disabled={pending} className="studio-button justify-self-start">
        Save royalty
      </button>
      {message && (
        <p role={message.ok ? "status" : "alert"} className={message.ok ? "text-sm" : "text-destructive text-sm"}>
          {message.text}
        </p>
      )}
    </form>
  );
}
