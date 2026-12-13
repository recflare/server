/**
 * What a player says they are listening to, for a friend to see on their profile. One row
 * per account on the shared `recflare` D1 database (owned by the `match` worker, migration
 * 0003), overwritten by each new song. A row is only live until the song would have ended,
 * so a client that crashes or never clears stops being reported on its own.
 */

/** Schema DDL (mirror of apps/match/migrations/0003_now_playing.sql). */
export const NOW_PLAYING_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS now_playing (
		account_id INTEGER PRIMARY KEY,
		title TEXT NOT NULL,
		started_at INTEGER NOT NULL,
		duration INTEGER NOT NULL
	)`,
]

/** Seconds past a song's end that it is still reported, to cover the gap between songs. */
export const NOW_PLAYING_GRACE_SECONDS = 15

/** A song in progress; all times are whole seconds. */
export interface NowPlaying {
	title: string
	position: number
	duration: number
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

export async function setNowPlaying(
	db: D1Database,
	accountId: number,
	song: NowPlaying,
	now = nowSeconds()
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO now_playing (account_id, title, started_at, duration) VALUES (?1, ?2, ?3, ?4)
			 ON CONFLICT (account_id) DO UPDATE SET title = ?2, started_at = ?3, duration = ?4`
		)
		.bind(accountId, song.title, now - song.position, song.duration)
		.run()
}

/** The player's song and how far into it they are, or `null` once it is over. */
export async function getNowPlaying(
	db: D1Database,
	accountId: number,
	now = nowSeconds()
): Promise<NowPlaying | null> {
	const row = await db
		.prepare('SELECT title, started_at, duration FROM now_playing WHERE account_id = ?1')
		.bind(accountId)
		.first<{ title: string; started_at: number; duration: number }>()
	if (!row) return null
	const elapsed = now - row.started_at
	if (elapsed > row.duration + NOW_PLAYING_GRACE_SECONDS) return null
	return {
		title: row.title,
		position: Math.min(Math.max(elapsed, 0), row.duration),
		duration: row.duration,
	}
}

export async function clearNowPlaying(db: D1Database, accountId: number): Promise<void> {
	await db.prepare('DELETE FROM now_playing WHERE account_id = ?1').bind(accountId).run()
}
