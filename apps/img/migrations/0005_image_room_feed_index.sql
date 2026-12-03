-- A generated column + an index for the room photo feed (`api`: /api/images/v4/room/:roomId),
-- which used to read every image blob of the room and filter, sort and page them in the
-- worker. The index holds everything the feed filters and orders by, so the page's ids
-- come from the index alone and only that page's blobs are read.
-- idx_image_room_id is a prefix of the new index, so it goes.
-- Generated from src/images-db.ts (SCHEMA_DDL) — keep in sync.

ALTER TABLE image ADD COLUMN cheer_count INTEGER GENERATED ALWAYS AS (json_extract(data, '$.CheerCount')) VIRTUAL;
CREATE INDEX IF NOT EXISTS idx_image_room_feed ON image (room_id, accessibility, type, cheer_count, created_at, id);
DROP INDEX IF EXISTS idx_image_room_id;
