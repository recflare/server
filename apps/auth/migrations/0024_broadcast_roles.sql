-- The two event-broadcasting roles. By name, like 0023: operators may have added roles.
-- `multiinstanceevent` is the name the 2026 client reads off its token before it offers an
-- event's multi-instance settings; `guestbroadcaster` is this server's own.
INSERT OR IGNORE INTO role (name, description)
VALUES
	('multiinstanceevent', 'May make multi-instance events and broadcast in them'),
	('guestbroadcaster', 'May broadcast in an event when its creator lets them');
