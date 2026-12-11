# Chain testnet deploy (Base Sepolia)

Deploy the six contracts to **Base Sepolia**, wire the web app to them, and prove
one sale reaches the chain through the outbox. Testnet only: no real money, but
follow the key rules anyway, because this is the rehearsal for mainnet.

Chain: Base (Phase 0 D-2; Polygon zkEVM was sunset 2026-07-03). Contracts:
`ArtworkRegistry`, `WallRegistry`, `ExhibitionManager`, `RevenueDistributor`,
`MerkleVerifier` (UUPS proxies) and `ArtwallCOA`.

## 0. Before you start

| Needed | Where it comes from |
|---|---|
| Code merged | `contracts/script/DeployAll.s.sol` (contracts PR) and the outbox + worker (web PR). Deploy from a checkout that has both. |
| Foundry | `forge`/`cast`, or Docker: `docker run --rm -v "<repo>/contracts:/work" -w /work --entrypoint forge ghcr.io/foundry-rs/foundry:latest ...` |
| RPC | `BASE_SEPOLIA_RPC_URL` from a provider account (not the public node). `chain.ts` falls back to a public endpoint, but do not deploy through it. |
| Explorer key | A Basescan/Etherscan API key for `--verify` (not verified here that your key tier covers Base Sepolia). |
| Test ETH | Base Sepolia faucet ETH for the deployer, about 0.05. |
| Staging web env | A Vercel **preview/staging** environment and a **non-production** database. Do not put these variables on production. |

**Database host check.** `apps/web/.env`'s `DATABASE_URL` has pointed at the
wrong Supabase project before (see `CLAUDE.md`). Before step 6, confirm the host
of `DATABASE_URL_UNPOOLED` is the staging project, never print the full string.

## 1. Keys and roles

Create five distinct addresses. Never reuse one across roles, never commit keys.

| Variable | Role | Notes |
|---|---|---|
| `DEPLOYER_PRIVATE_KEY` | Temporary admin that does the wiring | Throwaway; funded with test ETH; discard after step 4. |
| `FINAL_ADMIN_ADDRESS` | `DEFAULT_ADMIN_ROLE` + `PAUSER_ROLE` | A **Safe** on Base Sepolia, 2-of-3. For a quick rehearsal a plain address works, but do the Safe at least once before mainnet. |
| `OPERATOR_ADDRESS` | Application gateway: `OPERATOR_ROLE` (+ attestor) | Its private key becomes `CHAIN_OPERATOR_PRIVATE_KEY` in the web env. |
| `ANCHOR_ADDRESS` | Daily Merkle-root cron | Holds `ANCHOR_ROLE` only. Its key becomes `CHAIN_ANCHOR_KMS_KEY_ID` (preferred, required on mainnet) or `CHAIN_ANCHOR_PRIVATE_KEY` (testnet only) in the web env, so derive the KMS address the same way as the operator's before the deploy. |
| `MINT_SIGNER_ADDRESS` | `ArtwallCOA` voucher signer | Can be the existing signer. |

The operator can be a raw key (testnet only) or an AWS KMS key (required on mainnet;
the worker refuses a raw key on chain 8453). KMS setup, once:

1. Create a KMS key in `ap-south-1`: key spec **ECC_SECG_P256K1**, usage **Sign and verify**.
2. Give the web runtime's IAM role only `kms:Sign` and `kms:GetPublicKey` on that key.
3. Set `CHAIN_OPERATOR_KMS_KEY_ID` (key id or ARN) and `AWS_REGION` in the web env, with the
   usual AWS credentials for that role. When it is set it wins over `CHAIN_OPERATOR_PRIVATE_KEY`.
4. The operator address is derived from the key: `aws kms get-public-key` returns a DER public key;
   take its last 64 bytes (X||Y), keccak256 them, keep the last 20 bytes. The app derives it the
   same way (`addressFromSpki`). Put that address in `OPERATOR_ADDRESS` **before** the deploy so it
   gets the role; the worker fails with a "does not recover" error if the key is the wrong spec.

## 2. Dry run (no broadcast)

