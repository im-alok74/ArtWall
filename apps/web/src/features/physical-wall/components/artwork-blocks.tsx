"use client";

import { useEffect, useState } from "react";

import { IDLE, type ActionState, type Result } from "@/features/physical-wall/action-state";
import { blockArtwork, listBlockedArtworks, unblockArtwork, type BlockedArtwork } from "@/features/physical-wall/actions/artwork-block";
import { ConfirmStep, Field, FormStatus, inputClass, SubmitButton } from "@/features/physical-wall/components/form-bits";

const toState = (r: Result<unknown>, done: string): ActionState =>
  r.ok ? { status: "ok", message: done } : { status: "error", message: r.error };

/** Content admins: stop an artwork being exhibited, and lift that block. */
export function ArtworkBlocks() {
  const [items, setItems] = useState<BlockedArtwork[]>([]);
  const [artworkId, setArtworkId] = useState("");
  const [reason, setReason] = useState("");
  const [justification, setJustification] = useState("");
  const [unblockWhy, setUnblockWhy] = useState<Record<string, string>>({});
  const [state, setState] = useState<ActionState>(IDLE);

  const refresh = () => listBlockedArtworks().then(setItems);

  useEffect(() => {
    let live = true;
    listBlockedArtworks().then((data) => {
      if (live) setItems(data);
    });
    return () => {
      live = false;
    };
  }, []);

  async function block() {
    const result = await blockArtwork({ artworkId, reason, justification });
    setState(toState(result, "Artwork blocked."));
    if (!result.ok) return;
    setArtworkId("");
    setReason("");
    setJustification("");
    await refresh();
  }

  async function unblock(id: string) {
    const result = await unblockArtwork(id, unblockWhy[id] ?? "");
    setState(toState(result, "Block lifted."));
    if (result.ok) await refresh();
  }

  return (
    <section aria-labelledby="blocked-artworks" className="flex flex-col gap-4">
      <div>
        <h2 id="blocked-artworks" className="font-heading text-section">
          Blocked artworks
        </h2>
        <p className="text-ink-muted mt-1 text-sm leading-6">
          A blocked artwork is hidden from the marketplace and cannot be bought, offered on, added to an exhibition or hung on a virtual wall. Its live physical exhibitions are paused. Lifting the block does not resume them.
        </p>
      </div>

      <form action={block} className="border-hairline flex max-w-xl flex-col gap-3 rounded-md border p-5">
        <Field label="Artwork id" htmlFor="block-artwork-id" hint="The last part of the artwork's page address.">
          <input id="block-artwork-id" className={inputClass} value={artworkId} onChange={(e) => setArtworkId(e.target.value)} required maxLength={64} />
        </Field>
        <Field label="Reason" htmlFor="block-reason" hint="Kept for staff. Not shown publicly.">
          <input id="block-reason" className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={5} maxLength={500} />
        </Field>
        <Field label="Justification" htmlFor="block-justification" hint="Why you are doing this. Kept in the audit log.">
          <input id="block-justification" className={inputClass} value={justification} onChange={(e) => setJustification(e.target.value)} required minLength={5} maxLength={500} />
        </Field>
        <ConfirmStep label="Block artwork" warning="This hides the work, stops its sale and takes it down from any virtual wall and live physical show." disabled={!artworkId.trim() || reason.trim().length < 5 || justification.trim().length < 5}>
          <SubmitButton variant="danger">Confirm block</SubmitButton>
        </ConfirmStep>
        <FormStatus state={state} />
      </form>

      {items.length === 0 ? (
        <p className="text-ink-muted text-sm">No artwork is blocked.</p>
      ) : (
        <ul className="flex max-w-xl flex-col gap-3">
          {items.map((item) => (
            <li key={item.artworkId} className="border-hairline flex flex-wrap items-start justify-between gap-3 rounded-md border p-4">
              <div className="min-w-0 flex-1">
                <p className="text-ink text-sm font-medium break-words">{item.title}</p>
                <p className="text-ink-muted mt-1 text-xs break-all">{item.artworkId}</p>
                <p className="text-ink-muted mt-1 text-xs break-words">
                  {item.reason} · {new Date(item.blockedAt).toLocaleDateString("en-IN", { dateStyle: "medium" })}
                </p>
              </div>
              <form action={() => unblock(item.artworkId)} className="flex flex-col gap-2">
                <input aria-label="Justification for lifting the block" placeholder="Justification" className={inputClass} minLength={5} maxLength={500} value={unblockWhy[item.artworkId] ?? ""} onChange={(e) => setUnblockWhy({ ...unblockWhy, [item.artworkId]: e.target.value })} />
                <SubmitButton variant="quiet">Lift block</SubmitButton>
              </form>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
