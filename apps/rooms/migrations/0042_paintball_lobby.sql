-- The 20260323.14 client includes Lobby as an eight-player Paintball subroom.
-- Use its scene-location GUID, not the separate room-scene replication GUID.
-- Allocate from the shared subroom sequence and guard against duplicate imports.
-- Mirrored in static/ImportRooms.json for seeded databases.
INSERT INTO subroom (room_id, data)
SELECT 10, json_object(
  'RoomId', 10,
  'CreatorAccountId', NULL,
  'UnitySceneId', '41dcd3f4-4435-4eff-8b4d-c7603ef17c59',
  'Name', 'Lobby',
  'LastModeratedSaveModerationState', 0,
  'IsSandbox', json('false'),
  'MaxPlayers', 8,
  'Accessibility', 1,
  'ShouldAutoStageSaves', json('true')
)
WHERE EXISTS (SELECT 1 FROM room WHERE room_id = 10)
  AND NOT EXISTS (
    SELECT 1 FROM subroom
    WHERE room_id = 10
      AND json_extract(data, '$.UnitySceneId') = '41dcd3f4-4435-4eff-8b4d-c7603ef17c59'
  );