```powershell
cd contracts
$env:DEPLOYER_PRIVATE_KEY = "<throwaway key>"
$env:FINAL_ADMIN_ADDRESS  = "<safe>"
$env:OPERATOR_ADDRESS     = "<operator>"
$env:ANCHOR_ADDRESS       = "<anchor>"
$env:MINT_SIGNER_ADDRESS  = "<signer>"
forge script script/DeployAll.s.sol --rpc-url $env:BASE_SEPOLIA_RPC_URL -vvv
```

Expect "Script ran successfully" and the six contract names. The script has a
built-in smoke check (roles, wiring, nothing paused); it reverts if any of it is
wrong, so a dry run that passes is meaningful.

## 3. Deploy

```powershell
forge script script/DeployAll.s.sol --rpc-url $env:BASE_SEPOLIA_RPC_URL --broadcast --verify `
  --etherscan-api-key $env:ETHERSCAN_API_KEY --chain base-sepolia -vvv
```

Output: `contracts/deployments/84532.json` (six addresses) and
`contracts/broadcast/` (gitignored). If `--verify` fails, the contracts are still
deployed: re-run only verification later with `forge verify-contract`. If the
broadcast dies half way, do **not** re-run blindly (it would deploy a second set);
read `broadcast/DeployAll.s.sol/84532/run-latest.json` first.

## 4. Check the deployment independently

The script's smoke already passed. Re-check from outside, with `cast`
(replace the addresses from `84532.json`):

```powershell
cast call <ArtworkRegistry> "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 <FINAL_ADMIN> --rpc-url $env:BASE_SEPOLIA_RPC_URL   # true
cast call <ArtworkRegistry> "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 <DEPLOYER>    --rpc-url $env:BASE_SEPOLIA_RPC_URL   # false
cast call <RevenueDistributor> "artworkRegistry()(address)" --rpc-url $env:BASE_SEPOLIA_RPC_URL   # = ArtworkRegistry
cast call <ArtworkRegistry> "paused()(bool)" --rpc-url $env:BASE_SEPOLIA_RPC_URL                  # false
```

Then discard `DEPLOYER_PRIVATE_KEY`.

## 5. Optional hardening before wiring the app

- `DeployAll` already sets `dailyWriteCap` to 500 on every proxy (`DAILY_WRITE_CAP` to
  change it; 0 is refused), so a leaked operator key can write at most that many records
  a day per contract. The Safe raises it with `setDailyWriteCap(uint256)` if real volume needs more.
- `cast send <RevenueDistributor> "setMaxSaleValue(uint256)" ...` only matters for
  the payable `distribute`, which the app does not use.

## 6. Wire the web app (staging only)

1. Apply the outbox table: `pnpm db:migrate` with the **staging** database
   (migration `0090_chain_outbox.sql`). Verify: `select count(*) from chain_outbox;`.
2. Set on the staging deployment (and apps/api's scheduler already has the
   `chain-outbox` job every 5 minutes):

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_DEFAULT_CHAIN_ID` | `84532` |
| `BASE_SEPOLIA_RPC_URL` | your provider URL |
| `ARTWORK_REGISTRY_ADDRESS` | from `84532.json` |
| `REVENUE_DISTRIBUTOR_ADDRESS` | from `84532.json` |
| `CHAIN_OPERATOR_KMS_KEY_ID` | the KMS key (preferred; see step 1) |
| `CHAIN_OPERATOR_PRIVATE_KEY` | raw operator key, testnet only; ignored when the KMS key id is set |
| `CHAIN_INDEX_START_BLOCK` | block number of the deploy (the indexer starts here; get it from the `DeployAll` receipt) |
| `CHAIN_OUTBOX_ENABLED` | `true` (last, after everything above) |
| `CHAIN_DEFAULT_ROYALTY_BPS` | optional, default `400` |
| `MERKLE_VERIFIER_ADDRESS` | from `84532.json`; switches the daily lazy-mint root from `ArtwallCOA.commitRoot` to `MerkleVerifier.postRoot` |
| `CHAIN_ANCHOR_KMS_KEY_ID` / `CHAIN_ANCHOR_PRIVATE_KEY` | the anchor key (`ANCHOR_ADDRESS`); KMS preferred, raw key refused on chain 8453 |
| `WALL_REGISTRY_ADDRESS` / `EXHIBITION_MANAGER_ADDRESS` | from `84532.json`; wall and exhibition writes stay queued until both are set |
| `CHAIN_ALLOWED_CONTRACTS` | comma list of all five proxy addresses from `84532.json` (optional on testnet; on 8453 the committed `config/deployments/8453.json` is used instead) |

