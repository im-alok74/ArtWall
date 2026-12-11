"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { endConsignment, proposeConsignment, resolveGalleryCommission, respondToConsignment } from "@/features/consignments/actions";

type Run = () => Promise<{ ok: true } | { ok: false; error: string }>;

function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: Run) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : r.error);
      if (r.ok) router.refresh();
    });
  return { pending, error, run };
}

/** A gallery records a consignment or representation of an artwork; the artist then confirms it. */
export function ProposeConsignmentForm({ consignmentCapPct, galleryCapPct }: { consignmentCapPct: number; galleryCapPct: number }) {
  const { pending, error, run } = useAction();
  const [done, setDone] = useState<string | null>(null);
  return (
    <form
      className="border-hairline flex flex-col gap-3 rounded-md border p-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const pct = String(f.get("ratePct") ?? "").trim();
        run(async () => {
          const r = await proposeConsignment({
            artworkId: f.get("artworkId"),
            kind: f.get("kind"),
            commissionBps: pct ? Math.round(Number(pct) * 100) : undefined,
            note: String(f.get("note") ?? "") || undefined,
          });
          if (r.ok) setDone(`Sent to the artist at ${r.data.commissionBps / 100}%. It applies once they confirm it.`);
          return r;
        });
      }}
    >
      <label className="flex flex-col gap-1">
        Artwork ID
        <input name="artworkId" required className="studio-input" />
      </label>
      <label className="flex flex-col gap-1">
        Kind
        <select name="kind" className="studio-input" defaultValue="consignment">
          <option value="consignment">Consignment (up to {consignmentCapPct}%)</option>
          <option value="gallery">Gallery representation (up to {galleryCapPct}%)</option>
        </select>
      </label>
      <label className="flex flex-col gap-1">
        Rate in % (leave empty for the most allowed)
        <input name="ratePct" inputMode="decimal" className="studio-input" />
      </label>
      <label className="flex flex-col gap-1">
        Note for the artist (optional)
        <textarea name="note" maxLength={1000} className="studio-input" />
      </label>
      <button type="submit" disabled={pending} className="studio-button self-start">
        Send to the artist
      </button>
      {done && <p className="text-xs">{done}</p>}
      {error && <p role="alert" className="text-destructive text-xs">{error}</p>}
    </form>
  );
}

/** The artist accepts or turns down a proposed consignment. */
export function RespondButtons({ id, summary }: { id: string; summary: string }) {
  const { pending, error, run } = useAction();
  const decide = (accept: boolean) => {
    if (!window.confirm(`${accept ? "Accept" : "Turn down"} ${summary}?`)) return;
    run(() => respondToConsignment({ consignmentId: id, accept }));
  };
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={pending} className="studio-button" onClick={() => decide(true)}>
        Accept
      </button>
      <button type="button" disabled={pending} className="studio-button" onClick={() => decide(false)}>
        Turn down
      </button>
      {error && <p role="alert" className="text-destructive mt-1 w-full text-xs">{error}</p>}
    </div>
  );
}

/** End an agreement. Orders already placed keep their facilitator. */
export function EndConsignmentButton({ id }: { id: string }) {
  const { pending, error, run } = useAction();
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        className="studio-button"
        onClick={() => {
          const reason = window.prompt("End this agreement? Orders already placed are not affected. Reason (optional):", "");
          if (reason === null) return;
          run(() => endConsignment({ consignmentId: id, reason: reason || undefined }));
        }}
      >
        End
      </button>
      {error && <p role="alert" className="text-destructive mt-1 text-xs">{error}</p>}
    </div>
  );
}

/** Finance Admin: decide a held gallery commission whose certificate has not transferred. */
export function ResolveCommissionButtons({ id, summary }: { id: string; summary: string }) {
  const { pending, error, run } = useAction();
  const decide = (outcome: "pay_gallery" | "return_to_artist") => {
    const verb = outcome === "pay_gallery" ? "Pay the gallery" : "Return to the artist";
    const note = window.prompt(`${verb}: ${summary}. Reason for the record (required):`, "");
    if (!note) return;
    run(() => resolveGalleryCommission({ commissionId: id, outcome, note }));
  };
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={pending} className="studio-button" onClick={() => decide("pay_gallery")}>
        Pay gallery
      </button>
      <button type="button" disabled={pending} className="studio-button" onClick={() => decide("return_to_artist")}>
        Return to artist
      </button>
      {error && <p role="alert" className="text-destructive mt-1 w-full text-xs">{error}</p>}
    </div>
  );
}
