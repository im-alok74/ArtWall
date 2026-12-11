"use server";

import { revalidatePath } from "next/cache";

import {
  agreedRate,
  endSchema,
  POLICY_KIND_FOR,
  proposeSchema,
  resolveSchema,
  respondSchema,
  type ConsignmentStatus,
} from "@/features/consignments/consignment";
import { resolveByAdmin } from "@/features/consignments/settle";
import { attempt, inTransaction, newId, parseInput, PreconditionError, type Result } from "@/features/physical-wall/actions/shared";
import { recordAuditIn } from "@/features/physical-wall/audit";
import { getActor, hasAdminRole, NotAuthorisedError, requireAdminRole } from "@/features/physical-wall/authorize";
import { getActiveCommissionPolicy } from "@/features/policy/commission";

const GALLERY_PAGE = "/curator/consignments";
const ARTIST_PAGE = "/studio/consignments";
const FINANCE_PAGE = "/physical-wall/admin/console/finance-admin/gallery-commissions";

function refresh() {
  revalidatePath(GALLERY_PAGE);
  revalidatePath(ARTIST_PAGE);
  revalidatePath(FINANCE_PAGE);
}

/**
 * §A15: a gallery (an active curator) records that it consigns or represents an
 * artwork. Nothing changes for buyers until the artist confirms it. The rate is
 * the gallery's proposal, or the active policy rate, and never above that rate.
 */
