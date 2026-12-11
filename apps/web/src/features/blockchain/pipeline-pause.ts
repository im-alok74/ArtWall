import "server-only";

import { getSql } from "@/lib/db";

export interface PipelineState {
  paused: boolean;
  reason: string | null;
  changedAt: Date | null;
}

/**
 * Is the app's chain pipeline paused (0111)? Read fresh on every cron run.
 * Fails closed: if the switch cannot be read (database error), treat it as
 * paused, so an outage never turns into unattended chain writes. A missing
 * table (migration not applied) reads as running, which is today's behaviour.
 */
export async function pipelineState(): Promise<PipelineState> {
  try {
    const rows = (await getSql().query(`select paused, reason, changed_at from chain_pipeline_state where id = 1`, [])) as {
      paused: boolean;
      reason: string | null;
      changed_at: string | null;
    }[];
    const r = rows[0];
    if (!r) return { paused: false, reason: null, changedAt: null };
    return { paused: Boolean(r.paused), reason: r.reason, changedAt: r.changed_at ? new Date(r.changed_at) : null };
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "42P01") return { paused: false, reason: null, changedAt: null }; // undefined_table: 0111 not applied
    console.error("[chain] Could not read the pipeline switch; treating it as paused", error);
    return { paused: true, reason: "pipeline switch unreadable", changedAt: null };
  }
}
