# Rang: ArtWall's in-app token wallet

Status: built (migration 0115) on Alok's decision of 2026-12-11: earners get their earnings as
Rang and can withdraw them to a bank or spend them on ArtWall. 1 Rang = ₹1.

## Why off-chain

Rang is a balance in ArtWall's own books, not a crypto token. A token on chain that is redeemable
for rupees would most likely be a virtual digital asset in India (30% tax on gains and 1% TDS on
every transfer), and a wallet people could load with money would fall under RBI's prepaid
instrument rules. Rang is only ever earned, never bought, so a withdrawal is ArtWall paying money
it already owes.

## How it works

- **Earning:** when escrow is released (and when a held gallery commission is paid or returned), the
  payout is credited to the payee's wallet at once and marked `paid` with `settled_via = 'rang'`.
  Switch: `marketplace_settings.rang_payouts` (on). Off, payouts wait for Finance to pay by bank as
  before.
- **Withdrawing:** an earner with a verified identity asks to withdraw. The amount leaves the
  balance at once, so it cannot be spent twice. A Finance Admin pays it to the bank and records the
  UTR, or turns it down with a reason (the Rang goes back). One open request at a time.
- **Spending:** at checkout, "Pay with Rang" appears when the balance covers the whole order. The
  order is settled exactly like a captured Razorpay payment, in one transaction with the debit. A
  short wallet is refused before any order is created. Refunds of a Rang-paid order go back to the
  wallet, not to Razorpay. Paying part with Rang and part by card is not built yet.

## Guarantees

- `rang_accounts.balance_paise >= 0` is a database check: a balance can never be overdrawn.
- `rang_entries` is append-only and each movement has a unique `source_ref`, so a retried credit,
  refund or withdrawal is applied once.
- Every movement writes ledger rows that sum to zero: earning (payout_owed to rang_wallet),
  withdrawal paid (rang_wallet to rang_withdrawal_paid), spend (rang_wallet to rang_spent), refund
  (escrow_refund to rang_wallet).

## Where things are

`features/rang/` (rules, store, actions, read models), `/wallet` (the earner's page, also in the
Studio menu), Finance Admin > Rang withdrawals, checkout's Pay with Rang button.
