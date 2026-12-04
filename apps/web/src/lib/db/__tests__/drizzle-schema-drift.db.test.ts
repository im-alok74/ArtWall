import { describe, expect, it } from "vitest";

import { getTableConfig } from "drizzle-orm/pg-core";

import {
  artTags,
  escrowHolds,
  mintCommitments,
  pwLedger,
  pwNotifications,
} from "@artwall/db/schema";

import { q } from "@/test/fixtures";

/**
 * D23: the Drizzle schema and the SQL migrations are two descriptions of one
 * database, and nothing in CI compared them — so they drifted. Six columns
 * were wrong or missing in Drizzle while typecheck, lint and the whole suite
 * stayed green:
 *
 *  - `escrow_holds.booking_id` was `notNull` in Drizzle, nullable since 0067
 *    (a marketplace hold hangs off `seller_order_id` instead), so any Drizzle
 *    read typed it `string` while the database can hand back `null`;
 *  - `escrow_holds.seller_order_id` (0067), `pw_ledger` and
 *    `mint_commitments.commission_policy_version_id` (0044) and
 *    `pw_notifications.schema_version` (0058) existed only in the database,
 *    unreachable through Drizzle;
 *  - `art_tags.binding_level` is GENERATED ALWAYS ... STORED (0052) but was
 *    declared as a plain writable column.
 *
 * `pnpm db:check` compares all 102 tables and now runs in CI, which is the
 * real guard. This test pins the five tables that actually drifted, so the
 * regression shows up in the suite too — and it is not circular: the expected
 * side is read out of `information_schema` on a database built from the
 * migrations, not out of the Drizzle file under test.
 */
const TABLES = [artTags, escrowHolds, mintCommitments, pwLedger, pwNotifications];

describe("Drizzle schema matches the migrated database (D23)", () => {
  it("every column Drizzle declares exists with the same nullability and default-presence", async () => {
    const names = TABLES.map((t) => getTableConfig(t).name);
    const dbCols = await q<{
      table_name: string;
      column_name: string;
      is_nullable: "YES" | "NO";
      column_default: string | null;
      is_identity: "YES" | "NO";
      is_generated: "ALWAYS" | "NEVER";
    }>(
      `select table_name, column_name, is_nullable, column_default, is_identity, is_generated
         from information_schema.columns
        where table_schema = 'public' and table_name = any($1::text[])`,
      [names]
    );

    const mismatches: string[] = [];
    for (const table of TABLES) {
      const cfg = getTableConfig(table);
      const actual = new Map(
        dbCols.filter((c) => c.table_name === cfg.name).map((c) => [c.column_name, c])
      );
      expect(actual.size, `${cfg.name} is missing from the database`).toBeGreaterThan(0);

      for (const col of cfg.columns) {
        const db = actual.get(col.name);
        if (!db) {
          mismatches.push(`${cfg.name}.${col.name}: in Drizzle, missing in DB`);
          continue;
        }
        if (col.notNull !== (db.is_nullable === "NO"))
          mismatches.push(
            `${cfg.name}.${col.name}: Drizzle ${col.notNull ? "not null" : "nullable"}, DB ${db.is_nullable === "NO" ? "not null" : "nullable"}`
          );
        const dbDefault =
          db.column_default !== null || db.is_identity === "YES" || db.is_generated === "ALWAYS";
        const drizzleDefault =
          col.hasDefault || col.generated !== undefined || col.generatedIdentity !== undefined;
        if (drizzleDefault !== dbDefault)
          mismatches.push(
            `${cfg.name}.${col.name}: Drizzle ${drizzleDefault ? "has" : "no"} default, DB ${dbDefault ? "default" : "none"}`
          );
      }

      // The other direction: a column the migrations added and Drizzle never
      // learned about. Generated columns are DB-owned, so omitting one is a
      // deliberate choice rather than drift.
      const declared = new Set(cfg.columns.map((c) => c.name));
      for (const [name, c] of actual)
        if (!declared.has(name) && c.is_generated !== "ALWAYS")
          mismatches.push(`${cfg.name}.${name}: in DB, missing from Drizzle`);
    }

    expect(mismatches).toEqual([]);
  });

  it("a marketplace escrow hold has no booking, which Drizzle now admits", () => {
    const cfg = getTableConfig(escrowHolds);
    const bookingId = cfg.columns.find((c) => c.name === "booking_id");
    const sellerOrderId = cfg.columns.find((c) => c.name === "seller_order_id");
    expect(bookingId?.notNull).toBe(false);
    expect(sellerOrderId).toBeDefined();
  });
});
