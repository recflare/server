-- The `file` table — one row per file someone uploaded that nothing else on the database
-- accounts for. Owned by the `storage` worker. Generated from
-- packages/domain/src/files-db.ts (FILE_SCHEMA_DDL) — keep in sync.
--
-- Most uploads are named by the thing they belong to (a room save by its `subroom_save` row,
-- a picture by its `image` row). A file uploaded for its own sake — a developer's video for
-- the remote-video screen is the first — belongs to nothing, so without a row here the only
-- trace of who put it in the bucket is a worker log line, which expires.
--
-- A row is written when the upload is AUTHORIZED. For a presigned upload that is before any
-- byte moves (the file goes browser -> R2 and no worker sees it arrive), so `size` and
-- `uploaded_at` stay null until the uploader reports back and the object is found in the
-- bucket. A row that never gets them is an upload that was started and abandoned.
--
-- `key` is the R2 object key, UNIQUE: it is how a file found in the bucket is traced back to
-- an account. `player_id` is the uploader. `kind` says which upload path made the row
-- (`video`), so another kind of arbitrary upload needs no schema change. `filename` is what
-- the uploader called the file; the key only carries a sanitized, truncated form of it.
--
-- Deleting a file removes the OBJECT and keeps the row, stamped `deleted_at`: the file is
-- gone, but who uploaded it and when it went still has an answer.
CREATE TABLE IF NOT EXISTS file (
  file_id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  player_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER,
  created_at TEXT NOT NULL,
  uploaded_at TEXT,
  deleted_at TEXT
  );

-- Everything one account uploaded, newest first.
CREATE INDEX IF NOT EXISTS idx_file_player ON file (player_id, file_id DESC);
