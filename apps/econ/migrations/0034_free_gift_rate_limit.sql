-- One rolling cooldown per sender, shared by all Worker instances.
CREATE TABLE free_gift_rate_limit (
	account_id INTEGER PRIMARY KEY,
	last_sent_at INTEGER NOT NULL,
	request_id TEXT NOT NULL
);
