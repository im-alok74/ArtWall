import "server-only";

import type { PoolClient } from "pg";

import { enqueueFacilitatorSettlement } from "@/features/blockchain/sale-chain-enqueue";
import { writeLedger } from "@/features/orders/escrow";
import { creditOwedPayouts, topUpRangPayout } from "@/features/rang/store";
import { inTransaction, newId } from "@/features/physical-wall/actions/shared";
import { alertAdmins } from "@/features/physical-wall/notifications";
import { pool } from "@/lib/db/index";

/**
 * Bible §A15: the gallery's commission is earned only when the certificate
 * actually transfers. Escrow release (orders/escrow.ts) sets it aside as a
 * `facilitator_commissions` row with status 'held'. It leaves that state one
 * of three ways, each with ledger rows that sum to zero:
 *
 *   transfer confirmed : -amount facilitator_commission_held  +amount facilitator_commission_paid  -> gallery payout
 *   Finance pays it    : same rows, resolved_via 'admin' with a note (e.g. a custodial transfer)
 *   Finance returns it : -amount facilitator_commission_held  +amount escrow_release_artist        -> artist payout
 *                        (payee_kind 'artist_return', so it never collides with the release's own artist payout)
 *
 * No buyer wallet means no transfer: the commission stays held (never paid,
 * never silently dropped) until a transfer confirms or Finance decides.
 *
 * The sale's on-chain settlement is queued only when the commission is decided
 * (rule 29), so the chain never says the gallery was paid when it was not.
 */

export type ResolveOutcome = "done" | "not-held" | "payout-closed";

interface HeldRow {
  id: string;
  order_item_id: string;
  seller_order_id: string;
  facilitator_user_id: string;
  seller_id: string;
  amount_paise: number;
  status: string;
  commission_policy_version_id: string;
}

async function lockCommission(client: PoolClient, commissionId: string): Promise<HeldRow | null> {
  const { rows } = await client.query<HeldRow>(
    `select id, order_item_id, seller_order_id, facilitator_user_id, seller_id, amount_paise, status, commission_policy_version_id
     from facilitator_commissions where id = $1 for update`,
    [commissionId]
  );
  return rows[0] ? { ...rows[0], amount_paise: Number(rows[0].amount_paise) } : null;
}

/**
 * Add to the payee's payout for this sub-order, or start one. One payout row
 * per (sub-order, kind, payee) (0067), so a second work from the same sub-order
 * adds to it while it is still owed, or tops it up if it was credited as Rang.
 * Once Finance has paid (by bank) or held that row we must not change it:
 * returns false and writes nothing.
 */
async function addToPayout(
  client: PoolClient,
  sellerOrderId: string,
  kind: "gallery" | "artist_return",
  payeeUserId: string,
  amountPaise: number,
  sourceRef: string
): Promise<boolean> {
  const { rows } = await client.query<{ id: string; status: string }>(
    `select id, status from payouts where seller_order_id = $1 and payee_kind = $2 and payee_user_id = $3 for update`,
    [sellerOrderId, kind, payeeUserId]
  );
  // 0115: already credited as Rang, so add to it and credit the difference.
  if (rows[0] && rows[0].status !== "owed") return topUpRangPayout(client, rows[0].id, amountPaise, sourceRef);
  await client.query(
    `insert into payouts (id, seller_order_id, payee_user_id, payee_kind, amount_paise)
     values ($1, $2, $3, $4, $5)
     on conflict (seller_order_id, payee_kind, payee_user_id)
     do update set amount_paise = payouts.amount_paise + excluded.amount_paise, updated_at = now()`,
    [newId("pyo"), sellerOrderId, payeeUserId, kind, amountPaise]
  );
  return true;
}

