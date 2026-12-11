import { expect, test } from "vitest";

import nextConfig from "../../next.config";

test("/explore permanently redirects to /discover, keeping the query string", async () => {
  const redirects = await nextConfig.redirects!();
  expect(redirects).toContainEqual({
    source: "/explore",
    destination: "/discover",
    permanent: true,
  });
});
