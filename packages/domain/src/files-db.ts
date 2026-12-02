/**
 * The `file` table on the shared `recflare` D1 database — one row per file someone uploaded
 * that nothing else on the database accounts for.
 *
 * Most uploads are named by the thing they belong to: a room save by its `subroom_save` row,
 * a picture by its `image` row. A file uploaded for its own sake — a developer's video for
 * the remote-video screen is the first — belongs to nothing, so without a row here the only
 * trace of who put it in the bucket is a worker log line, which expires. This table is that
 * trace: who, what, where it landed, and how big it turned out to be — and it is what lets
 * the uploader see their own files again and take one down.
 *
 * A row is written when the upload is AUTHORIZED, which for a presigned upload is before any
 * byte moves: the file goes browser → R2 and no worker sees it arrive. So `size` and
 * `uploaded_at` are null until the uploader reports back and the object is found in the
 * bucket ({@link markFileUploaded}); a row that never gets them is an upload that was started
 * and abandoned, or one whose page closed before it could say so. The bucket is the truth
 * about whether the object exists — the row is the truth about who asked to put it there.
 *
 * Deleting a file removes the OBJECT and keeps the row, stamped `deleted_at`: the file is
 * gone, but "who uploaded that, and when did it go" still has an answer.
 *
 * The `storage` worker owns this schema/migration (`apps/storage/migrations/0001_file.sql`,
 * applied under its own `migrations_table`). {@link FILE_SCHEMA_DDL} mirrors that migration
 * so tests, and any worker that reads the table without migrating it, can build it directly.
 */

/** How much of the uploader's own name for the file a row keeps. */
export const MAX_FILE_NAME_CHARS = 255

/** Schema DDL (mirror of apps/storage/migrations/0001_file.sql). */
export const FILE_SCHEMA_DDL: string[] = [
	// `key` is the R2 object key, and UNIQUE: a row describes exactly one object, and the key
	// is how a file found in the bucket is traced back to an account.
	//
	// `player_id` is the UPLOADER. `kind` says which upload path made the row (`video`), so a
	// second kind of arbitrary upload needs no schema change.
	//
	// `filename` is what the uploader called the file, kept because the key only carries a
	// sanitized, truncated form of it.
	//
	// `created_at`/`uploaded_at` are ISO-8601 UTC strings, fixed-width and so ordered correctly
	// by plain string comparison; reads order by `file_id`, which never ties. `deleted_at` is
	// set when the object is removed from the bucket; the row stays.
	`CREATE TABLE IF NOT EXISTS file (
		file_id INTEGER PRIMARY KEY,
		key TEXT NOT NULL UNIQUE,
		player_id INTEGER NOT NULL,
		kind TEXT NOT NULL,
		filename TEXT NOT NULL,
		content_type TEXT NOT NULL,
		size INTEGER,
		created_at TEXT NOT NULL,
		uploaded_at TEXT,
		deleted_at TEXT
	)`,
	// Everything one account uploaded, newest first.
	`CREATE INDEX IF NOT EXISTS idx_file_player ON file (player_id, file_id DESC)`,
]

/** A `file` row. */
export interface FileRecord {
	file_id: number
	key: string
	player_id: number
	kind: string
	filename: string
	content_type: string
	/** Bytes, as the bucket reports them. Null until the upload is confirmed. */
	size: number | null
	created_at: string
	uploaded_at: string | null
	/** When the object was removed from the bucket. Null while the file is live. */
	deleted_at: string | null
}

/** What a caller records when it authorizes an upload. */
export interface NewFile {
	/** The R2 object key the file will land under. */
	key: string
	/** The account uploading it. */
	playerId: number
	/** Which upload path this is, e.g. `video`. */
	kind: string
	/** The uploader's own name for the file. Trimmed to {@link MAX_FILE_NAME_CHARS}. */
	filename: string
	contentType: string
}

/**
 * Record a file about to be uploaded.
 *
 * Unlike an audit row, this is written BEFORE the thing it records can happen, so a caller
 * should let a failure here fail the request: refusing an upload nobody could be held to is
 * the point of the table.
 */
export async function recordFile(db: D1Database, file: NewFile): Promise<void> {
	await db
		.prepare(
			`INSERT INTO file (key, player_id, kind, filename, content_type, created_at)
			 VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
		)
		.bind(
			file.key,
			file.playerId,
			file.kind,
			file.filename.slice(0, MAX_FILE_NAME_CHARS),
			file.contentType,
			new Date().toISOString()
		)
		.run()
}

/** The live (not deleted) row for `key`, if `playerId` is who uploaded it. */
export async function getFileForPlayer(
	db: D1Database,
	key: string,
	playerId: number
): Promise<FileRecord | null> {
	return db
		.prepare('SELECT * FROM file WHERE key = ?1 AND player_id = ?2 AND deleted_at IS NULL')
		.bind(key, playerId)
		.first<FileRecord>()
}

/** The live (not deleted) row `fileId`, if `playerId` is who uploaded it. */
export async function getFileByIdForPlayer(
	db: D1Database,
	fileId: number,
	playerId: number
): Promise<FileRecord | null> {
	return db
		.prepare('SELECT * FROM file WHERE file_id = ?1 AND player_id = ?2 AND deleted_at IS NULL')
		.bind(fileId, playerId)
		.first<FileRecord>()
}

/** How many of one account's files a listing serves. These are one-off uploads; nobody pages. */
export const MAX_LISTED_FILES = 200

/** One account's live files, newest first — unconfirmed uploads included. */
export async function listFilesForPlayer(db: D1Database, playerId: number): Promise<FileRecord[]> {
	const { results } = await db
		.prepare(
			`SELECT * FROM file WHERE player_id = ?1 AND deleted_at IS NULL
			 ORDER BY file_id DESC LIMIT ?2`
		)
		.bind(playerId, MAX_LISTED_FILES)
		.all<FileRecord>()
	return results
}

/**
 * Mark a file as deleted. Call it AFTER the object is out of the bucket: a row that says
 * deleted while the file is still being served is the worse of the two ways to be wrong, and
 * removing an object twice is harmless, so a retry after a failure here just works.
 */
export async function markFileDeleted(db: D1Database, fileId: number): Promise<void> {
	await db
		.prepare('UPDATE file SET deleted_at = ?2 WHERE file_id = ?1 AND deleted_at IS NULL')
		.bind(fileId, new Date().toISOString())
		.run()
}

/**
 * Mark `key` as having landed, at `size` bytes. Scoped to the uploader, so nobody confirms a
 * file that is not theirs; answers whether a row was theirs to mark. Safe to repeat — a later
 * call restates the size and moves `uploaded_at`.
 */
export async function markFileUploaded(
	db: D1Database,
	key: string,
	playerId: number,
	size: number
): Promise<boolean> {
	const result = await db
		.prepare('UPDATE file SET size = ?3, uploaded_at = ?4 WHERE key = ?1 AND player_id = ?2')
		.bind(key, playerId, size, new Date().toISOString())
		.run()
	return result.meta.changes > 0
}
