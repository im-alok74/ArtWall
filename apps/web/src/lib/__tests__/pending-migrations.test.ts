import { describe, expect, it } from "vitest";

import { pendingMigrations } from "@/lib/pending-migrations";

describe("pendingMigrations", () => {
  it("lists every unapplied file, including one older than the newest applied", () => {
    expect(pendingMigrations("0001_a.sql,0002_b.sql,0003_c.sql,0004_d.sql", ["0001_a.sql", "0003_c.sql"])).toEqual(["0002_b.sql", "0004_d.sql"]);
  });
  it("is empty when everything is applied, or when the build carried no list", () => {
    expect(pendingMigrations("0001_a.sql", ["0001_a.sql", "0000_removed.sql"])).toEqual([]);
    expect(pendingMigrations("", [])).toEqual([]);
  });
});
