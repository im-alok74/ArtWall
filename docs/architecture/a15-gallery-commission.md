# Gallery commission on certificate transfer (Bible §A15)

Status: built (migration 0114), on Alok's decision of 2026-12-11 to build the recommended option.

## The rule

A gallery earns commission on a sale only when it is recorded as the facilitator **and** the
certificate actually transfers to the buyer on chain (BIBLE.md §12, §A15). A buyer who found
the work any other way leaves no facilitator, and nobody earns a gallery commission.

## Decisions (stated here so they can be changed on purpose)

1. **Facilitator on the order, paid after the transfer confirms.** Checkout records the gallery
   on the order item (`order_items.facilitator_user_id`, `consignment_id`,
   `facilitator_fee_paise`) from the artwork's active consignment, never from the path the
   buyer took. Escrow release sets the fee aside as a `facilitator_commissions` row, status
   `held`. The daily order sweep pays it (a `gallery` payout) once the `transfer:<order item>`
   chain write is `confirmed`.
2. **No buyer wallet: held, not skipped.** With no wallet there is no transfer, so the
   commission stays held until a transfer happens or a Finance Admin decides, with a reason:
   pay the gallery (for example after a custodial transfer) or return it to the artist
   (`artist_return` payout). It is never paid or dropped silently.
3. **Curator-collection share kept as it is**, for works that are not consigned. On a consigned
   work the gallery replaces it, so the artist never pays two commissions on one sale.
4. **Consignment recorded by the gallery, confirmed by the artist.** A gallery is a user with an
   active `curators` row. It proposes; nothing changes for buyers until the artist accepts.
   Either side (or an Operations or Finance Admin) can end it. Ending is not retroactive:
   orders already placed keep their facilitator.
5. **Rates from policy, never code (§91).** `commission_policies` kinds
   `consignment_commission` (15%) and `gallery_commission` (5%) are the caps. The gallery may
   propose less; the rate is fixed when the artist confirms and a later policy change does not
   re-price it.

## Money

Ledger rows always sum to zero (same convention as `features/orders/escrow.ts`):

| Event | Rows |
|---|---|
| Release | -remaining `escrow_hold`; +platform, +artist, +curator(s), +`facilitator_commission_held` per work |
| Transfer confirmed | -amount `facilitator_commission_held`; +amount `facilitator_commission_paid` (gallery payout) |
| Finance pays | same as transfer, `resolved_via = 'admin'`, note required |
| Finance returns | -amount `facilitator_commission_held`; +amount `escrow_release_artist` (`artist_return` payout) |

A partial refund before release shrinks the gallery's part pro-rata, like the platform and
curator fees (`splitRelease`). On chain (rule 29), a consigned work is registered at release
but its settlement is queued only when the commission is decided: paid, with the gallery's fee
in `curatorBps`; returned, with it in the artist's share. Works with no gallery still settle at
release.

## Where things are

- Pure rules: `features/consignments/consignment.ts`; money: `features/orders/money.ts`.
- Actions: `features/consignments/actions.ts`; settlement: `features/consignments/settle.ts`
  (run by `runOrderSweep`, the daily `/api/cron/refunds` job).
- Pages: `/curator/consignments` (gallery), `/studio/consignments` (artist),
  `/physical-wall/admin/console/finance-admin/gallery-commissions` (Finance Admin).

## Not built

- The secondary-sale gallery share (Bible §12 "Secondary, gallery 5%"): there is no secondary
  market flow in the app yet.
- A gallery representation that is not tied to one artwork (per-artist agreements).
- A way for a buyer who adds a wallet later to receive the certificate and so release the
  commission automatically; until then Finance decides.