Apply migration `0105_lazy_mint_merkle_verifier.sql` too. With `MERKLE_VERIFIER_ADDRESS`
set, the merkle-root cron batches only new-format (v2) commitments, at most one root per
UTC day, and records that day on the root. Commitments made before 0105 keep their old
leaves: they still verify on `/verify`, but cannot be registered on chain with a proof.

A sale of an artwork with a v2 commitment queues `artwork_register_proof` instead of
`artwork_register` (same key). It shows `pending` with attempts 0 and "waiting for mint
commitment ...'s day root" in `last_error` until that day's root is `confirmed`; then it
registers the artwork with the artist's wallet, the certificate's metadata hash and the mint
royalty. Check with `cast call <ArtworkRegistry> "getArtwork(uint256)" <tokenId>`.

An artwork already sold or NFC-bound before any commitment is registered the plain way, so
asking for a commitment afterwards is refused. If a proof registration still finds its token
taken (a race), the row is marked confirmed and, when the first owner, first metadata hash or
royalty on chain differ from the commitment, the admins get an alert that lists the differences.

When the registration confirms, the commitment is marked `minted` with the transaction hash,
so the artwork counts as on chain for trust and exhibitions (P3).

Apply migration `0106_chain_outbox_depends_on.sql` as well: it lets a queued write wait for
the writes it needs (see "Dependent writes" below).

### Contract allowlist (§118)

Before signing anything, every chain-outbox run checks, and sends nothing if any check fails:

1. Each `*_ADDRESS` variable is a well-formed, nonzero address and no two are the same.
2. On Base mainnet, each one equals the address committed for that same contract in
   `apps/web/src/config/deployments/8453.json` (copy `contracts/deployments/8453.json` there in
   the deploy PR; a test fails while they differ). `CHAIN_ALLOWED_CONTRACTS` is not used there.
   On testnets, each one must be listed in `CHAIN_ALLOWED_CONTRACTS` when that is set.
3. On chain: each address has contract code and grants the operator `OPERATOR_ROLE`
   (and `ATTESTOR_ROLE` on ExhibitionManager), and RevenueDistributor and ExhibitionManager
   point at the configured ArtworkRegistry and WallRegistry.

And at signing time the target of every write must be one of those addresses. A failure
alerts the admins once a day ("Chain writes stopped: ...") and leaves the queue untouched.
Fix the variable (or the role with the Safe) and the next run sends everything queued.
The MerkleVerifier anchor applies checks 1 and 2.

### Physical wall on chain

