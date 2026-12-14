"use server";

import { z } from "zod";

import { attempt, inTransaction, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { requireAdminRole } from "@/features/physical-wall/authorize";

const target = z.object({ id: z.string().min(1).max(64) });

/**
 * Requeue a dead chain write. Only `dead` rows qualify: a pending or submitted one is
 * the worker's to move. Re-submission is safe because the contract answers an id it
 * already has with its own "already recorded" error, which the worker treats as success.
 * The old error is kept in the audit entry, since the row's last_error is cleared.
 */
export async function retryChainWrite(raw: unknown): Promise<Result<null>> {
  return attempt("retryChainWrite", async () => {
    const input = parseInput(target, raw);
    const admin = await requireAdminRole("blockchain_admin");
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ status: string; attempts: number; kind: string; last_error: string | null }>(
        `select status, attempts, kind, last_error from chain_outbox where id = $1 for update`,
        [input.id],
      );
      const row = rows[0];
      if (!row) throw new PreconditionError("We couldn't find that chain write.");
      if (row.status !== "dead") throw new PreconditionError(`That write is ${row.status}, not dead. Only dead writes can be retried.`);
      await client.query(
        `update chain_outbox set status = 'pending', attempts = 0, next_attempt_at = now(), claimed_at = null,
           tx_hash = null, submitted_at = null, last_error = null, updated_at = now() where id = $1`,
        [input.id],
      );
      await recordAuditIn(client, {
        actor: admin,
        action: "chain_outbox.retried",
        subjectType: "chain_outbox",
        subjectId: input.id,
        before: { status: "dead", attempts: row.attempts, kind: row.kind, lastError: row.last_error },
        after: { status: "pending" },
      });
    });
    return null;
  });
}

const pauseInput = z.object({ paused: z.boolean(), reason: z.string().trim().max(500).optional() });

/**
 * Pause or resume the app's chain pipeline (0111): the outbox worker and the
 * merkle-root anchoring. Blockchain Admin only, audited. Pausing needs a reason.
 * This never touches the contracts; their pause() is the Safe's.
 */
export async function setChainPipelinePaused(raw: unknown): Promise<Result<null>> {
  return attempt("setChainPipelinePaused", async () => {
    const input = parseInput(pauseInput, raw);
    if (input.paused && !input.reason) throw new PreconditionError("Say why you are pausing chain writes.");
    const admin = await requireAdminRole("blockchain_admin");
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ paused: boolean; reason: string | null }>(
        `select paused, reason from chain_pipeline_state where id = 1 for update`,
      );
      const before = rows[0] ?? { paused: false, reason: null };
      if (before.paused === input.paused) throw new PreconditionError(input.paused ? "Chain writes are already paused." : "Chain writes are already running.");
      await client.query(
        `insert into chain_pipeline_state (id, paused, reason, changed_by, changed_at) values (1, $1, $2, $3, now())
         on conflict (id) do update set paused = excluded.paused, reason = excluded.reason, changed_by = excluded.changed_by, changed_at = now()`,
        [input.paused, input.paused ? input.reason ?? null : null, admin.id],
      );
      await recordAuditIn(client, {
        actor: admin,
        action: input.paused ? "chain_pipeline.paused" : "chain_pipeline.resumed",
        subjectType: "chain_pipeline",
        subjectId: "1",
        before,
        after: { paused: input.paused, reason: input.paused ? input.reason : null },
      });
    });
    return null;
  });
}

