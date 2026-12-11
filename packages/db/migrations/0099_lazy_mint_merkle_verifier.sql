-- 0099: lazy mint anchored on MerkleVerifier (Bible §14).
--
-- Commitments now use one leaf format shared with the contract
-- (ArtworkRegistry.lazyMintLeaf): keccak256(bytes.concat(keccak256(abi.encode(
-- tokenId, owner, metadataHash, nfcTagUidHash, royaltyReceiver, royaltyBps)))).
-- Older rows keep their v1 leaves (they still verify off-chain on /verify);
-- only v2 rows can be registered on chain with registerWithProof.
--
-- MerkleVerifier accepts one root per UTC day index, so a root records the day
-- it was batched for and where it was anchored.

alter table mint_commitments add column if not exists leaf_version smallint not null default 1;
alter table mint_commitments add column if not exists metadata_hash text;

alter table mint_commitments drop constraint if exists mint_commitments_leaf_version_check;
alter table mint_commitments add constraint mint_commitments_leaf_version_check
  check (leaf_version in (1, 2));

-- A v2 leaf is rebuilt from these, so they must be present.
alter table mint_commitments drop constraint if exists mint_commitments_v2_inputs_check;
alter table mint_commitments add constraint mint_commitments_v2_inputs_check
  check (leaf_version = 1 or (token_id is not null and metadata_hash is not null and wallet_address is not null));

alter table merkle_roots add column if not exists day_index bigint;
alter table merkle_roots add column if not exists anchor_target text not null default 'coa';

alter table merkle_roots drop constraint if exists merkle_roots_anchor_target_check;
alter table merkle_roots add constraint merkle_roots_anchor_target_check
  check (anchor_target in ('coa', 'verifier'));

alter table merkle_roots drop constraint if exists merkle_roots_verifier_day_check;
alter table merkle_roots add constraint merkle_roots_verifier_day_check
  check (anchor_target = 'coa' or day_index is not null);

-- One live verifier root per day: the contract refuses a second, so the app
-- must never batch one. A failed root does not hold its day.
create unique index if not exists merkle_roots_verifier_day_uidx
  on merkle_roots (day_index) where anchor_target = 'verifier' and status <> 'failed';

-- One v2 commitment per artwork. The registry holds one token per artwork
-- (token id derived from the artwork id), so a second v2 leaf for the same
-- artwork (another edition's certificate) could never be registered on chain.
-- createMintCommitment returns the existing one instead of making a second.
create unique index if not exists mint_commitments_v2_artwork_uidx
  on mint_commitments (artwork_id) where leaf_version = 2;