With both wall addresses set, a work going live on the physical wall (staff verify the
checklist and scan) queues, in the same transaction: `slot_register` (first time on that
slot), `artwork_register` (shared with sales), `exhibition_attest` (§119, valid to the
booking's last day plus 7 days), `exhibition_schedule` and `exhibition_activate`. Moving a
live slot to `ended`, or force-releasing it, queues `exhibition_end` for the booking whose
exhibition is open on chain for that slot.

Go-live first runs the exhibition hard gate (`canExhibit`, rules 17/18/19/41: verified artist,
tag binding at least B2, provenance at least P3, no staff block) for a catalogued artwork, and
refuses with its reasons; a refusal changes nothing and queues nothing. A walk-in piece with no
artwork record still goes live as a plain wall rental, with no chain record (Alok, 2026-12-11).
The end waits only for the schedule, so a dead activation cannot leave an exhibition open on
chain; a late activation after the end counts as done. Taking a registered
slot to maintenance/blocked and back queues `slot_active`. The physical wall belongs to
ArtWall, so its on-chain owner is a pseudonym and its revenue share is 0.

### Royalties (0110)

Apply `0110_artwork_royalty_requests.sql`. On the artwork's edit page an artist changes the rate
(0 to 1000 bps, the contract's cap) and it applies at once (Bible §A2, Alok's decision on
2026-12-11). A change of receiving wallet waits for a Blockchain Admin at Blockchain Admin
console > Royalties, where an admin can also set any artwork's royalty directly. Every change is
audited. The approved value (and receiver) is used when the artwork is next registered on chain,
and by a mint commitment made after it. For an artwork already registered, or lazy-minted with
an earlier royalty, the page shows the Safe's `setRoyalty` call (to and data) to paste into the
Safe Transaction Builder once it is registered. Raising the cap
above 10% is a contract change: see docs/architecture/royalty-cap.md.

### Dependent writes

A row can name the rows it needs (`depends_on`); the worker leaves it pending, without
spending an attempt, until each of those is `confirmed`. A settlement waits for its
artwork's register, a schedule for the attestation and the slot, an activation for its
schedule, an end for its schedule. A row whose prerequisite is `dead` waits forever; the Chain
writes page lists it as "waiting on a dead write". Fix and retry the dead one and the rest follow.

`NEXT_PUBLIC_NFT_CONTRACT_ADDRESS` is the **COA**. `DeployAll` deploys a new COA;
keep the old address in the app unless you mean to switch, because vouchers are
bound to the contract they were signed for.

## 7. Prove one sale reaches the chain

1. On staging, complete a test checkout through delivery and release the escrow
   (admin release, or the buyer confirms receipt).
2. Check the queue on the Chain writes page (Physical Wall admin console > Blockchain Admin > Chain writes; needs the `blockchain_admin` role), or with SQL: `select kind, status, attempts, last_error, tx_hash from chain_outbox order by created_at;`
   - two rows per order item: `artwork_register`, `settlement`, both `pending`.
3. Trigger the worker instead of waiting 5 minutes:
   `curl -H "Authorization: Bearer $CRON_SECRET" https://<staging>/api/cron/chain-outbox`
   - expect `{"submitted": ...}`; `skipped: "chain not configured"` means a variable
     from step 6 is missing.
4. Run it again after a few blocks. Rows go `pending -> submitted -> confirmed`
   (confirmation depth is 3 blocks).
5. Confirm on chain: `cast call <ArtworkRegistry> "exists(uint256)(bool)" <tokenId>`
   (`tokenId` is in the row's payload) and `cast call <RevenueDistributor> "getSettlement(bytes32)" <saleId>`.

A settlement waits (status `pending`, attempts 0) until its `artwork_register` is
confirmed, so it no longer fails with `UnknownArtwork` first. Anything `dead` is a real
problem: read `last_error`.

### Event indexer

`/api/cron/chain-indexer` (every 5 minutes) reads confirmed logs and writes
`provenance_events` rows: from the registry `registered`, `transferred`,
`metadata_updated`, `status_changed`, `royalty_updated` and `bound` (an NFC bind, or a
replacement with its reason); from the
distributor `settled`; from the ExhibitionManager (when `EXHIBITION_MANAGER_ADDRESS` is set)
`exhibited` for scheduled, started, ended and cancelled. It reads only blocks 3 deep, keeps
its place in `chain_index_cursor`, and re-reading a block inserts nothing (unique on
`tx_hash, log_index`). Apply migration `0112_chain_security_events.sql` first.

It also reads the control events of every configured contract (registry, distributor,
wall registry, exhibition manager, merkle verifier and, with
`NEXT_PUBLIC_NFT_CONTRACT_ADDRESS`, the COA): role granted, revoked or re-parented, paused,
unpaused, upgrade scheduled, cancelled or done, daily write cap, contract wiring, max sale
value, COA mint cap, a wall slot's owner or revenue share, and any Merkle root posted on
MerkleVerifier or committed on the COA that the app's own `merkle_roots` does not hold (someone
else has the anchor key). They go to `chain_security_events` and raise one admin alert per run
that lists them. The first run after a deploy alerts about the deploy's own role grants:
check them against step 1 once. After step 4:

1. `curl -H "Authorization: Bearer $CRON_SECRET" https://<staging>/api/cron/chain-indexer`
   - expect `{"inserted": 2, ...}` for one sale; `skipped: "chain not configured"` means
     `CHAIN_INDEX_START_BLOCK` or an address is missing.
2. `select event_type, tx_hash, log_index from provenance_events where log_index is not null;`
3. Only tokens the outbox registered are indexed (it maps the token back to the artwork
   through the outbox row); other tokens are skipped, and `skipped` counts them.

### NFC tags

Set `CHAIN_NFC_HASH_KEY` (32+ random characters, e.g. `openssl rand -hex 32`) wherever
`CHAIN_OUTBOX_ENABLED=true`. Without it (or with fewer than 32 characters) the site still starts,
but chain writes are off: the server logs it and alerts the admins once at startup
("Chain writes are off: settings incomplete"), nothing new is queued, the chain-outbox cron returns
`skipped: "chain writes disabled"`, and binding an NFC tag is refused with a message saying so. Keep it with the other secrets and
do not rotate it: the chain holds HMACs made with it.

Binding an NFC tag in Studio queues the artwork's registration (if not already queued) and an
`nfc_bind` write with an HMAC of the chip UID. QR tags are never sent. **On chain this is permanent:**
the contract accepts one tag per artwork and one artwork per tag, and unbinding in the app changes
nothing there. Binding a *different* tag to an artwork that already has one queues its own write and
alerts the admins ("A second NFC tag was bound..."); the chain rejects it (`TagAlreadySet`), so it
ends up `dead` on the Chain writes page. If the old chip really was damaged, lost or tampered with,
record the swap from the Safe (rule 15):

`ArtworkRegistry.replaceNfcTag(tokenId, newHash, reason)` with `tokenId` and `newHash`
(`nfcTagUidHash`) from the dead `nfc_bind` row's payload, and `reason` 1 damaged, 2 lost,
3 tampered or 4 other. The old chip is then retired on chain for good. Leave the dead row as the
record that the gateway did not do it.

Moving a tag to another artwork also ends `dead` (`TagAlreadyBound`) and now alerts the admins
("An NFC tag was moved to a different artwork"): check for a re-used or swapped label. A chip never
moves on chain; if it really belongs to the second artwork, that artwork needs a new chip. Tags
bound before the outbox was switched on are not back-filled.

### Gallery commission (§A15, migration 0113)

A sale of a consigned work holds the gallery's commission at escrow release. Check it on the
Finance Admin console > **Gallery commissions**. With the buyer's wallet linked, the release
queues `transfer:<order item>`; once that row is `confirmed`, the next daily run of
`/api/cron/refunds` pays the gallery (a `gallery` payout) and the row leaves the list. A buyer with
no wallet, or chain writes switched off, leaves it held: a Finance Admin pays the gallery or
returns it to the artist, with a reason. If a transfer confirms after the gallery's payout for that
order was already paid, the admins get "Gallery commission needs a manual payout".

## 8. Stop / roll back

| Situation | Action |
|---|---|
| Chain writes stopped by the allowlist | Read the alert: fix the named `*_ADDRESS` or `CHAIN_ALLOWED_CONTRACTS`, or grant the missing role from the Safe. Nothing was sent; the queue drains on the next run. |
| Stop the app's chain writes now | Blockchain Admin console > Chain writes > **Pause chain writes** (needs a reason; audited; migration 0111). The outbox worker sends nothing and the merkle-root cron anchors nothing new; writes keep being queued and go out on **Resume**. If the switch cannot be read, the crons treat it as paused. |
| Stop queueing new chain writes | Set `CHAIN_OUTBOX_ENABLED=false` (rows already queued stay; the worker keeps draining them unless paused or you also unset `CHAIN_OPERATOR_KMS_KEY_ID` / `CHAIN_OPERATOR_PRIVATE_KEY`). |
| Stop everything on chain | Pauser (the Safe) calls `pause()` on each proxy. All Phase 1 writes revert while paused. |
| Bad contract logic | Schedule an upgrade (`scheduleUpgrade`), wait the 2-day timelock, `upgradeToAndCall`. On testnet it is usually faster to redeploy and update the addresses. |
| Daily cap used up | The outbox defers capped writes to just after 00:00 UTC without spending an attempt, and alerts the admins once that day. If real volume caused it, the Safe raises it with `setDailyWriteCap`. If not (a leaked operator key may have spent it): the pauser `pause()`s the proxies, the Safe revokes `OPERATOR_ROLE` from the old key and grants a new one, then calls `setDailyWriteCap` (setting it again also covers the case where the leak lowered nothing but you want a fresh value) and `unpause()`s. Writes counted today stay counted until 00:00 UTC. |
| Leaked operator key | Safe revokes `OPERATOR_ROLE` on every proxy and grants it to a new address; rotate `CHAIN_OPERATOR_PRIVATE_KEY`, or for KMS disable the key and create a new one. |

## Reorg

The indexer stores the hash of the last block it read. If the chain later disagrees, it writes
nothing, reports `reorgAt` on every run and alerts the admins. To resume:

1. Confirm on a block explorer that block `reorgAt` really changed (and not that the RPC node is
   serving a fork).
2. Rewind the cursor to well before the fork; events are re-read and already-stored ones are skipped:
   `update chain_index_cursor set last_block = <block before the fork>, last_hash = null where name = 'chain';`
3. `provenance_events` is append-only, so timeline rows from the dropped blocks stay. List them with
   `select id, tx_hash from provenance_events where (metadata->>'blockNumber')::bigint > <block before the fork>;`
   and check each `tx_hash` on the explorer.
4. A write the outbox marked confirmed in a dropped block may not be on chain any more. Check those
   transactions too before assuming a sale is recorded.

## Contract control changed

The indexer alerted that a role, pause, upgrade, cap or wiring changed on a contract.

1. Read the lines in the alert, or
   `select contract, event_name, args, tx_hash, block_number from chain_security_events order by block_number desc limit 50;`
2. Match each one to a Safe transaction the team made (the Safe's history lists them). A
   `RoleGranted` or `UpgradeScheduled` nobody made means a key with admin rights is in the
   wrong hands.
3. If one is not the team's: the pauser `pause()`s every proxy, the Safe revokes the role
   (or `cancelUpgrade`s; the 2-day timelock gives you that window), rotate the key that sent
   it, then `unpause()`.
4. A cancelled upgrade or a change the team did make needs nothing more.

## Known gaps (do not treat as mainnet-ready)

- The KMS signer is unit tested and sends real transactions through a local node with a KMS-shaped signer, but it has not been run against a real AWS KMS key.
- A reorg deeper than the indexer's 3-block depth is detected but not repaired automatically (see Reorg above), and the outbox does not re-check writes it already confirmed.
- The Chain writes page (Blockchain Admin console) shows the queue, the indexer block, wiring and each contract's on-chain `paused()` and daily write cap, can retry a dead write and can pause or resume the app's chain writes. It cannot pause the contracts (the Safe does) and has not been looked at in a browser.
- Settlement is primary-sale only, with `wallOwnerBps` = 0 (decided 2026-12-09: wall owners earn
  the booking fee only at launch; no sales share; resale deferred). Reasons: marketplace orders
  carry no wall attribution (`order_items` has no slot), the venue share rate is still the
  placeholder `cpol_venue_rev_v1` = 2000 bps ("confirm before launch"), a scan cannot attribute a
  buyer (migration 0095 removed visitor data), and the app has no resale listing flow. Before
  enabling a wall share: a fee line in checkout, a venue payout, then `wallOwnerBps` on chain.
  Buyer ownership transfer is wired for buyers with a linked wallet only (`ownership_transfer`
  outbox kind, queued with the sale; key `transfer:<orderItemId>`). A buyer without one leaves the
  artwork with the artist's pseudonym owner. Any signed-in user can link a wallet through the
  wallet-link route (stored in `"user".wallet_address`, migration 0097; an artist's profile keeps its
  copy). There is no buyer-facing screen for it yet, only the API and the artist panel. A transfer has
  no on-chain "already applied" revert, so it relies on the idempotency key alone. Run end to end on a
  local Anvil with the real contracts (register, transfer, settle, then indexed as `transferred`).
- Slither, the Echidna runs (10,000 calls, then the 100,000-call run recorded on 2026-12-09:
  100,020 calls, all 5 properties passing), a manual upgrade-layout diff and a gas table are in
  `contracts/SLITHER.md`. Foundry invariants for the registry and exhibitions are in
  `contracts/test/RegistryExhibitionInvariant.t.sol`. Aderyn was retired by Cyfrin on 2026-11-17
  with no supported install, so it is not run (see `contracts/SLITHER.md`). An external audit is not done.
- This runbook has not been executed against Base Sepolia. The commands match
  what ran on a local Anvil node; the testnet-specific parts (explorer
  verification, Safe, faucet) are untested.
