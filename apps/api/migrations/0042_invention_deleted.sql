-- Soft delete for inventions. `POST /api/inventions/v2/delete` used to remove the row, which
-- took the invention away from everyone who bought it and freed its id for the next save.
-- Now the row stays and this says who has lost it:
--   0 live
--   1 deleted by its creator: off their shelf and out of the store, kept by its buyers
--   2 gone for everyone: a staff takedown, or a creator's delete of one nobody else has
-- A real column rather than one generated from `data`: it is not part of the record the
-- client is served, and a rewrite of that record must not be able to undo a delete.
-- Generated from src/inventions-db.ts (SCHEMA_DDL) — keep in sync.

ALTER TABLE invention ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0;
