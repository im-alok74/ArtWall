import { sql } from "drizzle-orm";

/**
 * A work with no live staff block (artwork_blocks, 0092). Every public read and
 * every sale path applies this, so a blocked work is neither discovered nor
 * bought. Written against the `"artworks"` table name, as the search condition is.
 */
export const notBlocked = sql`not exists (select 1 from artwork_blocks b where b.artwork_id = "artworks"."id" and b.lifted_at is null)`;
