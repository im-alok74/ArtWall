# Smart contracts

The Foundry project at `contracts/` holds the Bible's five-contract architecture
(§19 Part 1, §79) plus `ArtwallCOA.sol`, the ERC-721 certificate contract that
predates it.

| Contract | What it holds | Bible ref |
|---|---|---|
| `ArtworkRegistry.sol` | Artwork identity, current owner, append-only ownership history, metadata hash, ERC-2981 royalty config, NFC tag uid **hash** | §79, §80, rule 30 |
| `WallRegistry.sol` | Wall slot identity: slot id, venue id (hash), owner wallet, dimensions in mm, revenue share bps, lifetime exhibition counter | §79 |
| `ExhibitionManager.sol` | Exhibition records: slot, artwork token, window, status | §79, §119 |
| `RevenueDistributor.sol` | Atomic five-way sale split; append-only price history | §79, rule 29 |
| `MerkleVerifier.sol` | Daily Merkle roots for lazy-mint proofs; `postRoot()` / `verifyProof()` | §14, §79 |
| `ArtwallCOA.sol` | ERC-721 + ERC-2981 certificate, EIP-712 voucher mint (pre-existing, not part of the five) | BC-1.02 |
| `ArtwallUpgradeable.sol` | Shared base: UUPS, roles, pause, upgrade timelock | §118 |

## The policy gate is the application, not the chain (§119, rule 41)

This is the single most important design constraint, and it shapes
`ExhibitionManager` specifically.

The Bible requires that an exhibition be rejected unless its artwork is **both
physically bound (NFC) and blockchain-approved**. `ExhibitionManager` enforces
that — `scheduleExhibition` reverts with `ArtworkNotEligible` — but it does not
*compute* it. Eligibility is a single attested bit with an expiry,
`eligibleUntil[tokenId]`, written by an `ATTESTOR_ROLE` holder: the application
gateway, which evaluated the real policy off-chain against the binding record,
the nine-layer anti-fraud stack, KYC and everything else the chain must never
see (§80).

Consequences of that split, all deliberate:

- The attestation **expires**, so a stale approval cannot be reused forever
  after an artwork is unbound or delisted.
- `activate()` re-checks eligibility, so an artwork whose attestation lapsed
  between scheduling and hanging does not go up.
- `revokeEligibility()` lets the gateway withdraw an approval immediately. It
  does not retroactively delete exhibitions; those are closed via `cancel()`,
  which keeps the record (rule 30).
- The contract never reads a KYC flag, a fraud score, or an image hash. It
  cannot, and it must not try.

## What is on-chain and what is not (§80)

On-chain: artwork identity, ownership, provenance commitments, royalty rules,
wall slot identity, exhibition records, revenue distribution.

Never on-chain, and absent from these contracts by construction: KYC, raw
images, visitor data, demand signals, shipping, condition photos, buyer
identity, internal notes, private business data.

Two places where the boundary is easy to get wrong:

- **NFC tags.** `ArtworkRegistry` stores `nfcTagUidHash`, never the uid. The
  uid is a physical authentication secret; publishing it on a public chain
  would let anyone clone a tag's claimed identity. A plain hash is not enough:
  an NTAG424 uid is 7 bytes with a known vendor byte (about 2^48 guesses). The
  app commits `HMAC-SHA256(CHAIN_NFC_HASH_KEY, "artwall:nfc:v2:" + uid)`, with
  the uid as 14 lowercase hex characters. The key stays server-side; losing or
  changing it means existing commitments can no longer be matched to a chip.
  A tag is set once per artwork by the operator (`TagAlreadySet(tokenId, existing)`), and
  `bindNfcTag` counts against the §118 daily write cap like every other operator write.
  Rule 15 ("tag replacement creates a new immutable event"):
  `replaceNfcTag(tokenId, newHash, reason)` is **admin-only** (the Safe), because
  moving an artwork's physical proof to another chip is exactly what a stolen
  operator key would want. It emits `NfcTagReplaced(tokenId, old, new, reason)`
  (reason 1 damaged, 2 lost, 3 tampered, 4 other), retires the old hash for good
  (`retiredNfcTagOf`; it can never be bound or registered again, to any artwork),
  and appends to `nfcTagHistory(tokenId)`, which lists every chip the artwork has
  carried, the current one last.
- **Royalty receiver (open, fix before any NFT trading).** The app registers
  ERC-2981 `royaltyReceiver` as the artist's pseudonym address, derived from
  their user id. Nobody holds its key, so royalties a marketplace sent there
  would be lost. Set a real receiver (`setRoyalty`, admin only) first.
- **Venues.** `WallRegistry.venueId` is a `bytes32` commitment to the off-chain
  venue uuid. The chain needs to tell one venue's slots from another's; it does
  not need the venue's address, licence or contract terms.

## Immutability (rules 29 and 30)

- **Ownership history**: `ArtworkRegistry._ownershipHistory` is a per-token
  append-only array with no delete path. `registerArtwork` reverts on an id
  that already exists, so an entry can never be rewritten.
