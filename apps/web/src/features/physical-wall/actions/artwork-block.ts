"use server";

import { updateTag } from "next/cache";
import { z } from "zod";

import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";
import { attempt, inTransaction, newId, parseInput, PreconditionError, readSafely, type Result } from "@/features/physical-wall/actions/shared";
import { expireCatalog } from "@/lib/catalog-cache";
import { pool } from "@/lib/db/index";

const artworkId = z.string().trim().min(1, "Artwork id is required.").max(64);
const justification = z.string().trim().min(5, "Write a justification (at least 5 characters).").max(500);
const blockSchema = z.object({ artworkId, reason: z.string().trim().min(5, "Give a reason.").max(500), justification });

export interface BlockedArtwork {
  artworkId: string;
  title: string;
  reason: string;
  blockedAt: string;
}

/** Content admin only: the live blocks, newest first. */
export async function listBlockedArtworks(): Promise<BlockedArtwork[]> {
  return readSafely("listBlockedArtworks", [], async () => {
    await requireAdminRole("content_admin");
    const { rows } = await pool.query<{ artwork_id: string; title: string; reason: string; blocked_at: Date }>(
      `select b.artwork_id, a.title, b.reason, b.blocked_at
       from artwork_blocks b join artworks a on a.id = b.artwork_id
       where b.lifted_at is null order by b.blocked_at desc limit 200`
    );
    return rows.map((r) => ({ artworkId: r.artwork_id, title: r.title, reason: r.reason, blockedAt: r.blocked_at.toISOString() }));
  });
}

/** Content admin only. A blocked artwork cannot be exhibited or hung on a virtual wall. */
export async function blockArtwork(raw: z.input<typeof blockSchema>): Promise<Result<{ blockId: string }>> {
  return attempt("blockArtwork", async () => {
    const input = parseInput(blockSchema, raw);
    const actor = await requireAdminRole("content_admin");
    const blockId = newId("abk");
    await inTransaction(async (client) => {
      const art = await client.query("select 1 from artworks where id = $1 for update", [input.artworkId]);
      if (!art.rowCount) throw new PreconditionError("Artwork not found.");
      const inserted = await client.query(
        `insert into artwork_blocks (id, artwork_id, reason, blocked_by) values ($1, $2, $3, $4)
         on conflict (artwork_id) where lifted_at is null do nothing`,
        [blockId, input.artworkId, input.reason, actor.id]
      );
      if (!inserted.rowCount) throw new PreconditionError("This artwork is already blocked.");
      // A published physical show must not keep showing a blocked work: pause it, one audited
      // transition each. Unblocking does not resume it (a product decision, see QUESTIONS.md).
      const paused = await client.query<{ id: string }>(
        `update exhibitions e set status = 'paused', updated_at = now()
         from exhibition_artworks ea
         where ea.exhibition_id = e.id and ea.artwork_id = $1 and e.kind = 'physical' and e.status = 'published'
         returning e.id`,
        [input.artworkId]
      );
      for (const { id } of paused.rows) {
        await client.query(
          "insert into exhibition_transitions (exhibition_id, from_status, to_status, actor_id, note) values ($1, 'published', 'paused', $2, 'artwork blocked')",
          [id, actor.id]
        );
      }
      // Take it down from any virtual wall it already hangs on.
      await client.query(
        "update virtual_wall_placements set removed_at = now(), removed_by = $2 where artwork_id = $1 and removed_at is null",
        [input.artworkId, actor.id]
      );
      await recordAuditIn(client, {
        actor,
        action: "artwork.block",
        subjectType: "artwork",
        subjectId: input.artworkId,
        after: { reason: input.reason },
        justification: input.justification,
      });
    });
    expireCatalog();
    updateTag("virtual-wall");
    return { blockId };
  });
}

export async function unblockArtwork(rawArtworkId: string, rawJustification: string): Promise<Result> {
  return attempt("unblockArtwork", async () => {
    const id = parseInput(artworkId, rawArtworkId);
    const why = parseInput(justification, rawJustification);
    const actor = await requireAdminRole("content_admin");
    await inTransaction(async (client) => {
      const lifted = await client.query(
        "update artwork_blocks set lifted_at = now(), lifted_by = $2 where artwork_id = $1 and lifted_at is null",
        [id, actor.id]
      );
      if (!lifted.rowCount) throw new PreconditionError("This artwork is not blocked.");
      await recordAuditIn(client, { actor, action: "artwork.unblock", subjectType: "artwork", subjectId: id, justification: why });
    });
    expireCatalog();
    return null;
  });
}
