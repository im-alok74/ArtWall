-- 0094: one live exhibition per wall slot.
--
-- "Live" is the stages where the work is on, or going onto or off, the wall.
-- Earlier stages (scheduled and before) stay free, so the next show for a slot
-- can be queued while the current one is still up.
--
-- Fails if two live exhibitions already share a slot. Find them with:
--   select wall_slot_id, array_agg(id) from exhibitions
--   where status in ('installing','published','paused','ending')
--   group by wall_slot_id having wall_slot_id is not null and count(*) > 1;
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

create unique index if not exists exhibitions_one_live_per_slot
  on exhibitions (wall_slot_id)
  where wall_slot_id is not null and status in ('installing', 'published', 'paused', 'ending');
