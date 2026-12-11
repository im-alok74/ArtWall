import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { SiteFooter } from "@/components/layout/site-footer";

/**
 * Reported on the deployed site: the footer listed "Team" twice (Explore and
 * More). Each destination should appear once in the footer.
 */
describe("site footer", () => {
  it("lists each destination once", () => {
    const html = renderToStaticMarkup(<SiteFooter />);
    const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    const internal = hrefs.filter((h) => h.startsWith("/"));
    const duplicates = internal.filter((h, i) => internal.indexOf(h) !== i);
    expect(duplicates).toEqual([]);
  });
});
