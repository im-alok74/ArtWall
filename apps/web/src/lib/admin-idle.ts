/**
 * Admin idle timeout. The cookie is only a timer (the last admin-area request
 * time); who the user is still comes from the verified JWT, never from here.
 */
export const ADMIN_IDLE_MS = 30 * 60 * 1000;
export const ADMIN_ACTIVITY_COOKIE = "aw_admin_seen";

const ADMIN_PATH = /^\/(admin|physical-wall\/admin)(\/|$)/;
export const isAdminPath = (pathname: string) => ADMIN_PATH.test(pathname);

/** "ok" while the last activity is within the window; a missing or unreadable value counts as expired. */
export function adminIdleState(cookieValue: string | undefined, now = Date.now()): "ok" | "expired" {
  const seen = Number(cookieValue);
  if (!cookieValue || !Number.isFinite(seen) || seen > now + 60_000) return "expired";
  return now - seen > ADMIN_IDLE_MS ? "expired" : "ok";
}

export const adminActivityCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};
