-- Keep subroom ids inside JavaScript's safe-integer range (2^53 - 1).
--
-- 0007_subrooms kept each room's existing SubRoomId and let AUTOINCREMENT continue after the
-- highest one. A database imported from data that carried a live-service SubRoomId (~2.7e18)
-- jumped the sequence there, so every subroom created afterwards — new dorms, cloned rooms,
-- added subrooms — got an id the workers can't represent: JSON serialization rounds them all
-- to the same number, the client sees one subroom, and every door/matchmake into a room's
-- other subrooms lands in the same place.
--
-- Renumber any such subroom to the next ids above the highest safe one, follow the id into
-- this worker's tables that store it (saves, permissions), and reset the sequence. Room
-- comments and Studio cloud builds also key on the subroom but belong to other workers whose
-- tables may not exist yet when this runs; a comment/build on a renumbered subroom keeps
-- pointing at its old id. A no-op where no id is out of range.
CREATE TABLE IF NOT EXISTS _subroom_id_remap (old_id INTEGER PRIMARY KEY, new_id INTEGER NOT NULL);

INSERT INTO _subroom_id_remap (old_id, new_id)
SELECT sub_room_id,
  (SELECT COALESCE(MAX(sub_room_id), 0) FROM subroom WHERE sub_room_id <= 9007199254740991)
    + ROW_NUMBER() OVER (ORDER BY sub_room_id)
FROM subroom WHERE sub_room_id > 9007199254740991;

UPDATE subroom_save SET sub_room_id = (SELECT new_id FROM _subroom_id_remap WHERE old_id = subroom_save.sub_room_id)
WHERE sub_room_id IN (SELECT old_id FROM _subroom_id_remap);

UPDATE subroom_permission SET sub_room_id = (SELECT new_id FROM _subroom_id_remap WHERE old_id = subroom_permission.sub_room_id)
WHERE sub_room_id IN (SELECT old_id FROM _subroom_id_remap);

UPDATE subroom SET sub_room_id = (SELECT new_id FROM _subroom_id_remap WHERE old_id = subroom.sub_room_id)
WHERE sub_room_id IN (SELECT old_id FROM _subroom_id_remap);

UPDATE sqlite_sequence SET seq = (SELECT MAX(sub_room_id) FROM subroom)
WHERE name = 'subroom' AND seq > 9007199254740991;

DROP TABLE _subroom_id_remap;
