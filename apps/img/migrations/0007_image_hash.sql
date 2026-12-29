-- The SHA-256 of an uploaded image's bytes, so `api` can refuse a second upload of the same
-- file (uploadsaved answers 409). A real column, not a key in the blob: the raw `SavedImage`
-- blob is served to clients, and the hash is nobody's business but the upload check's.
-- Unique among the images that have one — nothing is backfilled, so every image uploaded
-- before this stays NULL, is outside the index, and never counts as a duplicate.
-- Generated from src/images-db.ts (SCHEMA_DDL) — keep in sync.

ALTER TABLE image ADD COLUMN hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_image_hash ON image (hash) WHERE hash IS NOT NULL;
