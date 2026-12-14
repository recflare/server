-- A consumable can be ACTIVE (a potion's effect running): `/api/consumables/v1/updateActive`
-- sets `active_until` to when it runs out, and econ's every-minute cron ends it then. The
-- client has no timer of its own: a potion runs until the server removes the instance, so
-- this column is the potion's duration. A row whose last copy was drunk is kept at count 0
-- until its potion ends, because deleting it (and pushing ConsumableMappingRemoved) is what
-- switches the effect off. Kept in sync with CONSUMABLE_SCHEMA_DDL in src/consumables-db.ts.
ALTER TABLE consumable ADD COLUMN active_until TEXT;
ALTER TABLE consumable ADD COLUMN activated_by_roomie INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_consumable_active_until
  ON consumable (active_until) WHERE active_until IS NOT NULL;
