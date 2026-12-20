-- Versions an invention has moved past. `POST /api/inventions/v8/addversion` archives the
-- current version here before making the new one current; the current version stays on
-- the invention record. Each row is an `InventionVersion` as JSON.
-- Generated from src/inventions-db.ts (SCHEMA_DDL) — keep in sync.

CREATE TABLE IF NOT EXISTS invention_version (
  invention_id INTEGER NOT NULL,
  version_number INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (invention_id, version_number)
);
