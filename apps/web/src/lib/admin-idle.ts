import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Admin idle timeout. The cookie is only a timer (the last admin-area request
 * time, signed so a client cannot forge a fresh one); who the user is still
 * comes from the verified JWT, never from here.
 */
export const ADMIN_IDLE_MS = 30 * 60 * 1000;
export const ADMIN_ACTIVITY_COOKIE = "aw_admin_seen";

const ADMIN_PATH = /^\/(admin|physical-wall\/admin)(\/|$)/;
export const isAdminPath = (pathname: string) => ADMIN_PATH.test(pathname);

// Same root secret as src/lib/server-secret.ts (that module is server-only, so it cannot be imported
// by the proxy); purpose-separated so a timer value is never a valid token elsewhere.
function timerKey(): string | null {
  const secret = process.env.SERVER_SECRET ?? process.env.BETTER_AUTH_SECRET;
  return secret ? `${secret}:admin-idle:v1` : null;
}
const mac = (key: string, ts: string) => createHmac("sha256", key).update(ts).digest("hex");

/** Cookie value for "active at `now`": `<ms>.<hmac>`. Empty string when no secret is configured (always expired). */
export function signAdminTimer(now = Date.now()): string {
  const key = timerKey();
  return key ? `${now}.${mac(key, String(now))}` : "";
}

/** "ok" while the last signed activity is within the window; missing, unsigned, forged or unreadable is expired. */
export function adminIdleState(cookieValue: string | undefined, now = Date.now()): "ok" | "expired" {
  const key = timerKey();
  const [ts, sig] = (cookieValue ?? "").split(".");
  if (!key || !ts || !sig) return "expired";
  const want = Buffer.from(mac(key, ts));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return "expired";
  const seen = Number(ts);
  if (!Number.isFinite(seen) || seen > now + 60_000) return "expired";
  return now - seen > ADMIN_IDLE_MS ? "expired" : "ok";
}

export const adminActivityCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};
