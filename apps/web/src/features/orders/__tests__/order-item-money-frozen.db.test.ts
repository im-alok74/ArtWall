import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeArtwork, makeUser, purgeTestData, q, tid } from "@/test/fixtures";

afterAll(purgeTestData);
beforeAll(async () => {
  if ((await q(`select 1 from commission_policy_versions where effective_to is null`)).length === 0) {
    await q(
      `insert into commission_policy_versions (id, version, platform_bps, artist_bps, curator_bps, venue_bps, royalty_bps)
       values ($1, (select coalesce(max(version), 0) + 1 from commission_policy_versions), 500, 8100, 1000, 0, 400)`,
      [tid("cpv")]
    );
  }
});

describe("an order line's price and split are immutable (0097)", () => {
  it("refuses to rewrite the money columns but still lets the line be released", async () => {
    const buyer = await makeUser();
    const seller = await makeUser();
    const art = await makeArtwork(seller.id, { pricePaise: 100_000 });
    const [policy] = await q<{ id: string }>(`select id from commission_policy_versions limit 1`);
    const [orderId, sellerOrderId, itemId] = [tid("ord"), tid("sord"), tid("oit")];
    await q(
      `insert into orders (id, order_number, buyer_id, buyer_email, buyer_phone, status, subtotal_paise, shipping_paise,
                           total_paise, shipping_address, expires_at)
       values ($1, $1, $2, $3, '9999999999', 'paid', 100000, 0, 100000, '{}', now() + interval '1 day')`,
      [orderId, buyer.id, buyer.email]
    );
    await q(
      `insert into seller_orders (id, order_id, seller_id, status, subtotal_paise, shipping_paise, total_paise,
                                  platform_fee_paise, seller_net_paise, commission_policy_version_id)
       values ($1, $2, $3, 'paid', 100000, 0, 100000, 10000, 90000, $4)`,
      [sellerOrderId, orderId, seller.id, policy.id]
    );
    await q(
      `insert into order_items (id, order_id, seller_order_id, artwork_id, seller_id, title_snapshot,
                                unit_price_paise, platform_fee_paise, seller_net_paise)
       values ($1, $2, $3, $4, $5, 'Work', 100000, 10000, 90000)`,
      [itemId, orderId, sellerOrderId, art, seller.id]
    );

    await expect(q(`update order_items set seller_net_paise = 80000, platform_fee_paise = 20000 where id = $1`, [itemId])).rejects.toThrow(/immutable/);
    await expect(q(`update order_items set unit_price_paise = 1 where id = $1`, [itemId])).rejects.toThrow(/immutable/);

    await q(`update order_items set active = false where id = $1`, [itemId]);
    const [row] = await q<{ active: boolean; seller_net_paise: number }>(`select active, seller_net_paise from order_items where id = $1`, [itemId]);
    expect(row).toEqual({ active: false, seller_net_paise: 90000 });
  });
});
