-- The volume each player has set for the other's voice, as a percentage (0-200, 100 is
-- normal). Private to its side of the row, like the favorited/ignored/muted flags.
--
-- Generated from packages/domain/src/relationships-db.ts (RELATIONSHIP_SCHEMA_DDL) — keep in sync.

ALTER TABLE relationship ADD COLUMN requester_voice_volume INTEGER NOT NULL DEFAULT 100;
ALTER TABLE relationship ADD COLUMN target_voice_volume INTEGER NOT NULL DEFAULT 100;
