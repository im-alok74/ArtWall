import "server-only";

import { pool } from "@/lib/db/index";

/** Read models for the three consignment pages (§A15). Plain SQL, no money math. */

export interface ConsignmentRow {
  id: string;
  artworkId: string;
  title: string | null;
  kind: string;
  commissionBps: number;
  status: string;
  note: string | null;
  counterpartyName: string | null;
  proposedAt: Date;
  confirmedAt: Date | null;
}

async function listConsignments(column: "gallery_user_id" | "artist_user_id", userId: string): Promise<ConsignmentRow[]> {
  const other = column === "gallery_user_id" ? "artist_user_id" : "gallery_user_id";
  const { rows } = await pool.query<{
    id: string; artwork_id: string; title: string | null; kind: string; commission_bps: number; status: string;
    note: string | null; counterparty: string | null; proposed_at: Date; confirmed_at: Date | null;
  }>(
    `select c.id, c.artwork_id, a.title, c.kind, c.commission_bps, c.status, c.note, u.name as counterparty, c.proposed_at, c.confirmed_at
     from consignments c
     left join artworks a on a.id = c.artwork_id
     left join "user" u on u.id = c.${other}
     where c.${column} = $1
     order by (c.status in ('proposed', 'active')) desc, c.proposed_at desc
     limit 200`,
    [userId]
  );
  return rows.map((r) => ({
    id: r.id, artworkId: r.artwork_id, title: r.title, kind: r.kind, commissionBps: Number(r.commission_bps), status: r.status,
    note: r.note, counterpartyName: r.counterparty, proposedAt: r.proposed_at, confirmedAt: r.confirmed_at,
  }));
}

export const consignmentsForGallery = (userId: string) => listConsignments("gallery_user_id", userId);
export const consignmentsForArtist = (userId: string) => listConsignments("artist_user_id", userId);

export async function isActiveCurator(userId: string): Promise<boolean> {
  const { rowCount } = await pool.query(`select 1 from curators where user_id = $1 and status = 'active'`, [userId]);
  return (rowCount ?? 0) > 0;
}

export interface HeldCommissionRow {
  id: string;
  orderNumber: string;
  title: string;
  galleryName: string | null;
  amountPaise: number;
  createdAt: Date;
  /** The certificate transfer chain write for this work, if one was queued. */
  transferStatus: string | null;
}

export async function heldGalleryCommissions(): Promise<HeldCommissionRow[]> {
  const { rows } = await pool.query<{
    id: string; order_number: string; title: string; gallery: string | null; amount_paise: number; created_at: Date; transfer_status: string | null;
  }>(
    `select fc.id, o.order_number, i.title_snapshot as title, u.name as gallery, fc.amount_paise, fc.created_at, co.status as transfer_status
     from facilitator_commissions fc
     join order_items i on i.id = fc.order_item_id
     join orders o on o.id = i.order_id
     left join "user" u on u.id = fc.facilitator_user_id
     left join chain_outbox co on co.idempotency_key = 'transfer:' || fc.order_item_id
     where fc.status = 'held'
     order by fc.created_at
     limit 200`
  );
  return rows.map((r) => ({
    id: r.id, orderNumber: r.order_number, title: r.title, galleryName: r.gallery, amountPaise: Number(r.amount_paise),
    createdAt: r.created_at, transferStatus: r.transfer_status,
  }));
}
