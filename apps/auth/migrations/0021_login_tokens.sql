-- Login tokens (owned by the auth worker): what the client's "Remember password" stores.
-- Minted by POST /account/me/createlogintoken, redeemed by grant_type=login_token. Only a
-- SHA-256 hash of each token is stored. Unlike a refresh token it is NOT single-use: the
-- client keeps one across launches. Kept in sync with LOGIN_TOKEN_SCHEMA_DDL in
-- src/refresh-db.ts.

CREATE TABLE IF NOT EXISTS login_tokens (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
  );
CREATE INDEX IF NOT EXISTS idx_login_tokens_account ON login_tokens (account_id);
