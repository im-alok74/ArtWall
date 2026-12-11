import "server-only";

import { effectiveRoyalty, type ApprovedRoyalty } from "@/features/royalty/royalty";

type Query = (text: string, params: unknown[]) => Promise<unknown[]>;

/** The royalty a registration of this artwork uses: the approved one (0110) or the default. */
export async function royaltyForRegistration(query: Query, artworkId: string, defaultBps: number): Promise<ApprovedRoyalty> {
  const rows = (await query(`select royalty_bps, receiver_address from artwork_royalties where artwork_id = $1`, [artworkId])) as {
    royalty_bps: number;
    receiver_address: string | null;
  }[];
  const r = rows[0];
  const found = r !== undefined && r.royalty_bps !== undefined && r.royalty_bps !== null;
  return effectiveRoyalty(found ? { royaltyBps: Number(r.royalty_bps), receiverAddress: r.receiver_address } : null, defaultBps);
}
