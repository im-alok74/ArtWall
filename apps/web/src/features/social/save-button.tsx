"use client";

import { Heart } from "lucide-react";
import { useState, useTransition } from "react";

import { saveArtwork, unsaveArtwork } from "./actions";

/**
 * The heart on a listing card.
 * ponytail: cards do not load the viewer's saved set, so it starts unfilled even
 * for a saved work (saving again is a no-op); pass `initialSaved` if lists load it.
 */
export function SaveButton({ artworkId, title, initialSaved = false }: { artworkId: string; title: string; initialSaved?: boolean }) {
  const [saved, setSaved] = useState(initialSaved);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function toggle() {
    setError(null);
    start(async () => {
      const result = saved ? await unsaveArtwork(artworkId) : await saveArtwork(artworkId);
      if (result.ok) setSaved(result.data.saved);
      else setError(result.error);
    });
  }

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        aria-pressed={saved}
        aria-label={saved ? `Remove ${title} from saved` : `Save ${title}`}
        title={saved ? "Saved" : "Save"}
        className="text-muted-foreground hover:text-foreground -mr-3 inline-flex size-11 shrink-0 items-center justify-center transition-colors disabled:opacity-60"
      >
        <Heart aria-hidden className={`size-4 ${saved ? "fill-current" : ""}`} />
      </button>
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
    </>
  );
}
