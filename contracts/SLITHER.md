# Slither triage (all seven contracts)

Run 2026-12-08, Slither (pip `slither-analyzer`) with solc 0.8.24 over `ArtworkRegistry`,
`WallRegistry`, `ExhibitionManager`, `RevenueDistributor`, `MerkleVerifier`, `ArtwallCOA`
(and the shared `ArtwallUpgradeable`), OpenZeppelin and tests filtered out. Raw output:
`slither-report.json`. First pass: 18 results; after fixes below: 13 (0 High).

Reproduce (Docker; Slither shells out to `forge` when it sees `foundry.toml`, so run it
on a copy without that file and pass remappings):

```
slither src/_All.sol --compile-force-framework solc \
  --solc-remaps '@openzeppelin/contracts/=lib/openzeppelin-contracts/contracts/ forge-std/=lib/forge-std/src/' \
  --filter-paths 'lib|test|script|_All' --json slither-report.json
```
where `_All.sol` just imports the six contracts.

## Fixed

| Finding | Fix |
|---|---|
| reentrancy-no-eth / -benign / -events in `RevenueDistributor.recordSettlement` | State and event are written before the single external call (`wallRegistry.recordSale`), and the function is `nonReentrant`. |
| uninitialized-local `paid` in `distribute` | Initialised explicitly (it was already zero; clarity only). |
| unindexed-event-address (2) | `MerkleVerifierUpdated`, `RegistriesUpdated` addresses indexed. |

## Accepted, with reason

| Finding | Why it stays |
|---|---|
| unused-return `ExhibitionManager.scheduleExhibition` ignores `wallRegistry.recordExhibition` | The return is the new counter; scheduling does not need it. The call reverts on failure, so nothing is lost. |
| timestamp (6) | Deadlines, expiry, mint-cap period, upgrade timelock and attestation expiry. Miner drift of seconds is immaterial against windows of hours to days. |
| low-level-calls `RevenueDistributor._send` | Intentional push payment with the failure reverting the whole sale (documented in the contract). |
| missing-inheritance (2), naming-convention (2), cyclomatic-complexity | Informational; `__gap` and `__X_init` follow OpenZeppelin naming. |

## Echidna (property fuzzing)

Harness: `echidna/EchidnaDistributor.sol`, config `echidna/echidna.yaml`. Five properties over
`distribute` and `recordSettlement`: distributor holds no funds, every wei reaches a recipient,
settled total matches, royalty floor never bypassed, wall counter never exceeds settled total.

- Result: all 5 pass on the real contracts (10,020 calls, 14,260 unique instructions).
- Mutation check: with the secondary-sale royalty check disabled, `echidna_royalty_floor_never_bypassed`
  fails. The first version of the harness did NOT (raw uint16 shares almost never summed to 10,000, so
  settlements rarely ran); shares are now bounded so every call reaches the contract.
- Runs: `--test-limit 10000 --workers 1` first (10,020 calls), then the config default of 100,000 with
  `--workers 1` in a Docker container capped at 3 GB: 100,020 calls, 14,268 unique instructions, seed
  357018415028951225, all 5 properties passing. (An earlier 100k attempt died at ~37k calls when the host
  ran out of memory, not on a property; it is not counted.)

Reproduce: `echidna echidna/EchidnaDistributor.sol --contract EchidnaDistributor --config echidna/echidna.yaml`
(needs solc 0.8.24 via solc-select; rename `foundry.toml` so crytic-compile uses the remap in the config).

## Upgrade storage layout (Phase 1 vs `d98faec`)

`forge inspect <C> storage-layout` on the five proxied contracts at the pre-Phase-1 commit and at HEAD,
types compared with AST ids stripped. Result: no existing variable moved or changed type in
ArtworkRegistry, WallRegistry, RevenueDistributor, ExhibitionManager or MerkleVerifier; every new
variable is appended after the old ones. The base contract's two new slots (`dailyWriteCap`,
`writesOnDay`) came out of `__gap` (48 -> 46), so derived state still starts at slot 51.
This is a manual diff, not the OpenZeppelin upgrades plugin; nothing is deployed yet, so it protects
only a future upgrade from this layout.

Since 2026-12-11 the layout is checked on every push: CI runs `script/storage-layout.sh` and diffs
it against `contracts/storage-layout.txt` (AST ids stripped, array lengths kept). After the
NFC rule-15 and allowlist branches, ArtworkRegistry's own state runs slot 51 (`_artworks`) to slot
62 (`_nfcTagHistory`), with `merkleVerifier` (59), `allowedCoa` (60), `retiredNfcTagOf` (61) and
`_nfcTagHistory` (62) appended in that order; the base keeps `__gap` at `uint256[46]` from slot 5.
A change to the snapshot in a PR is the reviewer's cue to confirm nothing above the new lines moved.

## Gas (forge test --gas-report, median)

| Function | Median gas |
|---|---|
| `ArtworkRegistry.registerArtwork` | 214,305 |
| `ArtworkRegistry.registerWithProof` | 24,049 (3 samples, mostly reverts; success path ~230k) |
| `ArtworkRegistry.transferOwnership` | 46,985 |
| `RevenueDistributor.recordSettlement` | 260,559 |
| `RevenueDistributor.distribute` | 359,019 |
| `WallRegistry.recordSale` | 54,651 |
| `WallRegistry.registerSlot` | 101,200 |
| `ExhibitionManager.scheduleExhibition` | 135,271 |

All fit comfortably in a block; on Base a settlement record is cents at typical L2 prices.

## Not covered

Aderyn is not run, and will not be: Cyfrin retired it on 2026-11-17 and archived the repository.
Its README now says there are no supported installation or upgrade paths, and the npm and Homebrew
publishers are withdrawn (checked 2026-12-11 at github.com/Cyfrin/aderyn). Running an unmaintained
binary built from the archived source would add a tool nobody patches, so the Bible's Aderyn item is
closed as "not available" rather than done.

What covers the same ground today: Slither on every push, failing on any High (the CI `slither`
job, triage above); the Echidna runs on the distributor; the Foundry invariants on the registry
and exhibitions; and the upgrade-layout diff. An external audit is still outstanding and is the
one remaining review before mainnet.

## Foundry invariants (registry and exhibitions)

`test/RegistryExhibitionInvariant.t.sol` drives random sequences of register, transfer,
bind, attest, schedule, activate, end, cancel, slot toggles and time jumps, and checks after
every call: a tag hash binds to at most one artwork and that artwork records the same tag;
ownership history never shrinks and ends with the current owner; at most one live
exhibition per slot and per artwork, with the slot and artwork pointers matching the
records; no exhibition ends before it starts. Runs with the repo's `[invariant]` settings
(64 runs x depth 25) in `forge test`, so CI runs it on every push.

