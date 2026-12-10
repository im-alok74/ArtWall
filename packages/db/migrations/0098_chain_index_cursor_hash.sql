-- 0098: remember the hash of the last block the indexer processed.
--
-- The indexer reads a few blocks behind the head. A reorg deeper than that would
-- leave timeline rows from blocks the chain no longer has, silently. With the hash
-- stored, the next run sees the mismatch, stops, and tells an admin.

alter table chain_index_cursor add column if not exists last_hash text;
