-- 0093: the sender's unread flag on an inquiry thread.
--
-- read_at (0069) is the recipient's side only, so an owner's reply had nowhere
-- to record that the sender had not seen it. Existing threads start as read:
-- nothing says otherwise, and lighting up old conversations would be noise.
--
-- No begin/commit: scripts/migrate.mjs runs each file in one transaction.

alter table inquiries add column if not exists sender_unread boolean not null default false;
