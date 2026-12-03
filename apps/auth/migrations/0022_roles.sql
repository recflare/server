-- Roles move out of the account blob into tables: `role` names every role, `account_role`
-- maps accounts to the roles they hold. Until now a role was a boolean on the blob
-- (`isAdmin`, `isDeveloper`, `isModerator`, `isInfluencer`, `hasStudio`, `hasScreenshare`),
-- so adding one meant a new property, a new code path in `auth` and often a new generated
-- column. Now it is a row. Kept in sync with ROLE_SCHEMA_DDL in @repo/domain's roles-db.ts.
--
-- A role's `name` is the string `auth` stamps into the token's `role` claim — which is why
-- Studio access is `betastudio` (what the editor looks for) and not `studio`. The ids of the
-- built-in rows are fixed, here and in BUILT_IN_ROLES, and their order is the token's.
--
-- `account_role` is WITHOUT ROWID on `(account_id, role_id)`: the hot read is "this account's
-- roles", once per token minted. `idx_account_role_role` is the reverse — "everyone with this
-- role" — for econ's influencer list and the staff rosters. `granted_by` is the staff account
-- that made the grant; NULL for an operator (`runx admin grant-*`) and for the backfill below.
--
-- The staff hierarchy (admin ⊃ developer ⊃ moderator) is NOT stored: only the role actually
-- granted has a row, and the code widens it (`expandRoles`), as it did with the flags.
--
-- NOT moved: `hasPlus` (an entitlement on its own `rn.plus` claim, with its own index),
-- `isSandbox` (which voice pool, not a role) and `isJunior` (part of the account DTO).

CREATE TABLE IF NOT EXISTS role (
  role_id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS account_role (
  account_id INTEGER NOT NULL,
  role_id INTEGER NOT NULL REFERENCES role (role_id),
  granted_at TEXT NOT NULL,
  granted_by INTEGER,
  PRIMARY KEY (account_id, role_id)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_account_role_role ON account_role (role_id, account_id);

INSERT OR IGNORE INTO role (role_id, name, description) VALUES
  (1, 'screenshare', 'May share their screen in rooms they own'),
  (2, 'admin', 'Top of the staff hierarchy; implies developer'),
  (3, 'developer', 'Staff developer; implies moderator'),
  (4, 'moderator', 'Staff moderator'),
  (5, 'betastudio', 'May upload from Rec Room Studio'),
  (6, 'influencer', 'Member of the influencer partner program');

-- Backfill from the flags, one statement per role. Each scans the account table once (only
-- `isInfluencer` has an index); that is a one-off, and the table is tens of thousands of rows.
-- `json_extract(...) = 1` is JSON true only — false and absent both stay out.
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at)
  SELECT account_id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM account
  WHERE json_extract(data, '$.hasScreenshare') = 1;
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at)
  SELECT account_id, 2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM account
  WHERE json_extract(data, '$.isAdmin') = 1;
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at)
  SELECT account_id, 3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM account
  WHERE json_extract(data, '$.isDeveloper') = 1;
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at)
  SELECT account_id, 4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM account
  WHERE json_extract(data, '$.isModerator') = 1;
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at)
  SELECT account_id, 5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM account
  WHERE json_extract(data, '$.hasStudio') = 1;
INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at)
  SELECT account_id, 6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM account
  WHERE is_influencer = 1;

-- The flags are deliberately LEFT on the blob (and the `is_influencer` column with them):
-- the workers still deployed when this runs read them, so stripping them here would take
-- every role away until the deploy lands. Nothing in the new code reads or writes them; a
-- later migration can json_remove them and drop the column once that code is live.
