/**
 * Cart staleness rules. Pure.
 *
 * A cart can sit for days; the work in it can be sold, reserved by someone
 * mid-checkout, unpublished, repriced to nothing, or the artist's profile
 * hidden. The cart shows these as flagged lines and checkout refuses to
 * proceed until they are removed (`removeUnavailableFromCart`), never
 * silently drops them and never charges for them.
 */

export type CartIssue =
  | "missing"
  | "own_work"
  | "sold"
  | "reserved"
  | "unavailable"
  | "unpublished"
  | "on_exhibition"
  | "seller_unpublished"
  | "unpriced"
  | "blocked";

export interface CartRow {
  artworkId: string;
  /** null when the artwork row no longer exists. */
  artwork: null | {
    sellerId: string;
    /** Legacy artworks.status: available | reserved | sold | ... */
    status: string;
    isPublic: boolean;
    sellerPublished: boolean;
    pricePaise: number | null;
    /** On (or headed to) an exhibition and demand has not unlocked a sale. */
    exhibitionLocked?: boolean;
    /** A live staff block (artwork_blocks, 0092). */
    blocked?: boolean;
  };
}

export const ISSUE_MESSAGES: Record<CartIssue, string> = {
  missing: "This work is no longer on ArtWall.",
  own_work: "You cannot buy your own work.",
  sold: "Sold.",
  reserved: "Another buyer is checking out with this work right now.",
  unavailable: "No longer for sale.",
  unpublished: "No longer listed.",
  on_exhibition: "This work is on exhibition and not for sale.",
  seller_unpublished: "The artist's profile is not public right now.",
  unpriced: "This work has no price.",
  blocked: "This work is not available.",
};

/** SQL form of `exhibitionLocked` (Bible §14/§42) for an artworks row aliased `a`. */
export const EXHIBITION_LOCKED_SQL = `(a.exhibition_status in ('scheduled', 'on_display')
  and not exists (select 1 from demand_aggregates d where d.artwork_id = a.id and d.threshold_crossed_at is not null))`;

/** SQL form of `blocked` for an artworks row aliased `a`. */
export const BLOCKED_SQL = `exists (select 1 from artwork_blocks b where b.artwork_id = a.id and b.lifted_at is null)`;

/** The first reason this line cannot be bought, or null when it can. */
export function classifyCartRow(row: CartRow, buyerId: string): CartIssue | null {
  const a = row.artwork;
  if (!a) return "missing";
  if (a.blocked) return "blocked";
  if (a.sellerId === buyerId) return "own_work";
  if (a.status === "sold") return "sold";
  if (a.status === "reserved") return "reserved";
  if (a.status !== "available") return "unavailable";
  if (!a.isPublic) return "unpublished";
  if (a.exhibitionLocked) return "on_exhibition";
  if (!a.sellerPublished) return "seller_unpublished";
  if (a.pricePaise === null || !Number.isSafeInteger(a.pricePaise) || a.pricePaise <= 0) return "unpriced";
  return null;
}
