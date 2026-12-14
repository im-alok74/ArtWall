import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { COMMITTED_DEPLOYMENTS } from "@/config/chain-deployments";

/** The app's copy of the mainnet addresses must match what DeployAll wrote. */
describe("committed deployments", () => {
  it("match contracts/deployments/8453.json once it exists", () => {
    const file = resolve(__dirname, "../../../../../contracts/deployments/8453.json");
    if (!existsSync(file)) {
      // Not deployed to mainnet yet: the app copy must be empty, so the allowlist refuses every address.
      expect(COMMITTED_DEPLOYMENTS[8453]).toEqual({});
      return;
    }
    const deployed = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    const lower = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v.toLowerCase()]));
    expect(lower(COMMITTED_DEPLOYMENTS[8453] as Record<string, string>)).toEqual(lower(deployed));
  });
});
