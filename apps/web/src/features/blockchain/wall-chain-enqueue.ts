import "server-only";

import type { PoolClient } from "pg";

import { enqueueChainWrite } from "@/features/blockchain/outbox-store";
import { chainOutboxEnabled } from "@/features/blockchain/sale-chain-enqueue";
import { committedRegisterWrite } from "@/features/blockchain/lazy-mint-register";
import { royaltyForRegistration } from "@/features/royalty/store";
import {
  buildEndWrite,
  buildGoLiveWrites,
  buildSlotActiveWrite,
  exhibitionKey,
  slotActiveFor,
  slotIdFor,
  slotRegisterKey,
} from "@/features/blockchain/wall-chain";

/**
 * Queue the physical wall's chain writes inside the caller's transaction, so
 * the slot state change and its chain record commit or roll back together.
 * Off unless CHAIN_OUTBOX_ENABLED is "true", exactly like sales. Every write
 * is keyed by its on-chain id, so a replayed action queues nothing new.
 */

const runner = (client: PoolClient) => (text: string, params: unknown[]) => client.query(text, params).then((r) => r.rows);

async function hasRow(client: PoolClient, idempotencyKey: string): Promise<boolean> {
  const r = await client.query(`select 1 from chain_outbox where idempotency_key = $1`, [idempotencyKey]);
  return (r.rowCount ?? 0) > 0;
}

/** At go-live (installed -> live): register slot + artwork, attest, schedule, activate. */
export async function enqueueGoLiveChainWrites(client: PoolClient, bookingId: string, pwSlotId: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const { rows } = await client.query<{
    grid_id: string; w_cm: number; h_cm: number; end_date: string;
    artist_id: string; artwork_id: string | null; title: string | null;
  }>(
    `select s.grid_id, sz.w_cm, sz.h_cm, to_char(b.end_date, 'YYYY-MM-DD') as end_date,
            b.artist_id, bs.artwork_id, a.title
       from pw_booking_slots bs
       join pw_bookings b on b.id = bs.booking_id
       join pw_slots s on s.id = bs.slot_id
       join pw_size_catalog sz on sz.id = s.size_id
       left join artworks a on a.id = bs.artwork_id
      where bs.booking_id = $1 and bs.slot_id = $2`,
    [bookingId, pwSlotId],
  );
  const r = rows[0];
  // No catalogued artwork on the booking (a walk-in piece): nothing the registry can name.
  if (!r || !r.artwork_id || !r.title) return 0;
  const royalty = await royaltyForRegistration(runner(client), r.artwork_id, Number(process.env.CHAIN_DEFAULT_ROYALTY_BPS ?? 400));
  const writes = buildGoLiveWrites({
    pwSlotId,
    gridId: r.grid_id,
    widthCm: Number(r.w_cm),
    heightCm: Number(r.h_cm),
    bookingId,
    bookingEndDate: r.end_date,
    artworkId: r.artwork_id,
    artistId: r.artist_id,
    title: r.title,
    royaltyBps: royalty.royaltyBps,
    royaltyReceiver: royalty.receiverAddress,
    nowS: Math.floor(Date.now() / 1000),
  });
  const query = runner(client);
  // §14: an artwork the artist committed to registers with the committed values (and proof).
  const committed = await committedRegisterWrite(query, r.artwork_id);
  for (const w of writes) await enqueueChainWrite(query, w.kind === "artwork_register" && committed ? committed : w);
  return writes.length;
}

/**
 * A live slot comes down (live -> ended, or a force-release of a live slot).
 * Only an exhibition that was queued for the chain is ended there.
 */
export async function enqueueEndChainWrite(client: PoolClient, bookingId: string, pwSlotId: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  if (!(await hasRow(client, exhibitionKey("schedule", bookingId, pwSlotId)))) return 0;
  await enqueueChainWrite(runner(client), buildEndWrite(bookingId, pwSlotId));
  return 1;
}

/** Every slot of a booking still live on the wall ends its exhibition (force-release). Call before the slots are released. */
export async function enqueueEndForLiveSlots(client: PoolClient, bookingId: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const live = await client.query<{ slot_id: string }>(
    `select bs.slot_id from pw_booking_slots bs join pw_slots s on s.id = bs.slot_id
      where bs.booking_id = $1 and s.state = 'live'`,
    [bookingId],
  );
  let n = 0;
  for (const { slot_id } of live.rows) n += await enqueueEndChainWrite(client, bookingId, slot_id);
  return n;
}

/**
 * The booking whose exhibition is open on chain for this slot: the one with a
 * schedule queued for the slot and no end queued yet. Not "the newest paid
 * booking", which may be the next tenant's. Null when the outbox is off.
 */
export async function liveBookingOnSlot(client: PoolClient, pwSlotId: string): Promise<string | null> {
  if (!chainOutboxEnabled()) return null;
  const r = await client.query<{ booking_id: string }>(
    `select s.payload->>'bookingId' as booking_id from chain_outbox s
      where s.kind = 'exhibition_schedule' and s.payload->>'slotId' = $1
        and not exists (select 1 from chain_outbox e
                         where e.kind = 'exhibition_end' and e.payload->>'exhibitionId' = s.payload->>'exhibitionId')
      order by s.created_at desc limit 1`,
    [slotIdFor(pwSlotId)],
  );
  return r.rows[0]?.booking_id ?? null;
}

/**
 * A service-state move on a slot the chain knows about: out of service ->
 * setSlotActive(false), back -> setSlotActive(true). A slot never registered
 * (no work has gone live on it) has nothing to update.
 */
export async function enqueueSlotStateChainWrite(
  client: PoolClient,
  pwSlotId: string,
  from: string,
  to: string,
  newVersion: number,
): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const active = slotActiveFor(from, to);
  if (active === null) return 0;
  if (!(await hasRow(client, slotRegisterKey(pwSlotId)))) return 0;
  await enqueueChainWrite(runner(client), buildSlotActiveWrite(pwSlotId, active, newVersion));
  return 1;
}
