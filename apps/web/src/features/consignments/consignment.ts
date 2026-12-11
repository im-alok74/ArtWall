import { z } from "zod";

/**
 * Bible §A15: a gallery earns commission on a sale only when it is recorded as
 * the facilitator and the certificate actually transfers to the buyer. The
 * facilitator comes from a consignment the gallery recorded and the artist
 * confirmed (0113), never from the path the buyer took to the work.
 *
 * Pure: schemas, the rate rule and SQL fragments. No I/O here.
 */

export type ConsignmentKind = "consignment" | "gallery";
export type ConsignmentStatus = "proposed" | "active" | "rejected" | "ended";

/** Which commission_policies kind caps each agreement kind (Bible §12: consignment 15%, gallery 5%). */
export const POLICY_KIND_FOR: Record<ConsignmentKind, "consignment_commission" | "gallery_commission"> = {
  consignment: "consignment_commission",
  gallery: "gallery_commission",
};

export const KIND_LABEL: Record<ConsignmentKind, string> = {
  consignment: "Consignment",
  gallery: "Gallery representation",
};

const id = z.string().trim().min(1).max(64);

export const proposeSchema = z.object({
  artworkId: id,
  kind: z.enum(["consignment", "gallery"]),
  /** Optional: defaults to the active policy rate for the kind, and may not exceed it. */
  commissionBps: z.coerce.number().int().min(1, "The rate must be at least 0.01%.").max(10_000).optional(),
  note: z.string().trim().max(1000).optional(),
});

export const respondSchema = z.object({ consignmentId: id, accept: z.boolean() });
export const endSchema = z.object({ consignmentId: id, reason: z.string().trim().max(500).optional() });
export const resolveSchema = z.object({
  commissionId: id,
  outcome: z.enum(["pay_gallery", "return_to_artist"]),
  note: z.string({ error: "Say why." }).trim().min(5, "Say why, in a few words.").max(1000),
});

/** The agreed rate: the gallery's proposal if given, else the policy rate; never above the policy cap. */
export function agreedRate(proposedBps: number | undefined, policyCapBps: number): number {
  if (!Number.isInteger(policyCapBps) || policyCapBps <= 0) throw new RangeError("No commission rate is set for this kind of agreement.");
  const bps = proposedBps ?? policyCapBps;
  if (bps > policyCapBps) throw new RangeError(`The rate can be at most ${policyCapBps / 100}% for this kind of agreement.`);
  return bps;
}

/**
 * SQL: the active agreement for artwork alias `a`, as `fac` (consignment_id,
 * gallery_user_id, commission_bps). Only while the gallery is still an active
 * curator, the artwork still belongs to the artist who confirmed it, and the
 * gallery is not the buyer (`buyerParam`).
 */
export const activeFacilitatorJoin = (buyerParam: string) => `left join lateral (
       select cs.id as consignment_id, cs.gallery_user_id, cs.commission_bps
       from consignments cs
       join curators cu on cu.user_id = cs.gallery_user_id and cu.status = 'active'
       where cs.artwork_id = a.id and cs.status = 'active' and cs.artist_user_id = a."userId"
         and cs.gallery_user_id <> ${buyerParam}
       limit 1
     ) fac on true`;

/** Map the `fac` columns to a CartLine facilitator. */
export function facilitatorFromRow(r: { consignment_id: string | null; gallery_user_id: string | null; commission_bps: number | null }) {
  if (!r.consignment_id || !r.gallery_user_id || !r.commission_bps) return null;
  return { userId: r.gallery_user_id, consignmentId: r.consignment_id, bps: Number(r.commission_bps) };
}
