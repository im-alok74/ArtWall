import "server-only";

import type { PoolClient } from "pg";

import { newId, PreconditionError } from "@/features/physical-wall/actions/shared";

/**
 * Rang wallet movements (0115). Every change of a balance is one append-only
 * `rang_entries` row plus the matching change to `rang_accounts.balance_paise`,
 * in the caller's transaction. The account row is locked first, and its
 * `balance_paise >= 0` check means a balance can never be overdrawn.
 *
 * Ledger (pw_ledger, rows sum to zero, as everywhere else):
 *   earning  : -amount payout_owed      +amount rang_wallet
 *   paid out : -amount rang_wallet      +amount rang_withdrawal_paid
 *   spent    : -amount rang_wallet      +amount rang_spent
 *   refunded : -amount escrow_refund    +amount rang_wallet
 */

export type RangKind = "earning" | "withdrawal" | "withdrawal_reversed" | "spend" | "spend_refunded";

export async function rangPayoutsOn(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ rang_payouts: boolean }>(`select rang_payouts from marketplace_settings where id = 1`);
  return rows[0]?.rang_payouts ?? false;
}

/** Apply one movement. Returns false (and changes nothing) if this source was already applied. */
export async function moveRang(client: PoolClient, userId: string, amountPaise: number, kind: RangKind, sourceRef: string, note: string): Promise<boolean> {
  if (!Number.isInteger(amountPaise) || amountPaise === 0) throw new RangeError("A Rang movement must be a whole, non-zero number of paise.");
  await client.query(`insert into rang_accounts (user_id) values ($1) on conflict (user_id) do nothing`, [userId]);
  const { rows } = await client.query<{ balance_paise: string }>(`select balance_paise from rang_accounts where user_id = $1 for update`, [userId]);
  if (amountPaise < 0 && Number(rows[0].balance_paise) + amountPaise < 0) throw new PreconditionError("That is more Rang than the wallet holds.");
  const ins = await client.query(
    `insert into rang_entries (id, user_id, direction, amount_paise, kind, source_ref, note) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (source_ref) do nothing returning id`,
    [newId("rang"), userId, amountPaise > 0 ? "credit" : "debit", Math.abs(amountPaise), kind, sourceRef, note]
  );
  if ((ins.rowCount ?? 0) === 0) return false;
  await client.query(`update rang_accounts set balance_paise = balance_paise + $2, updated_at = now() where user_id = $1`, [userId, amountPaise]);
  return true;
}

async function ledgerPair(client: PoolClient, out: string, into: string, amountPaise: number, ref: string, note: string, createdBy: string | null) {
  for (const [type, category, suffix] of [
    ["expense", out, "out"],
    ["revenue", into, "in"],
  ] as const) {
    await client.query(
      `insert into pw_ledger (id, type, category, amount_paise, note, entry_date, source_ref, created_by)
       values ($1, $2, $3, $4, $5, current_date, $6, $7)
       on conflict do nothing`,
      [newId("led"), type, category, amountPaise, note, `${ref}:${suffix}`, createdBy]
    );
  }
}

/**
 * Credit every payout of this sub-order that is still owed to its payee's Rang
 * wallet, and mark it paid (settled_via 'rang'). Called right after the payouts
 * are created (escrow release, gallery commission). Off: does nothing, and the
 * payouts wait for Finance to pay by bank as before.
 */
export async function creditOwedPayouts(client: PoolClient, sellerOrderId: string, onlyKind: string | null = null): Promise<number> {
  if (!(await rangPayoutsOn(client))) return 0;
  const { rows } = await client.query<{ id: string; payee_user_id: string; payee_kind: string; amount_paise: number }>(
    `select id, payee_user_id, payee_kind, amount_paise from payouts
      where seller_order_id = $1 and status = 'owed' and settled_via is null and ($2::text is null or payee_kind = $2)
      order by id for update`,
    [sellerOrderId, onlyKind]
  );
  let n = 0;
  for (const p of rows) {
    const amount = Number(p.amount_paise);
    if (await moveRang(client, p.payee_user_id, amount, "earning", `payout:${p.id}`, `Earnings (${p.payee_kind}) from order ${sellerOrderId}`)) {
      await ledgerPair(client, "payout_owed", "rang_wallet", amount, `rang:payout:${p.id}`, `Payout ${p.id} credited as Rang`, null);
    }
    await client.query(`update payouts set status = 'paid', settled_via = 'rang', paid_at = now(), updated_at = now() where id = $1`, [p.id]);
    n += 1;
  }
  return n;
}

/**
 * A payout already credited as Rang grows (a second work's gallery commission on
 * the same sub-order): add to it and credit the difference. Returns false if the
 * payout was paid by bank, which must not change.
 */
export async function topUpRangPayout(client: PoolClient, payoutId: string, amountPaise: number, sourceRef: string): Promise<boolean> {
  const { rows } = await client.query<{ payee_user_id: string; status: string; settled_via: string | null }>(
    `select payee_user_id, status, settled_via from payouts where id = $1 for update`,
    [payoutId]
  );
  const p = rows[0];
  if (!p || p.status !== "paid" || p.settled_via !== "rang") return false;
  if (await moveRang(client, p.payee_user_id, amountPaise, "earning", `payout:${payoutId}:${sourceRef}`, `Earnings added to payout ${payoutId}`)) {
    await client.query(`update payouts set amount_paise = amount_paise + $2, updated_at = now() where id = $1`, [payoutId, amountPaise]);
    await ledgerPair(client, "payout_owed", "rang_wallet", amountPaise, `rang:payout:${payoutId}:${sourceRef}`, `Payout ${payoutId} top-up credited as Rang`, null);
  }
  return true;
}

/** Ledger rows for a withdrawal Finance has paid to the bank. */
export function ledgerWithdrawalPaid(client: PoolClient, withdrawalId: string, amountPaise: number, adminId: string) {
  return ledgerPair(client, "rang_wallet", "rang_withdrawal_paid", amountPaise, `rang:withdrawal:${withdrawalId}`, `Rang withdrawal ${withdrawalId} paid to bank`, adminId);
}

/** Ledger rows for Rang spent on an order (its escrow capture is written by the checkout settlement). */
export function ledgerRangSpent(client: PoolClient, orderId: string, amountPaise: number) {
  return ledgerPair(client, "rang_wallet", "rang_spent", amountPaise, `rang:order:${orderId}`, `Order ${orderId} paid with Rang`, null);
}

/** Ledger rows for a refund returned to the buyer's Rang wallet (escrow's own refund rows are written by refundFromEscrow). */
export function ledgerRangRefunded(client: PoolClient, refundId: string, amountPaise: number) {
  return ledgerPair(client, "escrow_refund", "rang_wallet", amountPaise, `rang:refund:${refundId}`, `Refund ${refundId} returned as Rang`, null);
}
