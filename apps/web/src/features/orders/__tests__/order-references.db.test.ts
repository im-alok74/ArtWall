import { afterAll, describe, expect, it } from "vitest";

import { makeUser, purgeTestData, q, tid } from "@/test/fixtures";

/** 0091 (D13/D14): order rows cannot name people who do not exist, or lose them. */
afterAll(purgeTestData);

const insertOrder = (buyerId: string) => {
  const id = tid("ord");
  return q(
    `insert into orders (id, order_number, buyer_id, buyer_email, buyer_phone, subtotal_paise, shipping_paise, total_paise, shipping_address, expires_at)
     values ($1, $1, $2, 'x@example.test', '1', 100, 0, 100, '{}', now()) returning id`,
    [id, buyerId]
  );
};

describe("order references (0091)", () => {
  it("refuses an order for a buyer that does not exist", async () => {
    await expect(insertOrder(tid("ghost"))).rejects.toThrow(/orders_buyer_id_fkey/);
  });

  it("refuses to delete a user out from under their order", async () => {
    const buyer = (await makeUser()).id;
    await insertOrder(buyer);
    await expect(q(`delete from "user" where id = $1`, [buyer])).rejects.toThrow(/orders_buyer_id_fkey/);
  });
});
