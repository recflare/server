-- SocialOrientation: the multiplayer orientation the 20260323 client runs for a new account.
-- Its orientation config targets the room BY NAME (`^SocialOrientation`, starting in the
-- `LandingZone` subroom); with no such room the lookup answers `{}`, the client falls back
-- to the dorm and the new player never sees orientation. `auth` seeds a new account's
-- presence here (offline instance -3) when the room exists.
--
-- Subroom names are the live orientation config's `orientation_sub_room_names`; scenes are
-- the client's RoomSceneLocations (MULTIPLAYER_ORIENTATION_*). `Home` mirrors LandingZone
-- so a matchmake without a subroom also lands at the start.
-- Built from the Orientation room's settings; allocated after existing rooms, by name.
INSERT INTO room (data)
SELECT json_set(s.data,
  '$.RoomId', (SELECT MAX(room_id) FROM room) + 1,
  '$.Name', 'SocialOrientation',
  '$.Description', 'Meet other new players and learn the basics together.',
  '$.MaxPlayers', 8,
  '$.RankedEntityId', '',
  '$.Roles', json('[{"AccountId":1,"Role":255,"LastChangedByAccountId":null,"InvitedRole":0}]'),
  '$.Stats', json('{"CheerCount":0,"FavoriteCount":0,"VisitorCount":0,"VisitCount":0}'))
FROM room s
WHERE s.name_lower = 'orientation'
  AND NOT EXISTS (SELECT 1 FROM room e WHERE e.name_lower = 'socialorientation')
LIMIT 1;

INSERT OR IGNORE INTO room_tag (room_id, tag, type)
SELECT room_id, 'rro', 2 FROM room WHERE name_lower = 'socialorientation' AND creator_account_id = 1;

INSERT OR IGNORE INTO room_role (account_id, room_id, role, invited_role, last_changed_by_account_id)
SELECT 1, room_id, 255, 0, NULL FROM room WHERE name_lower = 'socialorientation' AND creator_account_id = 1;

INSERT INTO subroom (room_id, data)
SELECT r.room_id, json_object(
  'RoomId', r.room_id,
  'CreatorAccountId', 1,
  'UnitySceneId', t.scene,
  'Name', t.name,
  'LastModeratedSaveModerationState', 0,
  'IsSandbox', json('false'),
  'MaxPlayers', 8,
  'Accessibility', 1,
  'ShouldAutoStageSaves', json('true'))
FROM room r JOIN (
            SELECT 1 ord, 'Home' name, 'e0fc5b83-d9d9-428d-b318-dbbf1b35ca6d' scene -- LANDING_ZONE
  UNION ALL SELECT 2, 'LandingZone', 'e0fc5b83-d9d9-428d-b318-dbbf1b35ca6d'         -- LANDING_ZONE
  UNION ALL SELECT 3, 'WelcomeCenter_2_SC2', '3b15bc43-d57e-484e-b11a-7af3b5ff6a96' -- WELCOME_CENTER
  UNION ALL SELECT 4, 'PracticeGym_2', 'e5fa3caf-1c5a-4cdf-bf1c-6edc71babb1f'       -- PRACTICE_GYM
  UNION ALL SELECT 5, 'RewardsRoom_2_SC2', '8ebb8f5c-6319-4e5c-9f1f-31b1b2ccbf42'   -- REWARDS_ROOM
) t
WHERE r.name_lower = 'socialorientation' AND r.creator_account_id = 1
  AND NOT EXISTS (
    SELECT 1 FROM subroom s WHERE s.room_id = r.room_id AND json_extract(s.data, '$.Name') = t.name
  )
ORDER BY t.ord;
