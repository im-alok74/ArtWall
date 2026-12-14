"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { requestOnChainRegistration } from "@/features/coa/actions";

const STATE_TEXT: Record<string, string> = {
  pending: "On-chain registration queued.",
  submitted: "On-chain registration sent, waiting for confirmation.",
  confirmed: "Registered on chain.",
  dead: "On-chain registration failed. ArtWall has been told and will look at it.",
};

/**
 * Ask ArtWall to register this work on chain (lazy mint: ArtWall pays the gas).
 * Shows where the registration stands once it is queued.
 */
export function RegisterOnChainButton({ artworkId, state }: { artworkId: string; state: string | null }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (state) return <p className="text-studio-muted text-xs">{STATE_TEXT[state] ?? `On-chain registration: ${state}.`}</p>;
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        disabled={pending}
        className="studio-button self-start text-xs"
        onClick={() =>
          start(async () => {
            const r = await requestOnChainRegistration(artworkId);
            if (!r.ok) {
              setError(r.error);
              return;
            }
            setError(null);
            setNote(
              r.data.status === "chain-off"
                ? "On-chain registration is switched off right now. Try again later."
                : r.data.status === "already-queued"
                  ? "Already queued for on-chain registration."
                  : "Queued for on-chain registration."
            );
            router.refresh();
          })
        }
      >
        Register on chain
      </button>
      {note && <p className="text-studio-muted text-xs">{note}</p>}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
    </div>
  );
}
