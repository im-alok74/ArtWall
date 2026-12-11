import { beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_IDLE_MS, adminIdleState, isAdminPath, signAdminTimer } from "@/lib/admin-idle";

const now = 1_800_000_000_000;
const min = 60_000;

beforeEach(() => vi.stubEnv("SERVER_SECRET", "test-secret"));
const at = (t: number) => signAdminTimer(t);

describe("adminIdleState", () => {
  it("is ok when fresh and at 29 minutes", () => {
    expect(adminIdleState(at(now), now)).toBe("ok");
    expect(adminIdleState(at(now - 29 * min), now)).toBe("ok");
  });
  it("is expired at 31 minutes, when missing, unreadable or in the future", () => {
    expect(adminIdleState(at(now - 31 * min), now)).toBe("expired");
    expect(adminIdleState(undefined, now)).toBe("expired");
    expect(adminIdleState("abc", now)).toBe("expired");
    expect(adminIdleState(String(now), now)).toBe("expired"); // unsigned
    expect(adminIdleState(`${now}.deadbeef`, now)).toBe("expired"); // forged
    const old = at(now - 31 * min);
    expect(adminIdleState(`${now}.${old.split(".")[1]}`, now)).toBe("expired"); // fresh time with an old signature
    expect(adminIdleState(at(now + 10 * min), now)).toBe("expired");
  });
  it("uses one 30 minute constant", () => expect(ADMIN_IDLE_MS).toBe(30 * min));
});

describe("isAdminPath", () => {
  it("covers both admin trees and nothing else", () => {
    for (const p of ["/admin", "/admin/users", "/physical-wall/admin", "/physical-wall/admin/moderation"]) expect(isAdminPath(p)).toBe(true);
    for (const p of ["/administrator", "/studio", "/physical-wall", "/artwork/admin"]) expect(isAdminPath(p)).toBe(false);
  });
});
