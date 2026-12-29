-- One `consumable` row per (account, item): a purchase adds to the row the player already
-- holds instead of inserting another. Kept in sync with CONSUMABLE_SCHEMA_DDL in
-- src/consumables-db.ts.
--
-- Fold every player's existing instances of an item into the OLDEST row (its id is the one
-- the client has held longest), then drop the rest, then make the pair unique so
-- `grantConsumable`'s upsert has a conflict target.
UPDATE consumable
SET count = (
  SELECT SUM(c2.count) FROM consumable c2
  WHERE c2.account_id = consumable.account_id
    AND c2.consumable_item_desc = consumable.consumable_item_desc
)
WHERE id IN (
  SELECT MIN(id) FROM consumable GROUP BY account_id, consumable_item_desc HAVING COUNT(*) > 1
);

DELETE FROM consumable
WHERE id NOT IN (SELECT MIN(id) FROM consumable GROUP BY account_id, consumable_item_desc);

CREATE UNIQUE INDEX IF NOT EXISTS idx_consumable_account_item
  ON consumable (account_id, consumable_item_desc);
