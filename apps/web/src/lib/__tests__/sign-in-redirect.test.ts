import { describe, expect, it } from "vitest";

import { isStudioPath, safeLocalPath, signInRedirectPath, studioReturnPath } from "@/lib/sign-in-redirect";

describe("isStudioPath", () => {
  it("matches the studio root and anything beneath it", () => {
    expect(isStudioPath("/studio")).toBe(true);
    expect(isStudioPath("/studio/orders")).toBe(true);
    expect(isStudioPath("/studio/collections/abc")).toBe(true);
  });

  it("does not match lookalikes", () => {
    expect(isStudioPath("/studios")).toBe(false);
    expect(isStudioPath("/studio-new")).toBe(false);
    expect(isStudioPath("/about/studio")).toBe(false);
    expect(isStudioPath("/")).toBe(false);
  });
});

describe("signInRedirectPath", () => {
  it("keeps the path and query as an encoded callbackUrl", () => {
    expect(signInRedirectPath("/studio/orders", "?tab=paid")).toBe(
      "/sign-in?callbackUrl=%2Fstudio%2Forders%3Ftab%3Dpaid"
    );
  });

  it("works without a query", () => {
    expect(signInRedirectPath("/studio")).toBe("/sign-in?callbackUrl=%2Fstudio");
  });
});

describe("studioReturnPath", () => {
  it("resumes at the studio page the proxy recorded", () => {
    expect(studioReturnPath("/studio/orders")).toBe("/studio/orders");
  });

  it("falls back to the studio home when the header is missing (prefetch)", () => {
    expect(studioReturnPath(null)).toBe("/studio");
  });

  it("never trusts a client-supplied non-studio value", () => {
    expect(studioReturnPath("//evil.example")).toBe("/studio");
    expect(studioReturnPath("/cart")).toBe("/studio");
    expect(studioReturnPath("https://evil.example/studio")).toBe("/studio");
  });
});

describe("safeLocalPath", () => {
  it("keeps a path on this site, query included", () => {
    expect(safeLocalPath("/artwork/a1?tab=coa")).toBe("/artwork/a1?tab=coa");
  });

  it("rejects every shape that resolves to another host", () => {
    const slash = String.fromCharCode(92); // backslash
    const shapes = [
      "//evil.example",
      `/${slash}evil.example`,
      `/${String.fromCharCode(9)}/evil.example`,
      `/${String.fromCharCode(10)}/evil.example`,
      "https://evil.example",
      "evil",
      "",
      null,
      undefined,
    ];
    for (const bad of shapes) {
      expect(safeLocalPath(bad)).toBeUndefined();
    }
  });
});
