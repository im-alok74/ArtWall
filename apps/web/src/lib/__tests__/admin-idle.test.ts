import { describe, expect, it } from "vitest";

import { ADMIN_IDLE_MS, adminIdleState, isAdminPath } from "@/lib/admin-idle";

const now = 1_800_000_000_000;
const min = 60_000;

describe("adminIdleState", () => {
  it("is ok when fresh and at 29 minutes", () => {
    expect(adminIdleState(String(now), now)).toBe("ok");
    expect(adminIdleState(String(now - 29 * min), now)).toBe("ok");
  });
  it("is expired at 31 minutes, when missing, unreadable or in the future", () => {
    expect(adminIdleState(String(now - 31 * min), now)).toBe("expired");
    expect(adminIdleState(undefined, now)).toBe("expired");
    expect(adminIdleState("abc", now)).toBe("expired");
    expect(adminIdleState(String(now + 10 * min), now)).toBe("expired");
  });
  it("uses one 30 minute constant", () => expect(ADMIN_IDLE_MS).toBe(30 * min));
});

describe("isAdminPath", () => {
  it("covers both admin trees and nothing else", () => {
    for (const p of ["/admin", "/admin/users", "/physical-wall/admin", "/physical-wall/admin/moderation"]) expect(isAdminPath(p)).toBe(true);
    for (const p of ["/administrator", "/studio", "/physical-wall", "/artwork/admin"]) expect(isAdminPath(p)).toBe(false);
  });
});
