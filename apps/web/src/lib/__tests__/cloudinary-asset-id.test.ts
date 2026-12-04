import { describe, expect, it } from "vitest";

import { isUrlOfAsset } from "@/lib/cloudinary";

describe("isUrlOfAsset", () => {
  const url = "https://res.cloudinary.com/demo/image/upload/v1/artwall/wall/abc123.jpg";

  it("accepts the id that the URL delivers", () => {
    expect(isUrlOfAsset(url, "artwall/wall/abc123")).toBe(true);
  });

  it("rejects another asset's id, an empty id and a non-URL", () => {
    expect(isUrlOfAsset(url, "artwall/wall/clean999")).toBe(false);
    expect(isUrlOfAsset(url, "")).toBe(false);
    expect(isUrlOfAsset("nope", "artwall/wall/abc123")).toBe(false);
  });
});
