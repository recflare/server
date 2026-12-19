-- The patched client's in-game Browser (packages/domain/src/web-screens-db.ts): the registered
-- screens, the two whitelists developers edit on the website, and refused attempts.
CREATE TABLE IF NOT EXISTS web_screen (
	screen_id TEXT PRIMARY KEY,
	url TEXT NOT NULL,
	account_id INTEGER NOT NULL,
	room_id INTEGER NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_screen_site (
	site TEXT PRIMARY KEY,
	added_by INTEGER NOT NULL,
	added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_screen_account (
	account_id INTEGER PRIMARY KEY,
	added_by INTEGER NOT NULL,
	added_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_screen_flag (
	flag_id INTEGER PRIMARY KEY,
	account_id INTEGER NOT NULL,
	reason TEXT NOT NULL,
	url TEXT NOT NULL,
	date TEXT NOT NULL
);
