-- `file.key` stops being UNIQUE. Generated from packages/domain/src/files-db.ts
-- (FILE_SCHEMA_DDL) — keep in sync.
--
-- The table now records every upload that goes through the `storage` worker, not only the
-- developer videos, and a row is an UPLOAD, not an object. A Studio source file is stored under
-- its content hash (`unityasset/<hash>`), so two accounts uploading the same bytes write the
-- same key — and each of them has to be on record. With the constraint, the second upload had
-- no row at all.
--
-- SQLite cannot drop a column constraint, so the table is rebuilt; `file_id` is carried across
-- so ids already handed to the website stay valid. The key keeps a plain index: it is still how
-- a file found in the bucket is traced back to the account(s) that uploaded it.
CREATE TABLE file_new (
  file_id INTEGER PRIMARY KEY,
  key TEXT NOT NULL,
  player_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER,
  created_at TEXT NOT NULL,
  uploaded_at TEXT,
  deleted_at TEXT
  );

INSERT INTO file_new (file_id, key, player_id, kind, filename, content_type, size, created_at, uploaded_at, deleted_at)
SELECT file_id, key, player_id, kind, filename, content_type, size, created_at, uploaded_at, deleted_at FROM file;

DROP TABLE file;
ALTER TABLE file_new RENAME TO file;

-- Everything one account uploaded, newest first.
CREATE INDEX IF NOT EXISTS idx_file_player ON file (player_id, file_id DESC);
-- Every upload of one key, newest first.
CREATE INDEX IF NOT EXISTS idx_file_key ON file (key, file_id DESC);
