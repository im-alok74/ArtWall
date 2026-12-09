-- 0100: an artwork gets at most one genesis ('created') provenance event.
--
-- 'created' was allowed by 0013 but no writer used it. The first publish of an artwork now
-- writes it; this index makes "only the first publish" hold even for two concurrent publishes.
-- Existing published artworks are not back-filled here.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create unique index if not exists provenance_events_one_genesis
  on provenance_events (artwork_id)
  where event_type = 'created';
