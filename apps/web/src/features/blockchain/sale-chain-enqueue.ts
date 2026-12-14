import "server-only";

import type { PoolClient } from "pg";

import { enqueueChainWrite } from "@/features/blockchain/outbox-store";
import { buildNfcBindWrite, buildRegisterWrite, buildSaleChainWrites, buildTransferWrite, tokenIdFor, type SaleItem } from "@/features/blockchain/sale-chain";
import { committedRegisterWrite } from "@/features/blockchain/lazy-mint-register";
import { royaltyForRegistration } from "@/features/royalty/store";

/** Off by default: nothing is queued (and chain_outbox, migration 0090, is not touched) until this is "true". */
export const chainOutboxEnabled = () => process.env.CHAIN_OUTBOX_ENABLED === "true";
const defaultRoyaltyBps = () => Number(process.env.CHAIN_DEFAULT_ROYALTY_BPS ?? 400);

/**
 * Queue the chain record of an NFC tag bound to an artwork. Call inside the binding transaction.
 * Returns the idempotency key when the artwork already had a DIFFERENT tag queued: the chain will
 * refuse this one, so the caller must tell an admin once the transaction has committed.
 */
export async function enqueueNfcBindChainWrites(client: PoolClient, artworkId: string, tagUid: string): Promise<string | null> {
  if (!chainOutboxEnabled()) return null;
  const { rows } = await client.query<{ userId: string; title: string }>(`select "userId", title from artworks where id = $1`, [artworkId]);
  if (!rows[0]) return null;
  const query = (text: string, params: unknown[]) => client.query(text, params).then((r) => r.rows);
  const bind = buildNfcBindWrite(artworkId, tagUid, process.env.CHAIN_NFC_HASH_KEY ?? "");
  const { rows: other } = await client.query(
    `select 1 from chain_outbox where kind = 'nfc_bind' and payload->>'tokenId' = $1 and idempotency_key <> $2 limit 1`,
    [tokenIdFor(artworkId), bind.idempotencyKey],
  );
  // §14: an artwork the artist committed to registers with the committed values (and proof),
  // as the sale and go-live paths do; otherwise with pseudonym defaults.
  const committed = await committedRegisterWrite(query, artworkId);
  const royalty = await royaltyForRegistration(query, artworkId, defaultRoyaltyBps());
  await enqueueChainWrite(query, committed ?? buildRegisterWrite(artworkId, rows[0].userId, rows[0].title, royalty.royaltyBps, royalty.receiverAddress));
  await enqueueChainWrite(query, bind);
  return other.length ? bind.idempotencyKey : null;
}

/**
 * Queue the chain writes for a released seller order. Runs inside the release
 * transaction, so the money release and its chain record commit or roll back
 * together. Re-running (a replayed release) is a no-op: the idempotency keys
 * are the on-chain ids.
 */
export async function enqueueSaleChainWrites(client: PoolClient, sellerOrderId: string): Promise<number> {
  if (!chainOutboxEnabled()) return 0;
  const royaltyBps = defaultRoyaltyBps();
  const { rows } = await client.query<{
    id: string; artwork_id: string; seller_id: string; title_snapshot: string;
    unit_price_paise: number; platform_fee_paise: number; curator_fee_paise: number;
  }>(
    `select id, artwork_id, seller_id, title_snapshot, unit_price_paise, platform_fee_paise, curator_fee_paise
     from order_items where seller_order_id = $1 and artwork_id is not null order by id`,
    [sellerOrderId],
  );
  const query = (text: string, params: unknown[]) => client.query(text, params).then((r) => r.rows);
  // The buyer's proven wallet, if any. No wallet = the artwork stays with the artist's pseudonym owner.
  const { rows: w } = await client.query<{ wallet_address: string | null }>(
    `select coalesce(u.wallet_address, ap.wallet_address) as wallet_address from seller_orders so
       join orders o on o.id = so.order_id
       left join "user" u on u.id = o.buyer_id
       left join artist_profiles ap on ap."userId" = o.buyer_id
      where so.id = $1`,
    [sellerOrderId],
  );
  const buyerWallet = w[0]?.wallet_address ?? null;
  let n = 0;
  for (const r of rows) {
    const item: SaleItem = {
      orderItemId: r.id, artworkId: r.artwork_id, sellerId: r.seller_id, title: r.title_snapshot,
      unitPricePaise: Number(r.unit_price_paise), platformFeePaise: Number(r.platform_fee_paise), curatorFeePaise: Number(r.curator_fee_paise),
    };
    // §14: an artwork the artist committed to registers with the committed values (and proof), not pseudonym defaults.
    const committed = await committedRegisterWrite(query, r.artwork_id);
    // 0110: an admin-approved royalty for this artwork, else the default.
    const royalty = await royaltyForRegistration(query, r.artwork_id, royaltyBps);
    for (const w of buildSaleChainWrites(item, royalty.royaltyBps, royalty.receiverAddress)) {
      await enqueueChainWrite(query, w.kind === "artwork_register" && committed ? committed : w);
      n++;
    }
    if (buyerWallet) {
      await enqueueChainWrite(query, buildTransferWrite(r.id, r.artwork_id, buyerWallet));
      n++;
    }
  }
  return n;
}
