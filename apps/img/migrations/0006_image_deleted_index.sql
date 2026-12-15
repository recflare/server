-- A partial index over the images staff have made invisible (`Deleted` in the blob, set by
-- www's "Delete images"). `img` asks it for every image it serves from the bucket;
-- holding only the deleted images, it answers a miss — nearly every request — without
-- reading a row. No column is added: the index is on the JSON expression itself.
-- Generated from src/images-db.ts (SCHEMA_DDL) — keep in sync.

CREATE INDEX IF NOT EXISTS idx_image_deleted ON image (image_name) WHERE json_extract(data, '$.Deleted') = 1;