- **Price history**: every `RevenueDistributor.distribute` appends to
  `_priceHistory[tokenId]` under a single-use `saleId`.
- **Merkle roots**: once posted, permanent. There is no un-post, because a
  commitment that can be withdrawn is not a commitment. One root per day index.
- **Exhibition records**: slot, artwork and start are never rewritten. Only
  `status` and `endAt` advance, and only forward
  (`Scheduled → Active → Ended|Cancelled`).

Royalty *config* is deliberately mutable (a receiver address can be lost or
rotated) and is admin-gated, not operator-gated — changing where money goes is
not a routine gateway write.

## RevenueDistributor atomicity

The Bible requires all parties paid or none. The implementation is
atomic-by-revert: each of the five legs is a push via low-level `call`, and any
failed leg reverts the entire transaction (`PayoutFailed`). There is no partial
path and no "settle the rest later" escrow, so no observer can ever see three
of five parties paid.

Dust from integer division goes to the platform leg, which is computed as
`msg.value - (sum of the other four)` rather than from its bps, so the legs sum
to `msg.value` exactly and no wei is ever stranded in the contract. A fuzz test
asserts this across the whole value range.

**Known trade-off (documented in the contract):** one unpayable recipient — a
contract wallet whose `receive()` reverts — blocks that artwork's sales until
the gateway updates the address. That is the intended failure mode: a refused
sale beats a half-executed one. A pull-escrow fallback would weaken the
all-or-none guarantee and is not worth adding unless the failure is actually
observed.

A party with 0 bps may legitimately have the zero address (a sale with no
curator). A *nonzero* amount to the zero address is a misconfiguration and
reverts.

## Lazy mint (§14)

The free default mint path. A mint commitment's leaf is the same on both sides:

```
leaf = keccak256(bytes.concat(keccak256(abi.encode(
  uint256 tokenId, address owner, bytes32 metadataHash,
  bytes32 nfcTagUidHash, address royaltyReceiver, uint96 royaltyBps))))
```

`ArtworkRegistry.lazyMintLeaf` builds it on chain and `computeLazyMintLeaf`
(apps/web `features/coa/hash.ts`) builds it in the app; a shared test vector in
`contracts/test/LazyMint.t.sol` and `features/coa/__tests__/lazy-mint-leaf.test.ts`
pins the two together. The double hash is the OpenZeppelin StandardMerkleTree form
(a 64-byte inner node can never pass as a leaf), and the royalty receiver and rate
are inside the leaf, so a proof cannot be replayed with different royalty terms.

The merkle-root cron batches commitments into one root per UTC day and posts it
with `MerkleVerifier.postRoot(root, dayIndex, leafCount)` from the anchor key.
Later, `ArtworkRegistry.registerWithProof(..., dayIndex, proof)` registers the
artwork only if its leaf is under that day's root. If the day already holds our
root (an earlier submission landed) it counts as anchored; if it holds a different
root, the commitments are released into the next day's batch and the admins are
alerted, because only the anchor key can post.

Every trigger that registers an artwork (today a sale) first looks for the
artwork's v2 commitment (`features/blockchain/lazy-mint-register.ts`). With
one, the artwork registers with exactly the committed values (the artist's
wallet as owner and royalty receiver, the certificate's metadata hash, the mint
royalty): with MerkleVerifier configured as `artwork_register_proof`
(`registerWithProof` with the commitment's day and proof, read when the write
is sent; until that day's root is confirmed the write waits without spending an
attempt), otherwise as a plain `registerArtwork` with those values. Only an
artwork with no commitment registers with the pseudonym defaults. All use the
same `artwork:<tokenId>` key, so whichever comes first wins and later writes
wait on it.

One v2 commitment per artwork (`mint_commitments_v2_artwork_uidx`): the
registry holds one token per artwork (`tokenIdFor(artworkId)`), so a second
leaf, e.g. for another edition's certificate, could never register. Asking
again returns the existing commitment. Editions as their own tokens would need
an edition-aware token id in every chain path, and are not done.

## Physical wall on chain (§15, §19)

`features/blockchain/wall-chain.ts` maps the physical wall onto `WallRegistry`
and `ExhibitionManager`, queued through the chain outbox in the same
transaction as the slot change:

| App event | Chain writes (each waits for the ones it needs) |
|---|---|
| A work goes live on a slot | `registerSlot` (first time), `registerArtwork` (shared with sales), `attestEligibility` (§119), `scheduleExhibition`, `activate` |
| Live slot moved to `ended`, or force-released | `end` (record stays, rule 30) |
| Registered slot to maintenance/blocked, and back | `setSlotActive(false / true)` |

Ids are hashes of the app ids (`artwall:slot:v1:`, `artwall:exhibition:v1:<booking>:<slot>`),
so a replay is a no-op. The wall is ArtWall's own: its on-chain owner is a
pseudonym and its revenue share 0. The §119 attestation is the app's verdict at
go-live: the app runs `canExhibit` (verified artist, binding >= B2, provenance
>= P3, no block) and refuses go-live otherwise, then attests; the chain records
it and re-checks it at `activate`. `end` waits only for the schedule. The curated `exhibitions` table (shows of
many works, often virtual) has no slot and is not an on-chain exhibition.

