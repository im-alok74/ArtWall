import { afterAll, describe, expect, it } from "vitest";

import { escalateToHuman } from "@/features/assistant/actions";
import {
  createInquiry,
  getMyInquiries,
  getUnreadInquiryCount,
  markInquiryRead,
  replyToInquiry,
} from "@/features/inquiries/actions";
import { actAs, type TestUser } from "@/test/db-setup";
import { makeArtwork, makeProfile, makeUser, purgeTestData, q } from "@/test/fixtures";

/** B17: a message to a real person has to reach them, in both directions. */
afterAll(purgeTestData);

const queued = async (user: TestUser) =>
  (await q(`select 1 from pw_notifications where user_id = $1 and kind = 'inquiry.message'`, [user.id])).length;

describe("inquiry notifications (B17)", () => {
  it("tells the owner about an inquiry, and the sender about the reply", async () => {
    const owner = await makeUser();
    const sender = await makeUser();
    await makeProfile(owner.id);
    const artworkId = await makeArtwork(owner.id);

    actAs(sender);
    const created = await createInquiry({ artworkId, body: "Is it available?" });
    if (!created.ok) throw new Error(created.error);
    const { inquiryId } = created.data;
    expect(await queued(owner)).toBe(1);
    expect(await getUnreadInquiryCount()).toBe(0);

    actAs(owner);
    expect((await replyToInquiry({ inquiryId, body: "Yes." })).ok).toBe(true);
    expect(await queued(sender)).toBe(1);

    actAs(sender);
    expect(await getUnreadInquiryCount()).toBe(1);
    expect((await getMyInquiries()).find((t) => t.id === inquiryId)?.unread).toBe(true);
    await markInquiryRead(inquiryId);
    expect(await getUnreadInquiryCount()).toBe(0);

    expect((await replyToInquiry({ inquiryId, body: "Great." })).ok).toBe(true);
    expect(await queued(owner)).toBe(2);
  });

  it("tells the support recipient about an assistant escalation", async () => {
    await makeUser("admin");
    const sender = await makeUser();

    actAs(sender);
    const result = await escalateToHuman({ question: "Can someone help?", transcript: [] });
    if (!result.ok) throw new Error(result.error);
    const rows = await q(
      `select 1 from inquiries i join pw_notifications n on n.user_id = i.recipient_id
       where i.id = $1 and n.kind = 'inquiry.message' and n.dedupe_key like 'inquiry.message:%'`,
      [result.data.inquiryId]
    );
    expect(rows.length).toBeGreaterThan(0);
  });
});
