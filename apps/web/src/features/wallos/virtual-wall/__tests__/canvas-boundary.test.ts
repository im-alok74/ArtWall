import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Reported with WebGL unavailable after the probe passed: the Canvas threw and
 * the route error screen ("Something went wrong") replaced the whole page. The
 * viewer must catch that and fall back to the 2D list instead.
 */
describe("virtual wall canvas failure", () => {
  const src = readFileSync(
    resolve(__dirname, "../virtual-wall-viewer.tsx"),
    "utf8"
  );

  it("wraps the Canvas in a boundary", () => {
    const wrapped = src.slice(
      src.indexOf("<CanvasBoundary"),
      src.indexOf("</CanvasBoundary>")
    );
    expect(wrapped).toContain("<Canvas");
  });

  it("switches to the list view when the boundary catches an error", () => {
    expect(src).toMatch(/onFail=\{\(\) => setCanvasFailed\(true\)\}/);
    expect(src).toMatch(/const use3D = webglOk && !canvasFailed;/);
    expect(src).toMatch(/if \(!use3D \|\| mode === "list" \|\| !floor\)/);
  });
});
