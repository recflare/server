-- Groups of a creator's avatar items (recolours, matching pieces), shown on the store's item
-- page as cards. The client only reads a set (`GET /api/customAvatarItems/v1/:id/itemset`);
-- creators build them on the website's My Items page.
-- `item_id` is the primary key because the client asks for THE set holding an item: one item is
-- in at most one set, and adding it to another moves it.
-- Generated from src/custom-avatar-item-sets-db.ts (ITEM_SET_SCHEMA_DDL) — keep in sync.

CREATE TABLE IF NOT EXISTS custom_avatar_item_set (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  creator_account_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  modified_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_avatar_item_set_creator
  ON custom_avatar_item_set (creator_account_id, id);

CREATE TABLE IF NOT EXISTS custom_avatar_item_set_item (
  item_id TEXT PRIMARY KEY,
  set_id INTEGER NOT NULL,
  position INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_custom_avatar_item_set_item_set
  ON custom_avatar_item_set_item (set_id, position);