export async function proposeConsignment(raw: unknown): Promise<Result<{ id: string; commissionBps: number }>> {
  return attempt("proposeConsignment", async () => {
    const input = parseInput(proposeSchema, raw);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const policy = await getActiveCommissionPolicy(POLICY_KIND_FOR[input.kind]);
    let bps: number;
    try {
      bps = agreedRate(input.commissionBps, policy.rateBps);
    } catch (e) {
      throw new PreconditionError((e as Error).message);
    }
    const id = newId("cons");
    await inTransaction(async (client) => {
      const cur = await client.query(`select 1 from curators where user_id = $1 and status = 'active'`, [actor.id]);
      if ((cur.rowCount ?? 0) === 0) throw new PreconditionError("Only an approved curator or gallery can record a consignment.");
      const { rows } = await client.query<{ userId: string }>(`select "userId" from artworks where id = $1 for update`, [input.artworkId]);
      const artist = rows[0]?.userId;
      if (!artist) throw new PreconditionError("Artwork not found");
      if (artist === actor.id) throw new PreconditionError("You can't consign your own work.");
      const live = await client.query(`select 1 from consignments where artwork_id = $1 and status in ('proposed', 'active')`, [input.artworkId]);
      if ((live.rowCount ?? 0) > 0) throw new PreconditionError("This artwork already has a consignment waiting or in place.");
      await client.query(
        `insert into consignments (id, artwork_id, gallery_user_id, artist_user_id, kind, commission_bps, commission_policy_id, note)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, input.artworkId, actor.id, artist, input.kind, bps, policy.id, input.note ?? null]
      );
      await recordAuditIn(client, {
        actor,
        action: "consignment.proposed",
        subjectType: "artwork",
        subjectId: input.artworkId,
        before: null,
        after: { consignmentId: id, kind: input.kind, commissionBps: bps, policyId: policy.id },
      });
    });
    refresh();
    return { id, commissionBps: bps };
  });
}

/** The artist accepts or turns down a proposed consignment of their own work. */
export async function respondToConsignment(raw: unknown): Promise<Result<{ status: ConsignmentStatus }>> {
  return attempt("respondToConsignment", async () => {
    const input = parseInput(respondSchema, raw);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const status: ConsignmentStatus = input.accept ? "active" : "rejected";
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ artwork_id: string; artist_user_id: string; status: string; owner: string | null }>(
        `select c.artwork_id, c.artist_user_id, c.status, a."userId" as owner
         from consignments c left join artworks a on a.id = c.artwork_id where c.id = $1 for update of c`,
        [input.consignmentId]
      );
      const c = rows[0];
      if (!c || c.artist_user_id !== actor.id) throw new PreconditionError("Consignment not found");
      if (c.status !== "proposed") throw new PreconditionError(`This consignment is already ${c.status}.`);
      if (input.accept && c.owner !== actor.id) throw new PreconditionError("This artwork is no longer yours, so you can't accept a consignment for it.");
      await client.query(`update consignments set status = $2, confirmed_at = case when $2 = 'active' then now() else null end where id = $1`, [
        input.consignmentId,
        status,
      ]);
      await recordAuditIn(client, {
        actor,
        action: input.accept ? "consignment.confirmed" : "consignment.rejected",
        subjectType: "artwork",
        subjectId: c.artwork_id,
        before: { consignmentId: input.consignmentId, status: c.status },
        after: { consignmentId: input.consignmentId, status },
      });
    });
    refresh();
    return { status };
  });
}

/**
 * End an agreement: the gallery, the artist, or an Operations or Finance Admin.
 * Not retroactive: orders already placed keep their facilitator.
 */
export async function endConsignment(raw: unknown): Promise<Result<{ status: "ended" }>> {
  return attempt("endConsignment", async () => {
    const input = parseInput(endSchema, raw);
    const actor = await getActor();
    if (!actor) throw new NotAuthorisedError("artist");
    const isAdmin = (await hasAdminRole(actor, "operations_admin")) || (await hasAdminRole(actor, "finance_admin"));
    await inTransaction(async (client) => {
      const { rows } = await client.query<{ artwork_id: string; gallery_user_id: string; artist_user_id: string; status: string }>(
        `select artwork_id, gallery_user_id, artist_user_id, status from consignments where id = $1 for update`,
        [input.consignmentId]
      );
      const c = rows[0];
      if (!c || (c.gallery_user_id !== actor.id && c.artist_user_id !== actor.id && !isAdmin)) throw new PreconditionError("Consignment not found");
      if (c.status !== "proposed" && c.status !== "active") throw new PreconditionError(`This consignment is already ${c.status}.`);
      await client.query(`update consignments set status = 'ended', ended_at = now(), ended_by = $2 where id = $1`, [input.consignmentId, actor.id]);
      await recordAuditIn(client, {
        actor,
        action: "consignment.ended",
        subjectType: "artwork",
        subjectId: c.artwork_id,
        before: { consignmentId: input.consignmentId, status: c.status },
        after: { consignmentId: input.consignmentId, status: "ended", reason: input.reason ?? null },
      });
    });
    refresh();
    return { status: "ended" };
  });
}

/**
 * Finance Admin: decide a held gallery commission whose certificate has not
 * transferred (for example a buyer with no wallet). Pay the gallery, or return
 * it to the artist. A reason is required and audited.
 */
export async function resolveGalleryCommission(raw: unknown): Promise<Result<{ outcome: "pay_gallery" | "return_to_artist" }>> {
  return attempt("resolveGalleryCommission", async () => {
    const input = parseInput(resolveSchema, raw);
    const actor = await requireAdminRole("finance_admin");
    await inTransaction(async (client) => {
      const r = await resolveByAdmin(client, input.commissionId, input.outcome, actor.id, input.note);
      if (r === "not-held") throw new PreconditionError("This commission has already been settled.");
      if (r === "payout-closed") {
        throw new PreconditionError("The payee's payout for this order was already paid or held. Pay this commission as a separate payout first.");
      }
      await recordAuditIn(client, {
        actor,
        action: input.outcome === "pay_gallery" ? "gallery_commission.paid_by_admin" : "gallery_commission.returned_by_admin",
        subjectType: "facilitator_commission",
        subjectId: input.commissionId,
        before: { status: "held" },
        after: { status: input.outcome === "pay_gallery" ? "paid" : "returned", note: input.note },
      });
    });
    refresh();
    return { outcome: input.outcome };
  });
}
