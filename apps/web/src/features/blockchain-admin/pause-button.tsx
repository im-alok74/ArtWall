"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { setChainPipelinePaused } from "@/features/blockchain-admin/actions/chain";

/** Pause or resume the app's chain pipeline. Does not pause the contracts. */
export function ChainPauseButton({ paused }: { paused: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div>
      <button
        type="button"
        disabled={pending}
        className="studio-button"
        onClick={() => {
          let reason: string | undefined;
          if (!paused) {
            const r = window.prompt("Pause all chain writes from the app? Writes stay queued and go out when you resume. Why are you pausing?", "");
            if (r === null) return;
            reason = r.trim();
            if (!reason) {
              setError("Say why you are pausing chain writes.");
              return;
            }
          } else if (!window.confirm("Resume chain writes? Everything queued while paused will be sent.")) {
            return;
          }
          start(async () => {
            const r = await setChainPipelinePaused({ paused: !paused, reason });
            setError(r.ok ? null : r.error);
            if (r.ok) router.refresh();
          });
        }}
      >
        {paused ? "Resume chain writes" : "Pause chain writes"}
      </button>
      {error && <p role="alert" className="text-destructive mt-1 text-xs">{error}</p>}
    </div>
  );
}
