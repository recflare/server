-- Two listings that scanned a whole table on every call. Under load they used up D1's
-- per-10-second budget, and EVERY query on the database was refused while it was spent
-- ("D1 DB is overloaded") — matchmakes included.
--
-- 1. A room's inventions (`getInventionsByRoom`, `v1/room?id=…`): ~29 ms, ~3,700 rows read a
--    call. It walked `idx_invention_feed_newest` (every visible invention) and opened each
--    blob to compare `CreationRoomId`. Keyed on that expression it reads only the room's.
--    PARTIAL over exactly `VISIBLE_IN_FEEDS` in src/inventions-db.ts, like 0027: SQLite uses a
--    partial index only when the query's WHERE contains each term as written, so this WHERE
--    must track that list term for term.
--
-- 2. The token store's listings (search, hot, featured — every `TOKEN_PURCHASABLE` query in
--    src/custom-avatar-items-db.ts): ~74 ms, ~9,900 rows read a call. It scanned the table and
--    sorted every sellable item in a temp B-tree to keep one page. Keyed in the order they page
--    (`created_at DESC, custom_avatar_item_id`) the query walks the index and stops after
--    OFFSET + LIMIT; `outfit_type` rides along so the slot filter is answered from the index
--    before a blob is opened. PARTIAL over `accessibility <> 0` and `TOKEN_PURCHASABLE` — both
--    must stay LITERALS in the queries (not binds) or the index silently stops being used.
--
-- Generated from src/inventions-db.ts and src/custom-avatar-items-db.ts (SCHEMA_DDL) — keep in sync.

CREATE INDEX IF NOT EXISTS idx_invention_creation_room
  ON invention (json_extract(data, '$.CreationRoomId'))
  WHERE is_published = 1
    AND hide_from_player = 0
    AND COALESCE(json_extract(data, '$.Accessibility'), 0) <> 2;

CREATE INDEX IF NOT EXISTS idx_custom_avatar_item_token_store
  ON custom_avatar_item (created_at DESC, custom_avatar_item_id, outfit_type)
  WHERE accessibility <> 0 AND json_extract(data, '$.PurchaseCurrencyType') = 2;
