-- 0113: provenance gains 'registration_requested' (rule 43: provenance is append-only and
-- says what happened). An artist asking for an on-chain record is a request, not a mint:
-- 'minted' is written only when the registration confirms on chain (outbox-store markConfirmed,
-- or the indexer for a registration confirmed as already applied).

alter table provenance_events drop constraint if exists provenance_events_event_type_check;
alter table provenance_events add constraint provenance_events_event_type_check
  check (event_type in ('created','certified','bound','exhibited','sold','transferred','minted',
                        'registered','metadata_updated','status_changed','settled','royalty_updated',
                        'registration_requested'));
