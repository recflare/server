-- Reporting a ROOM (`POST /api/rooms/v3/report`) reuses the report table, as the event,
-- invention, custom-avatar-item, chat-message and image reports beside it do: same fields,
-- same moderation life. Generated from src/reports-db.ts (SCHEMA_DDL) — keep in sync.
--
-- `reported_room_id` names the reported room (`room.room_id`). NULL on every other kind of
-- report, and mutually exclusive with `event_id`, `invention_id`, `custom_avatar_item_id`,
-- `chat_message_id` and `image_id`.
--
-- NOT the existing `room_id` column: that one is WHERE a report was filed from (the room a
-- reported player was in, an event's room) and is set on player and event reports, so it
-- cannot also say "this report is against the room". A room report leaves `room_id` NULL —
-- the body carries no instance, and the reporter need not be in the room.
--
-- `reported_player_id` is the room's creator, read from the room.
--
-- NOT indexed, like the other kind columns: written on every report of this kind and read by
-- nothing. Add an index with the query that needs it.

ALTER TABLE report ADD COLUMN reported_room_id INTEGER;
