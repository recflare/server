-- Index the store's Community row (`communityitems`, `randomCustomAvatarItemIds` in
-- apps/lists/src/lists.app.ts): a random draw of the players' studio-built items the store can
-- sell. `idx_custom_avatar_item_store` (0038) is keyed by creator, which "anyone but the Coach"
-- cannot seek.
--
-- PARTIAL over the row's whole filter — not the Coach's (1), published, priced, neither a
-- custom shirt (105) nor a room badge (1000) — so the draw reads this index and no record.
-- SQLite uses it only when the query's WHERE contains these terms as written, so they must
-- stay LITERALS (not binds) there. Keyed like 0038 although the draw seeks nothing: with the id
-- alone as the key the planner prefers 0038's index and walks every first-party item.
-- Generated from src/custom-avatar-items-db.ts (SCHEMA_DDL) — keep in sync.

CREATE INDEX IF NOT EXISTS idx_custom_avatar_item_community
  ON custom_avatar_item (creator_account_id, outfit_type, custom_avatar_item_id)
  WHERE creator_account_id <> 1 AND accessibility <> 0 AND price > 0
    AND outfit_type <> 105 AND outfit_type <> 1000;
