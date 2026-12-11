# Royalty cap above 10%: options (write-up, not built)

Decided 2026-12-11 (Alok): keep the hard 10% cap on chain for now
(`ArtworkRegistry.MAX_ROYALTY_BPS = 1000`, a `constant`), and change an
artwork's royalty inside it (migration 0101): an artist's rate change within
10% applies at once (Bible §A2, Alok's choice the same day), a new receiving
wallet waits for a Blockchain Admin, and admins can set any royalty at
Blockchain Admin console > Royalties.

If ArtWall later wants royalties above 10% (Bible §A2), these are the options,
best first.

## 1. Safe-gated, timelocked cap setter (recommended)

Replace the constant with a storage value `maxRoyaltyBps`, starting at 1000.

- Only `DEFAULT_ADMIN_ROLE` (the Safe) can change it, and only through
  `scheduleMaxRoyalty(newCap)` then `applyMaxRoyalty()` after the same 2-day
  delay the upgrade timelock uses. A leaked operator key cannot touch it, and
  artists and marketplaces see a raise coming two days ahead.
- A hard ceiling in code (for example 2500 bps, 25%) that no admin can pass, so
  a compromised Safe cannot set a 100% royalty.
- Existing artworks keep their royalty; a raise only allows new values.
- Cost: one upgrade of ArtworkRegistry (append two storage slots), tests, and
  the app reads the cap from chain instead of the constant `MAX_ROYALTY_BPS`.

## 2. Per-artwork override, Safe-approved

Keep the 10% cap for everyone, and let the Safe set a higher royalty on one
named artwork with `setRoyalty` above the cap (up to a code ceiling). Simpler
to reason about than a global cap, but every exception is a Safe transaction,
which suits a handful of special works and not a policy change.

## 3. Upgrade only when needed

Ship a new ArtworkRegistry implementation with a higher constant through the
existing 2-day upgrade timelock. No new code paths, but every change of the
number is a full contract upgrade and audit.

## Off-chain note

ERC-2981 royalties are advisory: marketplaces may ignore them. ArtWall's own
resale flow (not built yet) can enforce any rate it likes off chain; the
on-chain number matters for third-party marketplaces and as the public record.
