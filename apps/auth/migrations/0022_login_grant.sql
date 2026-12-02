-- Temporary admin login grants (owned by the auth worker). A grant is a short-lived,
-- single-use credential an operator mints from the CLI (`just admin login-as`) to sign into
-- a player's account for support/debugging, WITHOUT knowing or changing that account's real
-- password. The player's own password still takes precedence at login; a grant is only
-- consulted when the posted password isn't the real one.
--
-- Only a PBKDF2 hash of the temporary password is stored (same `salt:hash` format as
-- `account.passwordHash`), so the row never holds the credential itself. One active grant per
-- target account (the PK): minting again replaces the previous one. Redeeming it deletes the
-- row, and a handful of wrong guesses burns it too. Kept in sync with LOGIN_GRANT_SCHEMA_DDL
-- in src/login-grant.ts.

CREATE TABLE IF NOT EXISTS account_login_grant (
  account_id INTEGER PRIMARY KEY,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_login_grant_expires ON account_login_grant (expires_at);
