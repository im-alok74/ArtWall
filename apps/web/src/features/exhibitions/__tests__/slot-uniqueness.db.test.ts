import { afterAll, describe, expect, it } from "vitest";

import { actAs } from "@/test/db-setup";
import { makeUser, purgeTestData, q, tid } from "@/test/fixtures";
import { createExhibition } from "@/features/exhibitions/actions";

afterAll(purgeTestData);

describe("one live exhibition per wall slot (0094)", () => {
  it("refuses a second live exhibition on a slot, and allows one to queue", async () => {
    const owner = await makeUser();
    actAs(owner);
    const make = async () => {
      const r = await createExhibition({ title: `betest ${tid("show")}`, startDate: "2034-01-01", endDate: "2034-01-31" });
      if (!r.ok) throw new Error(r.error);
      return r.data;
    };
    const first = await make();
    const second = await make();
    const slot = tid("slot");
    await q(`insert into slots (id, wall_id, label) values ($1, 'wall_default', $1)`, [slot]);
    const place = (id: string, status: string) =>
      q(`update exhibitions set wall_slot_id = $2, status = $3 where id = $1`, [id, slot, status]);

    await place(first, "published");
    await place(second, "scheduled");
    await expect(place(second, "installing")).rejects.toThrow(/exhibitions_one_live_per_slot/);
    await place(first, "ended");
    await place(second, "installing");
    await q(`delete from slots where id = $1`, [slot]);
  });
});
