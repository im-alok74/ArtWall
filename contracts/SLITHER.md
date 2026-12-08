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

## Not covered

Aderyn, Echidna, a formal OpenZeppelin upgrade-layout check, a gas report and an external
audit are still outstanding.
