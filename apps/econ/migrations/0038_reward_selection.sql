-- Game-reward selections, owned by the `econ` worker: the "pick one of three" boxes a game
-- reward offers (a quest's items, the First Game of the Day box). One row per OPEN selection —
-- written by `POST /api/gamerewards/v1/request`, listed by `GET /api/gamerewards/v1/pending`,
-- and deleted by `POST /api/gamerewards/v1/select` in the same statement that reads it, so a
-- selection can be picked once. `data` is the RewardSelection the client was sent (its type,
-- context, message and gift drops); the row's `id` is its `RewardSelectionId`. Kept in sync
-- with REWARD_SELECTION_SCHEMA_DDL in apps/econ/src/reward-selection-db.ts.

CREATE TABLE IF NOT EXISTS reward_selection (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reward_selection_account ON reward_selection (account_id);