async function resolve(
  client: PoolClient,
  commissionId: string,
  outcome: "pay_gallery" | "return_to_artist",
  via: { kind: "transfer" } | { kind: "admin"; actorId: string; note: string }
): Promise<ResolveOutcome> {
  const c = await lockCommission(client, commissionId);
  if (!c || c.status !== "held") return "not-held";
  const toGallery = outcome === "pay_gallery";
  const ok = await addToPayout(client, c.seller_order_id, toGallery ? "gallery" : "artist_return", toGallery ? c.facilitator_user_id : c.seller_id, c.amount_paise, `fcom:${c.id}`);
  if (!ok) return "payout-closed";
  const ref = `facilitator:${c.id}:${toGallery ? "paid" : "returned"}`;
  const why = via.kind === "transfer" ? "the certificate transfer confirmed on chain" : `Finance decided: ${via.note}`;
  await writeLedger(
    client,
    [
      { type: "expense", category: "facilitator_commission_held", amountPaise: c.amount_paise, note: `Gallery commission ${c.id} released: ${why}`, sourceRef: `${ref}:out` },
      {
        type: "revenue",
        category: toGallery ? "facilitator_commission_paid" : "escrow_release_artist",
        amountPaise: c.amount_paise,
        note: toGallery ? `Gallery commission ${c.id} to ${c.facilitator_user_id}` : `Gallery commission ${c.id} returned to artist ${c.seller_id}`,
        sourceRef: `${ref}:in`,
      },
    ],
    c.commission_policy_version_id,
    via.kind === "admin" ? via.actorId : null
  );
  await client.query(
    `update facilitator_commissions
        set status = $2, resolved_via = $3, resolved_by = $4, resolved_at = now(), resolution_note = $5
      where id = $1`,
    [c.id, toGallery ? "paid" : "returned", via.kind, via.kind === "admin" ? via.actorId : null, via.kind === "admin" ? via.note : null]
  );
  // 0115: credited to the payee's Rang wallet at once (when Rang payouts are on).
  await creditOwedPayouts(client, c.seller_order_id, toGallery ? "gallery" : "artist_return");
  // Rule 29: only now does the chain record this sale's split, as it was actually paid.
  await enqueueFacilitatorSettlement(client, c.order_item_id, toGallery ? "paid" : "returned");
  return "done";
}

/** Pay a held commission because its certificate transfer confirmed. */
export function payOnTransfer(client: PoolClient, commissionId: string): Promise<ResolveOutcome> {
  return resolve(client, commissionId, "pay_gallery", { kind: "transfer" });
}

/** Finance Admin: pay the gallery or return the commission to the artist, with a reason. */
export function resolveByAdmin(
  client: PoolClient,
  commissionId: string,
  outcome: "pay_gallery" | "return_to_artist",
  actorId: string,
  note: string
): Promise<ResolveOutcome> {
  return resolve(client, commissionId, outcome, { kind: "admin", actorId, note });
}

export interface SettleResult {
  paid: number;
  payoutClosed: number;
  errors: number;
}

/**
 * Pay every held commission whose `transfer:<order item>` chain write has
 * confirmed. Each in its own transaction. Run by the daily order sweep.
 */
export async function settleFacilitatorCommissions(until = Infinity, limit = 100): Promise<SettleResult> {
  const out: SettleResult = { paid: 0, payoutClosed: 0, errors: 0 };
  const { rows } = await pool.query<{ id: string }>(
    `select fc.id from facilitator_commissions fc
       join chain_outbox co on co.idempotency_key = 'transfer:' || fc.order_item_id
      where fc.status = 'held' and co.kind = 'ownership_transfer' and co.status = 'confirmed'
      order by fc.created_at limit $1`,
    [limit]
  );
  for (const { id } of rows) {
    if (Date.now() > until) break;
    try {
      const r = await inTransaction((c) => payOnTransfer(c, id));
      if (r === "done") out.paid += 1;
      if (r === "payout-closed") {
        out.payoutClosed += 1;
        await alertAdmins(
          `facilitator.payout-closed:${id}`,
          "Gallery commission needs a manual payout",
          `Gallery commission ${id} is due (its certificate transfer confirmed), but the gallery's payout for that order was already paid or held, so it was not changed. Pay this commission as a separate payout and resolve it on the Finance Admin page.`
        );
      }
    } catch (e) {
      out.errors += 1;
      console.error("[consignments] settling gallery commission failed", id, e);
    }
  }
  return out;
}
