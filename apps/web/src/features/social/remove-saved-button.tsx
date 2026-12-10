"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { unsaveArtwork } from "./actions";

/** Takes a work off the wishlist and reloads the list. */
export function RemoveSavedButton({ artworkId, title }: { artworkId: string; title: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <>
      <button
        type="button"
        disabled={pending}
        aria-label={`Remove ${title} from your wishlist`}
        className="text-ink-muted mt-2 text-sm underline disabled:opacity-60"
        onClick={() => {
          setError(null);
          start(async () => {
            const result = await unsaveArtwork(artworkId);
            if (result.ok) router.refresh();
            else setError(result.error);
          });
        }}
      >
        Remove
      </button>
      {error && (
        <p role="alert" className="text-destructive mt-1 text-sm">
          {error}
        </p>
      )}
    </>
  );
}
