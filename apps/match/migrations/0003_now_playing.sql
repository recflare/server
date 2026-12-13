-- What each player is listening to, shown to their friends. One row per account,
-- overwritten by each new song. Generated from packages/domain/src/now-playing-db.ts
-- (NOW_PLAYING_SCHEMA_DDL) — keep in sync.
CREATE TABLE IF NOT EXISTS now_playing (
  account_id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  duration INTEGER NOT NULL
  );
