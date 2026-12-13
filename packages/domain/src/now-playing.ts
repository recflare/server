/**
 * What a player says they are listening to, for a friend to see on their profile. It lives on
 * the player's presence row, so it travels with presence and is gone when they go offline. It
 * is only live until the song would have ended, so a client that crashes or never clears stops
 * being reported on its own.
 */

/** Seconds past a song's end that it is still reported, to cover the gap between songs. */
export const NOW_PLAYING_GRACE_SECONDS = 15

/** A song in progress, as sent over the wire; all times are whole seconds. */
export interface NowPlaying {
	title: string
	position: number
	duration: number
}

/** The stored form: when the song began rather than how far in it was. */
export interface StoredSong {
	title: string
	startedAt: number
	duration: number
}

const nowSeconds = () => Math.floor(Date.now() / 1000)

/**
 * Put the song on the player's presence row, leaving the rest of it (and its expiry) alone. A
 * player with no presence is offline, so there is nothing to write.
 */
export async function setNowPlaying(
	db: D1Database,
	accountId: number,
	song: NowPlaying,
	now = nowSeconds()
): Promise<void> {
	const stored: StoredSong = {
		title: song.title,
		startedAt: now - song.position,
		duration: song.duration,
	}
	await db
		.prepare(
			`UPDATE presence SET data = json_set(data, '$.nowPlaying', json(?2)) WHERE account_id = ?1`
		)
		.bind(accountId, JSON.stringify(stored))
		.run()
}

export async function clearNowPlaying(db: D1Database, accountId: number): Promise<void> {
	await db
		.prepare(`UPDATE presence SET data = json_remove(data, '$.nowPlaying') WHERE account_id = ?1`)
		.bind(accountId)
		.run()
}

/** The stored song and how far into it the player is, or `null` once it is over. */
export function currentSong(song: StoredSong | undefined, now = nowSeconds()): NowPlaying | null {
	if (!song) return null
	const elapsed = now - song.startedAt
	if (elapsed > song.duration + NOW_PLAYING_GRACE_SECONDS) return null
	return {
		title: song.title,
		position: Math.min(Math.max(elapsed, 0), song.duration),
		duration: song.duration,
	}
}
