import "server-only";

import { notifyUser } from "@/features/physical-wall/notifications";

/**
 * Email the other side of a thread. The message text stays on the platform:
 * the mail only says there is one. Never throws (see notifyUser).
 */
export async function notifyInquiryMessage(userId: string, subject: string, messageId: string) {
  await notifyUser("inquiry.message", userId, ({ name }) => ({ name, subject }), `inquiry.message:${messageId}`);
}
