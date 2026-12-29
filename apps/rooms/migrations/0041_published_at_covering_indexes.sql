-- Cover the "recently updated" row's published-at read (`lastPublishedAtByRoom` in
-- packages/domain/src/rooms-db.ts), which Turso flagged as slow.
--
-- Its join order was already right — listable rooms, their subrooms, each subroom's current
-- save — but both hops opened the TABLE row: `subroom` for `current_save_id` (a column that
-- sits past the blob) and `subroom_save` for one timestamp out of the save's JSON. That is
-- ~4,400 subroom rows and ~4,400 save rows scattered over ~150 MB of tables, to return two
-- integers and a date per row: ~70 ms warm, ~740 ms when the pages are cold.
--
-- With these two indexes neither table is opened. The read stays inside ~9 MB of index.
--
-- `idx_subroom_published` is `idx_subroom_room` plus the save pointer. The old index stays:
-- deployed code names it (`INDEXED BY`), so dropping it here would break the query until the
-- new code is live.
--
-- `idx_subroom_save_created` holds the EXPRESSION's value, like `idx_room_rank` (0039): the
-- query's `json_extract(data, '$.CreatedAt')` MUST be spelled exactly as it is here or SQLite
-- goes back to the blob. No trigger or app-side copy — SQLite maintains it on every write.
-- Generated from packages/domain/src/rooms-db.ts (SUBROOM_SCHEMA_DDL, saveCreatedAt) — keep
-- in sync.

CREATE INDEX IF NOT EXISTS idx_subroom_published
  ON subroom (room_id, current_save_id);

CREATE INDEX IF NOT EXISTS idx_subroom_save_created
  ON subroom_save (sub_room_data_save_id, json_extract(data, '$.CreatedAt'));
