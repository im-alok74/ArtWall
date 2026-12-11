# Gallery commission on certificate transfer (Bible §A15): write-up, not built

Status: waiting for Alok's decision (2026-12-11). Nothing in this file is implemented.

## What the Bible says

- A gallery or curator earns commission **only when the on-chain certificate actually
  transfers** to the buyer **and** the gallery is recorded as the facilitator
  (`order.facilitator_id`). This replaces the old 30-day cookie model.
- A consigned work always has its gallery as facilitator. A buyer who found the work
  directly has `facilitator_id = null`, and nobody earns commission.
- Rates live in versioned `commission_policies`, never in code (§91). The table in
  BIBLE.md §12 sets primary sales at gallery 5% (consignment 15%), secondary at gallery 5%.

## What the app does today

- A work added to the cart from a curator's collection carries `curator_user_id`, and
  checkout gives that curator the `curator_commission` share at once
  (`features/orders/money.ts`, `features/escrow/split.ts`). That is attribution by the
  path the buyer took, close to the cookie model §A15 replaced.
- The share is paid when the seller order is released, whether or not anything happened
  on chain. There is no `facilitator_id`, no consignment record and no gallery role on an
  order.
- On chain, `RevenueDistributor` already has a `curatorBps` slot in every settlement, and
  `ArtworkRegistry.transferOwnership` records the transfer. Nothing links the two to a
  gallery yet.

## Options

1. **Facilitator on the order, paid after the transfer confirms (recommended).**
   Add `orders.facilitator_id` (and `facilitator_kind`: gallery, curator, consignment),
   set at checkout from a consignment record or a gallery's own listing, never from a
   link the buyer clicked. The commission is held in the ledger as payable and released
   only when the outbox confirms the `ownership_transfer` to the buyer's wallet. No
   wallet, so no transfer: the commission is not earned, and the seller keeps it.
   Cost: a migration, a consignment table, a ledger hold, about 3 to 4 days with tests.
2. **Same rule, enforced on chain.** The settlement only pays `curatorBps` when the
   registry shows the buyer as owner. Stronger, but it needs a contract change and an
   upgrade through the 2-day timelock, and buyers without a wallet would never trigger it.
3. **Keep today's model, rename it.** Treat the current curator share as a "curator
   referral fee" outside §A15 and add §A15 later. Fastest, but it does not meet the Bible.

## Questions for Alok

1. Go with option 1?
2. What happens to a sale where the buyer has no wallet (so no on-chain transfer)? The
   Bible implies no commission; the alternative is to count the custodial transfer.
3. Should today's curator-collection share stay as a separate, smaller referral fee, or
   stop once §A15 is live?
4. Who records a consignment: the gallery, the artist accepting it, or an admin?
