import "server-only";

import { pool } from "@/lib/db/index";

/** Read models for the wallet page and Finance's withdrawal queue (0115). */

export interface WalletView {
  balancePaise: number;
  entries: { id: string; amountPaise: number; kind: string; note: string | null; createdAt: Date }[];
  withdrawals: { id: string; amountPaise: number; status: string; note: string | null; createdAt: Date }[];
  identityVerified: boolean;
}

export async function walletFor(userId: string): Promise<WalletView> {
  const [acc, entries, wds, idv] = await Promise.all([
    pool.query<{ balance_paise: string }>(`select balance_paise from rang_accounts where user_id = $1`, [userId]),
    pool.query<{ id: string; amount_paise: string; kind: string; note: string | null; created_at: Date }>(
      `select id, case when direction = 'debit' then -amount_paise else amount_paise end as amount_paise, kind, note, created_at
       from rang_entries where user_id = $1 order by created_at desc limit 100`,
      [userId]
    ),
    pool.query<{ id: string; amount_paise: string; status: string; note: string | null; created_at: Date }>(
      `select id, amount_paise, status, note, created_at from rang_withdrawals where user_id = $1 order by created_at desc limit 20`,
      [userId]
    ),
    pool.query<{ identity_verified: boolean }>(`select identity_verified from "user" where id = $1`, [userId]),
  ]);
  return {
    balancePaise: Number(acc.rows[0]?.balance_paise ?? 0),
    entries: entries.rows.map((e) => ({ id: e.id, amountPaise: Number(e.amount_paise), kind: e.kind, note: e.note, createdAt: e.created_at })),
    withdrawals: wds.rows.map((w) => ({ id: w.id, amountPaise: Number(w.amount_paise), status: w.status, note: w.note, createdAt: w.created_at })),
    identityVerified: Boolean(idv.rows[0]?.identity_verified),
  };
}

export interface OpenWithdrawal {
  id: string;
  name: string | null;
  email: string | null;
  identityVerified: boolean;
  amountPaise: number;
  createdAt: Date;
}

export async function openWithdrawals(): Promise<OpenWithdrawal[]> {
  const { rows } = await pool.query<{ id: string; name: string | null; email: string | null; identity_verified: boolean; amount_paise: string; created_at: Date }>(
    `select w.id, u.name, u.email, u.identity_verified, w.amount_paise, w.created_at
     from rang_withdrawals w left join "user" u on u.id = w.user_id
     where w.status = 'requested' order by w.created_at limit 200`
  );
  return rows.map((r) => ({ id: r.id, name: r.name, email: r.email, identityVerified: r.identity_verified, amountPaise: Number(r.amount_paise), createdAt: r.created_at }));
}
