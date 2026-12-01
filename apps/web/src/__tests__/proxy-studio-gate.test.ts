import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getClaims = vi.fn();

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims } }),
}));

import { proxy } from "@/proxy";

const request = (path: string) => new NextRequest(`http://localhost:3000${path}`);

describe("proxy: anonymous visitors to /studio", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://localhost:54321");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    getClaims.mockReset();
  });

  it("redirects a definitely-signed-out visitor to sign-in, keeping the deep link", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    const res = await proxy(request("/studio/orders?tab=paid"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "http://localhost:3000/sign-in?callbackUrl=%2Fstudio%2Forders%3Ftab%3Dpaid"
    );
  });

  it("still applies the CSP headers to the redirect", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    const res = await proxy(request("/studio"));

    expect(res.headers.get("content-security-policy")).toBeTruthy();
    expect(res.headers.get("content-security-policy-report-only")).toBeTruthy();
  });

  it("lets a signed-in visitor through", async () => {
    getClaims.mockResolvedValue({ data: { claims: { sub: "user-1" } }, error: null });

    const res = await proxy(request("/studio/orders"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("does not redirect when Supabase cannot tell (an error is not 'signed out')", async () => {
    getClaims.mockResolvedValue({ data: null, error: new Error("JWKS fetch failed") });

    const res = await proxy(request("/studio/orders"));

    expect(res.headers.get("location")).toBeNull();
  });

  it("does not redirect when getClaims throws", async () => {
    getClaims.mockRejectedValue(new Error("network down"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await proxy(request("/studio"));

    expect(res.headers.get("location")).toBeNull();
  });

  it("leaves public pages alone for signed-out visitors", async () => {
    getClaims.mockResolvedValue({ data: null, error: null });

    const res = await proxy(request("/discover"));

    expect(res.headers.get("location")).toBeNull();
  });
});