## §118 controls

All five contracts inherit `ArtwallUpgradeable`, so the controls exist once:

- **Multisig-ready ownership** — `DEFAULT_ADMIN_ROLE` is set at `initialize()`
  to whatever address is passed (a Safe in production), never implicitly to the
  deployer.
- **Role separation** — `DEFAULT_ADMIN_ROLE` (grants roles, schedules
  upgrades), `PAUSER_ROLE` (incident response only), `OPERATOR_ROLE` (the
  application gateway that writes records). `ExhibitionManager` adds
  `ATTESTOR_ROLE`, `MerkleVerifier` adds `ANCHOR_ROLE`, and `WallRegistry`
  adds `RECORDER_ROLE`, held only by the `ExhibitionManager` and
  `RevenueDistributor` proxies so that the exhibition and sales counters can
  only move as a side effect of scheduling or settling, never by a direct
  gateway write. A compromised operator key cannot pause, upgrade, grant
  roles or inflate a wall's track record; a pauser cannot write records.
- **Pause** — every state-writing entrypoint is `whenNotPaused`. Reads,
  including `MerkleVerifier.verifyProof`, stay available during an incident
  pause.
- **Upgrade timelock** — `scheduleUpgrade(impl)` then a `UPGRADE_DELAY` (2
  days) wait before `_authorizeUpgrade` accepts it. The delay is a `constant`,
  not admin-tunable: an admin able to shorten its own timelock is not a
  timelock. Schedules are single-use, and an address with no code is
  rejected when it is scheduled.
- **Rate / amount caps** — `RevenueDistributor.maxSaleValue` bounds a single
  distribution; `MerkleVerifier` allows one root per day index and no root
  for a day that has not started (so a leaked anchor key cannot squat future
  days); `ExhibitionManager.MAX_ATTESTATION_TTL` (365 days) bounds a single
  eligibility attestation, and `activate()` refuses a window that has already
  closed; `ArtworkRegistry` refuses a nonzero royalty with no receiver;
  `ArtworkRegistry.MAX_ROYALTY_BPS` (10%) and
  `WallRegistry.MAX_REVENUE_SHARE_BPS` (50%) bound misconfiguration. These are
  on-chain *backstops* — the real, tunable business numbers live off-chain in
  `commission_policies`.
- **Event monitoring** — every state change emits.
- **Transaction simulation** — the gateway (`features/blockchain/outbox-chain.ts`
  and `gateway.ts`) simulates every write with `simulateContract` before it
  signs, so a write that would revert is never broadcast, and the contract's own
  custom error decides whether it was already applied.
- **Contract allowlist** — `features/blockchain/contract-allowlist.ts`: the
  configured addresses must be well formed and distinct; on Base mainnet each
  must equal the committed address for that contract
  (`apps/web/src/config/deployments/8453.json`), on testnets be listed in
  `CHAIN_ALLOWED_CONTRACTS`; before each drain the worker checks each one has
  code, grants the operator its roles and is wired to the configured
  registries; and the signer refuses any write whose target is not one of them.
  `ArtworkRegistry.linkCoa` accepts certificates only from the admin-set
  `allowedCoa` (DeployAll sets it to the COA it deploys). Any failure stops
  all writes and alerts the admins.

Not done here, and still required before mainnet per §19: external audit and
bug bounty. **MVP is testnet.**

## Upgradeability notes

UUPS over `ERC1967Proxy`, OZ v5. Each contract's implementation disables
initializers in its constructor and is initialized through the proxy.

`ArtwallUpgradeable` declares storage, so a subclass must never reorder or
remove its variables across upgrades. New base variables go at the end of the
base contract, above its `__gap`.

`RevenueDistributor` uses OZ's non-upgradeable `ReentrancyGuard`, whose
constructor-set `_status` a proxy never sees. The guard still works — it only
compares against `ENTERED` — the first `distribute()` just pays cold-slot gas.
Not worth vendoring an upgradeable copy.

## Tests

`contracts/test/` has one suite per contract plus `ArtwallUpgradeable.t.sol`,
which covers the shared §118 surface once through `ArtworkRegistry`. The
load-bearing tests:

- `RevenueDistributor.t.sol` — `test_atomicity_oneFailingLegPaysNobody` and
  `test_atomicity_failingPlatformLegUnwindsEarlierPayouts` (the platform leg is
  paid last, so its failure must unwind four successful transfers), plus a fuzz
  test that every wei is accounted for.
- `ExhibitionManager.t.sol` — the §119 gate: unattested artwork rejected,
  expired attestation rejected, revoked attestation blocks activation.
- `MerkleVerifier.t.sol` — valid proof, forged leaf, tampered proof, truncated
  proof, unanchored root reverts rather than returning false.
- `ArtworkRegistry.t.sol` / `WallRegistry.t.sol` — append-only history, tag
  cannot be rebound, caps, role gating.

Run with `cd contracts && forge build && forge test`.
