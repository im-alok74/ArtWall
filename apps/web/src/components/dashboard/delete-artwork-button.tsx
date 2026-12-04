"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { deleteArtwork } from "@/app/actions/artworks";

export function DeleteArtworkButton({ id, title }: { id: string; title: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function remove() {
    if (!window.confirm(`Delete "${title}"? Its likes, comments and offers go with it. This can't be undone.`)) return;
    setError(null);
    start(async () => {
      try {
        const result = await deleteArtwork(id);
        if (!result.ok) setError(result.message);
        else router.refresh();
      } catch {
        setError("That artwork could not be deleted just now.");
      }
    });
  }

  return (
    <>
      <button type="button" disabled={pending} onClick={remove} className="text-studio-muted text-sm underline">
        {pending ? "Deleting…" : "Delete"}
      </button>
      {error && (
        <p role="alert" className="text-destructive w-full text-sm">
          {error}
        </p>
      )}
    </>
  );
}
