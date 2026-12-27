-- Custom dorm templates. The 20260323 client makes a custom dorm by CLONING one of these,
-- looked up by exact name (`^CustomDormRoomTemplate`, `^CustomDormRoomR2Template`); with
-- neither present it reports "Can't find" and no custom dorm can be made. cloneRoom carries
-- IsDorm and the source subroom's save, so both rooms are dorms that allow cloning, and the
-- R1 template's save is what every new custom dorm starts furnished with.
--
-- Scenes are the client's RoomSceneLocations CUSTOM_DORM_ROOM (ugcdormroom) and
-- CUSTOM_DORM_ROOM_2. The R1 save's blob ships with the cdn worker
-- (static/room-templates/customdormroomtemplate.room), served at
-- /room/templates/customdormroomtemplate.room when R2 has no object of its own there.
-- The R2 template has no save: no stock R2 layout survived, so those dorms start empty.
-- Built from the stock dorm room's settings; allocated after existing rooms, by name.
INSERT INTO room (data)
SELECT json_set(s.data,
  '$.RoomId', (SELECT MAX(room_id) FROM room) + t.ord,
  '$.Name', t.name,
  '$.IsDorm', json('true'),
  '$.CloningAllowed', json('true'),
  '$.Accessibility', 1,
  '$.RankedEntityId', '',
  '$.Roles', json('[{"AccountId":1,"Role":255,"LastChangedByAccountId":null,"InvitedRole":0}]'),
  '$.Stats', json('{"CheerCount":0,"FavoriteCount":0,"VisitorCount":0,"VisitCount":0}'))
FROM room s JOIN (
            SELECT 1 ord, 'CustomDormRoomTemplate' name
  UNION ALL SELECT 2, 'CustomDormRoomR2Template'
) t
WHERE s.room_id = (SELECT MIN(room_id) FROM room WHERE name_lower = 'dormroom' AND creator_account_id = 1)
  AND NOT EXISTS (SELECT 1 FROM room e WHERE e.name_lower = lower(t.name))
ORDER BY t.ord;

INSERT OR IGNORE INTO room_role (account_id, room_id, role, invited_role, last_changed_by_account_id)
SELECT 1, room_id, 255, 0, NULL FROM room
WHERE name_lower IN ('customdormroomtemplate', 'customdormroomr2template') AND creator_account_id = 1;

INSERT INTO subroom (room_id, data)
SELECT r.room_id, json_object(
  'RoomId', r.room_id,
  'CreatorAccountId', 1,
  'UnitySceneId', CASE r.name_lower
    WHEN 'customdormroomtemplate' THEN '1c92f780-baf1-4bd8-aa15-27cca0aa7396'
    ELSE '6653a649-bb18-42dc-9742-c66a9399f1a5' END,
  'Name', 'Home',
  'LastModeratedSaveModerationState', 0,
  'IsSandbox', json('true'),
  'MaxPlayers', 4,
  'Accessibility', 2,
  'ShouldAutoStageSaves', json('true'),
  'PersistenceVersion', CASE r.name_lower WHEN 'customdormroomtemplate' THEN 256 ELSE 0 END)
FROM room r
WHERE r.name_lower IN ('customdormroomtemplate', 'customdormroomr2template') AND r.creator_account_id = 1
  AND NOT EXISTS (SELECT 1 FROM subroom s WHERE s.room_id = r.room_id);

-- The R1 template's starting layout.
INSERT INTO subroom_save (sub_room_id, data)
SELECT s.sub_room_id, json_object(
  'UnitySubAssets', json('[]'), 'ReferencedUnityAssets', json('[]'), 'ReferencedUnityAssetIds', json('[]'),
  'DataBlob', 'templates/customdormroomtemplate.room', 'DataBlobHash', NULL,
  'PersistenceVersion', 256, 'OMVersion', 0, 'UgcSubVersion', 0,
  'SavedByAccountId', 1, 'SavedOnPlatform', 0, 'SavedOnDeviceClass', 0,
  'Description', 'Custom dorm starter layout', 'Tags', json('[]'), 'ModerationState', 0,
  'CreatedAt', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
FROM subroom s JOIN room r ON r.room_id = s.room_id
WHERE r.name_lower = 'customdormroomtemplate' AND r.creator_account_id = 1
  AND s.current_save_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM subroom_save v WHERE v.sub_room_id = s.sub_room_id);

UPDATE subroom SET current_save_id = (
  SELECT MAX(v.sub_room_data_save_id) FROM subroom_save v WHERE v.sub_room_id = subroom.sub_room_id)
WHERE current_save_id IS NULL
  AND room_id IN (SELECT room_id FROM room WHERE name_lower = 'customdormroomtemplate' AND creator_account_id = 1);
