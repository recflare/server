/**
 * Open game-reward selections on the shared `recflare` D1 database: the "pick one of three"
 * boxes a game reward offers. `POST /api/gamerewards/v1/request` stores one, the client lists
 * them with `GET /api/gamerewards/v1/pending`, and `POST /api/gamerewards/v1/select` takes one
 * — reading and deleting the row in ONE statement, so a double-click or a replayed pick finds
 * nothing the second time and can't be paid twice.
 *
 * The `econ` worker owns this table and its migration
 * (apps/econ/migrations/0038_reward_selection.sql).
 */

/** Schema DDL (mirror of the migration above) — also builds the table in tests. */
export const REWARD_SELECTION_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS reward_selection (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		account_id INTEGER NOT NULL,
		data TEXT NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_reward_selection_account ON reward_selection (account_id)`,
]

/** A stored selection: its id (the client's `RewardSelectionId`), its data, and when it was made. */
export interface StoredRewardSelection<T> {
	id: number
	data: T
	createdAt: string
}

interface Row {
	id: number
	data: string
	created_at: string
}

const fromRow = <T>(row: Row): StoredRewardSelection<T> => ({
	id: row.id,
	data: JSON.parse(row.data) as T,
	createdAt: row.created_at,
})

/** Store an open selection for `accountId`; returns it with its new id. */
export async function createRewardSelection<T>(
	db: D1Database,
	accountId: number,
	data: T,
	now: Date = new Date()
): Promise<StoredRewardSelection<T>> {
	const createdAt = now.toISOString()
	const row = await db
		.prepare(
			'INSERT INTO reward_selection (account_id, data, created_at) VALUES (?1, ?2, ?3) RETURNING id'
		)
		.bind(accountId, JSON.stringify(data), createdAt)
		.first<{ id: number }>()
	if (!row) throw new Error('reward_selection insert returned no row')
	return { id: row.id, data, createdAt }
}

/** The player's open selections, oldest first. */
export async function listRewardSelections<T>(
	db: D1Database,
	accountId: number
): Promise<Array<StoredRewardSelection<T>>> {
	const { results } = await db
		.prepare('SELECT id, data, created_at FROM reward_selection WHERE account_id = ?1 ORDER BY id')
		.bind(accountId)
		.all<Row>()
	return results.map((row) => fromRow<T>(row))
}

/**
 * Take (delete and return) one of the player's open selections, or null when it isn't theirs
 * or was already taken. The delete IS the claim: two picks landing together can't both get the row.
 */
export async function takeRewardSelection<T>(
	db: D1Database,
	accountId: number,
	selectionId: number
): Promise<StoredRewardSelection<T> | null> {
	const row = await db
		.prepare(
			'DELETE FROM reward_selection WHERE id = ?1 AND account_id = ?2 RETURNING id, data, created_at'
		)
		.bind(selectionId, accountId)
		.first<Row>()
	return row ? fromRow<T>(row) : null
}

/** Put a taken selection back under its old id — when granting the pick failed after the take. */
export async function restoreRewardSelection<T>(
	db: D1Database,
	accountId: number,
	selection: StoredRewardSelection<T>
): Promise<void> {
	await db
		.prepare(
			'INSERT OR IGNORE INTO reward_selection (id, account_id, data, created_at) VALUES (?1, ?2, ?3, ?4)'
		)
		.bind(selection.id, accountId, JSON.stringify(selection.data), selection.createdAt)
		.run()
}
