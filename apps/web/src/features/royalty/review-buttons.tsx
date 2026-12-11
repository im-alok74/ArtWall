"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { reviewRoyaltyRequest } from "@/features/royalty/actions";

/** Approve or reject one royalty request (Blockchain Admin). */
export function RoyaltyReviewButtons({ id, summary }: { id: string; summary: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const decide = (decision: "approve" | "reject") => {
    const verb = decision === "approve" ? "Approve" : "Reject";
    const note = window.prompt(`${verb} ${summary}? Add a note for the record (optional).`, "");
    if (note === null) return;
    start(async () => {
      const r = await reviewRoyaltyRequest({ id, decision, note: note || undefined });
      setError(r.ok ? null : r.error);
      if (r.ok) router.refresh();
    });
  };
  return (
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={pending} className="studio-button" onClick={() => decide("approve")}>
        Approve
      </button>
      <button type="button" disabled={pending} className="studio-button" onClick={() => decide("reject")}>
        Reject
      </button>
      {error && <p role="alert" className="text-destructive mt-1 w-full text-xs">{error}</p>}
    </div>
  );
}
