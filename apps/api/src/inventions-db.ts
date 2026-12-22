/**
 * Saved-invention storage on the shared `recflare` D1 database. Each invention is
 * a single JSON blob in the `data` column; queryable fields (Id, CreatorPlayerId, the
 * visibility flags) are SQLite generated (virtual) columns extracted from that JSON —
 * the same JSON-blob pattern the image/rooms/accounts tables use.
 *
 * The `api` worker owns this schema/migration (migrations/0002_invention.sql,
 * applied under its own `migrations_table`). The invention's data file itself is
 * uploaded separately through the `storage` worker (under the `invention/` prefix)
 * and referenced here by `CurrentVersion.BlobName`; only the metadata lives here.
 *
 * The stored/returned DTO mirrors Rec Room's `RRInvention` (PascalCase), including
 * the nested `CurrentVersion` that carries the blob name and per-version costs —
 * shaped after a real `GET /api/inventions/v1?inventionId=…` response.
 *
 * Who OWNS an invention is a separate table (`inventory_invention`, written by the
 * `econ` worker at purchase time); this module only reads it — to fold bought inventions
 * into the caller's own list, and to rank the "top today" feed by what players actually
 * picked up today. See @repo/domain's inventory-invention-db.ts.
 */
import {
	getAccountByUsername,
	getInventionAcquisitionCounts,
	getOwnedInventionIds,
} from '@repo/domain'

/**
 * Schema DDL (mirror of migrations/0002_invention.sql + 0003_invention_featured.sql +
 * 0008_invention_visibility.sql, sans any seed rows). `is_featured` backs the featured
 * feed's query and `is_published`/`hide_from_player` most of the "is this in the store"
 * filter every feed shares (see `VISIBLE_IN_FEEDS`, which also excludes unlisted ones);
 * json_extract of a JSON `true` is 1, so those columns are 1/0 — and NULL when the key is
 * missing, which fails a `= 1` or `= 0` test either way.
 */
export const SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS invention (
		data TEXT NOT NULL,
		id INTEGER GENERATED ALWAYS AS (json_extract(data, '$.InventionId')) VIRTUAL,
		creator_player_id INTEGER GENERATED ALWAYS AS (json_extract(data, '$.CreatorPlayerId')) VIRTUAL,
		is_featured INTEGER GENERATED ALWAYS AS (json_extract(data, '$.IsFeatured')) VIRTUAL,
		is_published INTEGER GENERATED ALWAYS AS (json_extract(data, '$.IsPublished')) VIRTUAL,
		hide_from_player INTEGER GENERATED ALWAYS AS (json_extract(data, '$.HideFromPlayer')) VIRTUAL,
		deleted INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE UNIQUE INDEX IF NOT EXISTS idx_invention_id ON invention (id)`,
	`CREATE INDEX IF NOT EXISTS idx_invention_creator ON invention (creator_player_id)`,
	`CREATE INDEX IF NOT EXISTS idx_invention_featured ON invention (is_featured)`,
	// Backs `searchInventions`' newest-first paging (migrations/0027). Its WHERE must match
	// `VISIBLE_IN_FEEDS` term for term or SQLite won't use it.
	`CREATE INDEX IF NOT EXISTS idx_invention_feed_newest
		ON invention (json_extract(data, '$.CreatedAt') DESC, id DESC)
		WHERE is_published = 1
		  AND hide_from_player = 0
		  AND COALESCE(json_extract(data, '$.Accessibility'), 0) <> 2`,
	// Backs `getInventionsByRoom` (migrations/0039). Same partial WHERE as above, for the
	// same reason.
	`CREATE INDEX IF NOT EXISTS idx_invention_creation_room
		ON invention (json_extract(data, '$.CreationRoomId'))
		WHERE is_published = 1
		  AND hide_from_player = 0
		  AND COALESCE(json_extract(data, '$.Accessibility'), 0) <> 2`,
	`CREATE TABLE IF NOT EXISTS invention_interaction (
		player_id INTEGER NOT NULL,
		invention_id INTEGER NOT NULL,
		cheered INTEGER NOT NULL DEFAULT 0,
		created_at TEXT,
		PRIMARY KEY (player_id, invention_id)
	)`,
	`CREATE INDEX IF NOT EXISTS idx_invention_interaction_invention
		ON invention_interaction (invention_id)`,
	// Versions an invention has moved past (`v8/addversion`). The current version stays on
	// the invention record; this holds the ones before it, as `InventionVersion` JSON.
	`CREATE TABLE IF NOT EXISTS invention_version (
		invention_id INTEGER NOT NULL,
		version_number INTEGER NOT NULL,
		data TEXT NOT NULL,
		created_at TEXT NOT NULL,
		PRIMARY KEY (invention_id, version_number)
	)`,
]

/** A single saved version of an invention (Rec Room's `RRInventionVersion`). */
export interface InventionVersion {
	InventionId: number
	ReplicationId: string
	VersionNumber: number
	BlobName: string
	BlobHash: string | null
	InstantiationCost: number
	LightsCost: number
	ChipsCost: number
	CloudVariablesCost: number
	AICost: number
	/**
	 * Whether the blob uses content still in beta, sent from `v9/save` on. It sits on the
	 * VERSION, where the client's own `RRInventionVersion` carries it and for the same
	 * reason the costs do: it describes the one revision saved, not the invention across
	 * all of them. `UgcVersion`, which reads like its twin, is an INVENTION field — see
	 * {@link SavedInvention}. Absent on a record saved through `v6/save`, which sends
	 * neither; the client's decoder reads a missing member as its default, so an old
	 * record is not retroactively wrong.
	 */
	HasBetaContent?: boolean
	ReferencedInventions?: number[]
	ReferencedUnityAssetIds?: string[]
	/**
	 * When this version was saved. Set from `v8/addversion` on; absent on a version 1
	 * saved before that, whose time is the invention's `CreatedAt`.
	 */
	CreatedAt?: string
}

/**
 * Where a tag came from. 1 is a third kind the real API emits (the size bucket,
 * e.g. `medium`) that nothing here produces, so it's named but unused.
 */
export const INVENTION_TAG_TYPE = {
	custom: 0, // user submitted
	unknown: 1,
	auto: 2, // derived from the invention itself, e.g. `useonly` / `lowink`
} as const

/**
 * A tag on an invention (Rec Room's `RRInventionTag`). Stored on the record and
 * echoed back through `v1/details`; `v1/settags` answers with the bare tag names.
 */
export interface InventionTag {
	Tag: string
	Type: number
}

/** A stored invention record (Rec Room's `RRInvention`; returned by save / mine). */
export interface SavedInvention {
	InventionId: number
	ReplicationId: string
	CreatorPlayerId: number
	Name: string
	Description: string
	ImageName: string
	CurrentVersionNumber: number
	CurrentVersion: InventionVersion
	Accessibility: number
	IsPublished: boolean
	IsFeatured: boolean
	ModifiedAt: string
	CreatedAt: string
	FirstPublishedAt: string | null
	CreationRoomId: number
	NumPlayersHaveUsedInRoom: number
	NumDownloads: number
	CheerCount: number
	CreatorPermission: number
	GeneralPermission: number
	IsAGInvention: boolean
	IsCertifiedInvention: boolean
	Price: number
	AllowTrial: boolean
	HideFromPlayer: boolean
	ReferencedInventions: number[]
	/**
	 * The rest of what `v9/save` sends, kept beside `ReferencedInventions` — the field
	 * they most resemble, and the one this record has always carried on the invention.
	 * Note the v9 client's own `RRInvention` has no `Referenced*` at all (its VERSION
	 * carries them) and no `LongDescription`/`ConvertedFromInventionId` (it sends both and
	 * never reads them back); they are stored anyway, because what the client sent is
	 * worth keeping, and `toSaveResultV9` puts each where that client expects it.
	 *
	 * `UgcVersion` is the exception that has to be got right rather than tolerated: it is
	 * an invention field there, not a version one, next to `CurrentVersionNumber`.
	 *
	 * `DisplayMetadataJson` is stored as the opaque string the client sent: it is the
	 * client's own display state (`{"0":0,"99":0}`), and re-encoding it would be
	 * inventing a schema for something only the client reads.
	 *
	 * Each is absent on a `v6/save` record, which sends none of them.
	 */
	ReferencedUnityAssetIds?: string[]
	UgcVersion?: number
	LongDescription?: string
	DisplayMetadataJson?: string
	ConvertedFromInventionId?: number
	/**
	 * Tags served by `v1/details` and written by `v1/settags`. Optional: the real
	 * `RRInvention` carries no Tags field, so an untagged invention's DTO stays
	 * identical to the real one. `v6/save` never sets it (that client tags in a second
	 * call); `v9/save` sets it when its `tagsRequest` names at least one tag.
	 */
	Tags?: InventionTag[]
}

interface InventionRow {
	data: string
}

/**
 * What the client expects back from `v6/save`: the invention and its version side
 * by side under a status envelope, rather than the single nested `RRInvention` the
 * read endpoints return. `Status` is 0 on success.
 */
export interface InventionSaveResult {
	Status: number
	Invention: SavedInvention
	InventionVersion: InventionVersion
}

/** Wrap a stored invention in the save envelope, lifting out its current version. */
export function toSaveResult(invention: SavedInvention): InventionSaveResult {
	return { Status: 0, Invention: invention, InventionVersion: invention.CurrentVersion }
}

/**
 * `TagsResponse.Result` on a v9 save — the client's own tag-result enum, whose members
 * run Success 0 … ReservedWordViolation 13. Only Success is named: the members between
 * were not recovered from the client, and it never reads this field anyway, so a refused
 * tag needs only to be something other than Success.
 */
export const INVENTION_TAG_RESULT = {
	success: 0,
	rejected: 1,
} as const

/**
 * The `Invention` inside a v9 save response — the client's 28-key `RRInvention`, which is
 * NOT the record this server stores (that one mirrors the older shape the read endpoints
 * still serve). The differences that matter: no nested `CurrentVersion` (the version rides
 * beside it), no `Referenced*` (they moved onto the version), no `IsPublished` (the client
 * infers it from `FirstPublishedAt`), and `UgcVersion`/`LatestVersionNumber`/
 * `ForceCannotPublish`/`IsRecRoomApproved` that the stored record has no equivalent for.
 *
 * The client reads exactly one of these keys — `InventionId` — and its decoder null-checks
 * every member and drops the ones it doesn't know, so this projection is about being right
 * rather than about being parseable.
 */
export interface InventionV9Dto {
	InventionId: number
	ReplicationId: string
	CreatorPlayerId: number
	Name: string
	Description: string
	ImageName: string
	UgcVersion: number
	CurrentVersionNumber: number
	LatestVersionNumber: number
	Accessibility: number
	ForceCannotPublish: boolean
	ModifiedAt: string
	CreatedAt: string
	FirstPublishedAt: string | null
	CreationRoomId: number | null
	NumPlayersHaveUsedInRoom: number
	NumDownloads: number
	CheerCount: number
	CreatorPermission: number
	GeneralPermission: number
	IsAGInvention: boolean
	IsCertifiedInvention: boolean
	IsRecRoomApproved: boolean
	AllowTrial: boolean
	Price: number | null
	HideFromPlayer: boolean
	DisplayMetadataJson: string | null
}

/**
 * The `InventionVersion` inside a v9 save response — the client's 13-key
 * `RRInventionVersion`. It carries `HasBetaContent`, a `CreatedAt` of its own and a
 * nullable `UgcAccessibility` the stored version has no field for, and notably NO
 * `AICost`, which the request body still sends and this server still stores.
 *
 * Both `Referenced*` lists are emitted here even though the client's DTO has room for one:
 * which of the two it is wasn't recovered, and an unknown member is dropped silently while
 * a missing one would be the list the client asked for going astray.
 */
export interface InventionVersionV9Dto {
	InventionId: number
	ReplicationId: string
	VersionNumber: number
	HasBetaContent: boolean
	InstantiationCost: number
	LightsCost: number
	ChipsCost: number
	CloudVariablesCost: number
	BlobName: string
	BlobHash: string | null
	CreatedAt: string
	UgcAccessibility: number | null
	ReferencedInventions: number[]
	ReferencedUnityAssetIds: string[]
}

/** The tag half of a v9 save — `v1/settags`' answer, folded into the save response. */
export interface InventionTagsV9Dto {
	Result: number
	Tags: string[]
}

/**
 * The four keys inside a v9 save envelope's `Value`. `Status` is 0 on success.
 *
 * `InventionVersion` and `TagsResponse` are nullable because the envelope is not the save
 * route's alone: econ's `POST /api/storefronts/v3/buyInvention` answers in it too, and a
 * BUY mints neither a version nor a tag result — it sends both as null, and the client
 * (which reads only `Success` and `Value.Invention`) never looks. The keys stay present.
 */
export interface InventionSaveV9Value {
	Status: number
	Invention: InventionV9Dto
	InventionVersion: InventionVersionV9Dto | null
	TagsResponse: InventionTagsV9Dto | null
}

/**
 * What `v9/save` answers, and the whole reason it isn't just v6 with a bigger body: the
 * result is ENVELOPED, where v6 serves the bare `{ Status, Invention, InventionVersion }`.
 *
 * The client's contract is two fields deep. It checks `Success`, then reads
 * `Value.Invention.InventionId` and tags the invention with it; `Error` is the only text
 * that ever reaches a human (it is logged as "Invention datablob upload failed"). `Status`
 * is deserialized and never read on this route — the failure channel is the envelope, not
 * the 55-member status enum — and so are `InventionVersion` and `TagsResponse`.
 *
 * The one shape that CRASHES the client is `Success: true` with `Value` null or absent: it
 * dereferences `Value.Invention` unguarded. `Success: false` with a null `Value` is safe —
 * that branch reads only `Error` — which is why every refusal goes through
 * {@link inventionSaveV9Failure} rather than answering a bare `{ error }` like v6 does. A
 * body that doesn't deserialize into this envelope at all is the same crash, so even the
 * 401 answers it.
 */
export interface InventionSaveV9Result {
	Value: InventionSaveV9Value | null
	Success: boolean
	Error: string | null
	error_id: string | null
}

/**
 * Project a stored invention into the client's 28-key `RRInvention`. Shared by the v9 save
 * envelope below and by econ's `v3/buyInvention`, which answers in that same envelope — so
 * the two can never drift into serving one build two different inventions.
 *
 * Fields the stored record has no equivalent for are served as what they are here rather
 * than guessed: nothing forces an invention not to publish, and nothing in this server
 * approves one.
 */
export function toInventionV9(invention: SavedInvention): InventionV9Dto {
	return {
		InventionId: invention.InventionId,
		ReplicationId: invention.ReplicationId,
		CreatorPlayerId: invention.CreatorPlayerId,
		Name: invention.Name,
		Description: invention.Description,
		ImageName: invention.ImageName,
		// A record saved through `v6/save` stores no `UgcVersion`, and the client's byte
		// defaults to 0 — a generation no client writes (every `v9/save` sends 1). The 2025
		// client lists nothing that declares 0: these were on the wire and invisible.
		UgcVersion: invention.UgcVersion ?? 1,
		CurrentVersionNumber: invention.CurrentVersionNumber,
		// The newest version is always the current one (`v8/addversion` makes each new
		// version current), so there is no separate "latest" to track.
		LatestVersionNumber: invention.CurrentVersionNumber,
		// A published invention cannot be private. Everything published through
		// `v3/publish` still stores the 0 a save mints (see INVENTION_ACCESSIBILITY), which
		// this DTO — it has no `IsPublished` — would read as Private; serve it as Public.
		Accessibility:
			invention.IsPublished && invention.Accessibility === INVENTION_ACCESSIBILITY.private
				? INVENTION_ACCESSIBILITY.public
				: invention.Accessibility,
		ForceCannotPublish: false,
		ModifiedAt: invention.ModifiedAt,
		CreatedAt: invention.CreatedAt,
		FirstPublishedAt: invention.FirstPublishedAt,
		CreationRoomId: invention.CreationRoomId,
		NumPlayersHaveUsedInRoom: invention.NumPlayersHaveUsedInRoom,
		NumDownloads: invention.NumDownloads,
		CheerCount: invention.CheerCount,
		CreatorPermission: invention.CreatorPermission,
		GeneralPermission: invention.GeneralPermission,
		IsAGInvention: invention.IsAGInvention,
		IsCertifiedInvention: invention.IsCertifiedInvention,
		IsRecRoomApproved: false,
		AllowTrial: invention.AllowTrial,
		Price: invention.Price,
		HideFromPlayer: invention.HideFromPlayer,
		DisplayMetadataJson: invention.DisplayMetadataJson ?? null,
	}
}

/**
 * Project a stored invention into the v9 save envelope. `tags` are the ones stored with
 * it, answered as the bare names `v1/settags` answers with; `tagResult` says whether they
 * were taken (see {@link INVENTION_TAG_RESULT}) — a tag the rules refuse costs the tags,
 * never the save, because the save is the thing the player would have to redo.
 */
export function toSaveResultV9(
	invention: SavedInvention,
	tags: InventionTag[],
	tagResult: number = INVENTION_TAG_RESULT.success
): InventionSaveV9Result {
	const version = invention.CurrentVersion
	return {
		Value: {
			Status: 0,
			Invention: toInventionV9(invention),
			InventionVersion: {
				InventionId: version.InventionId,
				ReplicationId: version.ReplicationId,
				VersionNumber: version.VersionNumber,
				HasBetaContent: version.HasBetaContent ?? false,
				InstantiationCost: version.InstantiationCost,
				LightsCost: version.LightsCost,
				ChipsCost: version.ChipsCost,
				CloudVariablesCost: version.CloudVariablesCost,
				BlobName: version.BlobName,
				BlobHash: version.BlobHash,
				// Version 1 is minted with the invention, so they share a timestamp; later
				// versions carry their own.
				CreatedAt: version.CreatedAt ?? invention.CreatedAt,
				UgcAccessibility: null,
				ReferencedInventions: invention.ReferencedInventions,
				ReferencedUnityAssetIds: invention.ReferencedUnityAssetIds ?? [],
			},
			TagsResponse: { Result: tagResult, Tags: tags.map((t) => t.Tag) },
		},
		Success: true,
		Error: null,
		error_id: null,
	}
}

/**
 * A refused v9 save. `Value` is null, which is safe precisely because `Success` is false:
 * the client reads `Error` on that branch and nothing else. See
 * {@link InventionSaveV9Result} for why the alternative — a bare `{ error }` body — would
 * take the client down instead.
 */
export function inventionSaveV9Failure(message: string): InventionSaveV9Result {
	return { Value: null, Success: false, Error: message, error_id: null }
}

/**
 * Invention data blobs are named `<name>.inv`, and the client expects the extension
 * on the `BlobName` it reads back. Uploads through the `storage` worker already land
 * under an `.inv` key, so this is a no-op for them; it's here so a `BlobName` we hand
 * the client can never be missing the extension.
 */
function inventionBlobName(filename: string): string {
	return filename.toLowerCase().endsWith('.inv') ? filename : `${filename}.inv`
}

/** Base64 — the encoding the real API's hash fields (`BlobHash`) come back in. */
function toBase64(bytes: ArrayBuffer): string {
	return btoa(String.fromCharCode(...new Uint8Array(bytes)))
}

/**
 * The hash of an invention's data blob: its SHA-256, base64-encoded, matching the
 * real API's `BlobHash`. Read from the checksum the `storage` worker records at
 * upload time, so this is normally a HEAD with no body transfer; a blob stored
 * before that (or by anything else) is downloaded and digested instead.
 *
 * Null when the blob isn't in the bucket — a metadata-only save names a file that
 * was never uploaded, and a hash of nothing would be worse than the absent hash the
 * field already allows for.
 */
export async function inventionBlobHash(
	bucket: R2Bucket,
	blobName: string
): Promise<string | null> {
	const key = `invention/${inventionBlobName(blobName)}`
	const head = await bucket.head(key)
	if (head === null) return null
	const recorded = head.checksums.sha256
	if (recorded !== undefined) return toBase64(recorded)

	const object = await bucket.get(key)
	return object === null
		? null
		: toBase64(await crypto.subtle.digest('SHA-256', await object.arrayBuffer()))
}

/**
 * Fields the client supplies on save (camelCase); everything else is defaulted here.
 * `inventionDataFilename` is the one the caller must supply — an invention with no
 * data blob is unusable. An empty `name`/`description` is defaulted, not rejected.
 */
export interface NewInvention {
	creatorPlayerId: number
	inventionDataFilename: string
	name?: string | null
	description?: string | null
	imageName?: string | null
	instantiationCost?: number
	lightsCost?: number
	chipsCost?: number
	cloudVariablesCost?: number
	aiCost?: number
	creationRoomId?: number | null
	referencedInventions?: number[]
	/**
	 * The rest of what `v9/save` sends. Every one is optional and is written onto the
	 * record only when the caller actually supplied it, so a `v6/save` — which sends
	 * none of them — stores and answers exactly the record it always did.
	 */
	ugcVersion?: number
	hasBetaContent?: boolean
	referencedUnityAssetIds?: string[]
	longDescription?: string | null
	displayMetadataJson?: string | null
	convertedFromInventionId?: number | null
	/** Tags to store with the record, already normalized by {@link normalizeInventionTags}. */
	tags?: InventionTag[]
}

/**
 * Insert a new invention record, returning the stored row. A freshly saved
 * invention is private/unpublished — it shows up only in the creator's own list
 * until they publish it, so Accessibility/IsPublished/FirstPublishedAt reflect that.
 *
 * The creator gets Unlimited over their own invention; everyone else starts at UseOnly
 * (`GeneralPermission` 20), which `v3/publish` and `v2/update` can then change. Trials
 * are allowed.
 * The client's `creatorAccountRole` is ignored: it's the player's role in the room
 * they built it in, not a permission over the invention.
 *
 * The fields `v9/save` added over `v6/save` are written only when the caller supplies
 * them, so the record a v6 client stores is byte-for-byte the one it always stored —
 * the new keys appear on new records rather than being back-filled with defaults onto
 * every old one.
 */
export async function createInvention(
	db: D1Database,
	bucket: R2Bucket,
	input: NewInvention
): Promise<SavedInvention> {
	// Sequential id: one past the current max (the table starts empty). Deletes keep their
	// row, but ones from before migrations/0042 didn't, and left their buyers' ownership rows
	// behind — so an id somebody owns is taken too, or they would own this new invention.
	const row = await db
		.prepare(
			`SELECT MAX(
				COALESCE((SELECT MAX(id) FROM invention), 0),
				COALESCE((SELECT MAX(invention_id) FROM inventory_invention), 0)
			) + 1 AS next`
		)
		.first<{ next: number }>()
	const inventionId = row?.next ?? 1
	const now = new Date().toISOString()
	const blobName = inventionBlobName(input.inventionDataFilename)
	const invention: SavedInvention = {
		InventionId: inventionId,
		ReplicationId: crypto.randomUUID(),
		CreatorPlayerId: input.creatorPlayerId,
		Name: input.name?.trim() || 'Untitled',
		Description: input.description?.trim() || 'No description yet',
		ImageName: input.imageName ?? '',
		CurrentVersionNumber: 1,
		CurrentVersion: {
			InventionId: inventionId,
			ReplicationId: crypto.randomUUID(),
			VersionNumber: 1,
			BlobName: blobName,
			BlobHash: await inventionBlobHash(bucket, blobName),
			InstantiationCost: input.instantiationCost ?? 0,
			LightsCost: input.lightsCost ?? 0,
			ChipsCost: input.chipsCost ?? 0,
			CloudVariablesCost: input.cloudVariablesCost ?? 0,
			AICost: input.aiCost ?? 0,
			...(input.hasBetaContent === undefined ? {} : { HasBetaContent: input.hasBetaContent }),
		},
		Accessibility: 0,
		IsPublished: false,
		IsFeatured: false,
		ModifiedAt: now,
		CreatedAt: now,
		FirstPublishedAt: null,
		CreationRoomId: input.creationRoomId ?? 0,
		NumPlayersHaveUsedInRoom: 0,
		NumDownloads: 0,
		CheerCount: 0,
		CreatorPermission: INVENTION_PERMISSION.unlimited,
		GeneralPermission: INVENTION_PERMISSION.useonly,
		IsAGInvention: false,
		IsCertifiedInvention: false,
		Price: 0,
		AllowTrial: true,
		HideFromPlayer: false,
		ReferencedInventions: input.referencedInventions ?? [],
		...(input.referencedUnityAssetIds === undefined
			? {}
			: { ReferencedUnityAssetIds: input.referencedUnityAssetIds }),
		...(input.ugcVersion === undefined ? {} : { UgcVersion: input.ugcVersion }),
		...(input.longDescription ? { LongDescription: input.longDescription } : {}),
		...(input.displayMetadataJson ? { DisplayMetadataJson: input.displayMetadataJson } : {}),
		...(typeof input.convertedFromInventionId === 'number'
			? { ConvertedFromInventionId: input.convertedFromInventionId }
			: {}),
		...(input.tags?.length ? { Tags: input.tags } : {}),
	}
	await db.prepare('INSERT INTO invention (data) VALUES (?1)').bind(JSON.stringify(invention)).run()
	return invention
}

/**
 * The inventions a player has created — their "my inventions" list, newest first.
 * Uses the creator_player_id index; the per-player set is small, so ordering is
 * done in memory. Returns a bare array of SavedInvention.
 */
export async function getInventionsByCreator(
	db: D1Database,
	creatorPlayerId: number
): Promise<SavedInvention[]> {
	const { results } = await db
		.prepare(
			`SELECT data FROM invention WHERE creator_player_id = ?1 AND deleted = ${INVENTION_DELETED.no}`
		)
		.bind(creatorPlayerId)
		.all<InventionRow>()
	return results
		.map((r) => JSON.parse(r.data) as SavedInvention)
		.sort((a, b) => b.CreatedAt.localeCompare(a.CreatedAt) || b.InventionId - a.InventionId)
}

/**
 * The player's "my inventions" shelf (`v2/mine`): everything they created, plus
 * everything they BOUGHT. Ownership of a bought invention lives in the
 * `inventory_invention` table the `econ` worker writes at purchase time — a creator is
 * never listed there (they own theirs through `CreatorPlayerId`), so the two sets are
 * disjoint in practice and merged by id anyway.
 *
 * Bought inventions are returned whatever their state: unpublished, hidden or deleted by
 * their creator since the purchase, they are still on the shelf of the player who paid for
 * them. One taken down by staff drops out, as does an owned id with no invention row. Newest first, like the other
 * invention lists; not paginated.
 *
 * Each row is the stored record WITH the client's `RRInvention` laid over it
 * ({@link toInventionV9}). The 2025 client decodes this list into that flat DTO, and a
 * key the record lacks defaults silently: no `LatestVersionNumber` reads as a current
 * version newer than the latest, no `UgcVersion` as generation 0 whatever was saved, and
 * a published record's stored `Accessibility` 0 as Private. The stored keys that DTO has
 * no member for (`CurrentVersion`, `IsPublished`, `Tags`, …) stay on the row: its decoder
 * drops them, and the older client still reads them.
 */
export async function getMyInventions(
	db: D1Database,
	playerId: number
): Promise<ListedInvention[]> {
	const [created, ownedIds] = await Promise.all([
		getInventionsByCreator(db, playerId),
		getOwnedInventionIds(db, playerId),
	])
	const bought = await getInventionsByIds(db, ownedIds)

	const byId = new Map<number, SavedInvention>()
	for (const invention of [...created, ...bought]) byId.set(invention.InventionId, invention)
	return [...byId.values()]
		.sort((a, b) => b.CreatedAt.localeCompare(a.CreatedAt) || b.InventionId - a.InventionId)
		.map(withClientInvention)
}

/** A stored record with the client's flat `RRInvention` laid over it — see {@link getMyInventions}. */
export type ListedInvention = Omit<SavedInvention, keyof InventionV9Dto> & InventionV9Dto

export function withClientInvention(invention: SavedInvention): ListedInvention {
	return { ...invention, ...toInventionV9(invention) }
}

/** The most creators one `v1/fromcreators` call may name — D1 caps a statement's binds. */
const MAX_PORTFOLIO_CREATORS = 50

/**
 * A creator's portfolio (`v1/fromcreators?id=…`) — the shelf on their profile, and the
 * "from creators you follow" row. Newest first, paged in SQL via skip/take.
 *
 * Only PUBLISHED inventions (minus hidden ones), whoever asks — the creator included. A
 * creator's drafts are on `v2/mine` and nowhere else; this is what they MADE and put out,
 * not what they bought or are still working on. Unlisted ones ARE here: unlisted means
 * "not in the store", and a portfolio is not the store.
 */
export async function getInventionsByCreators(
	db: D1Database,
	creatorPlayerIds: number[],
	skip: number,
	take: number
): Promise<ListedInvention[]> {
	const creators = [...new Set(creatorPlayerIds)].slice(0, MAX_PORTFOLIO_CREATORS)
	const limit = Math.max(take, 0)
	if (creators.length === 0 || limit === 0) return []

	const { results } = await db
		.prepare(
			`SELECT data FROM invention
			 WHERE creator_player_id IN (${creators.map((_, i) => `?${i + 3}`).join(', ')})
			   AND is_published = 1 AND hide_from_player = 0
			 ORDER BY json_extract(data, '$.CreatedAt') DESC, id DESC
			 LIMIT ?1 OFFSET ?2`
		)
		.bind(limit, Math.max(skip, 0), ...creators)
		.all<InventionRow>()
	return results.map((r) => withClientInvention(JSON.parse(r.data) as SavedInvention))
}

/**
 * Whether a player owns EVERY invention in a list — the `v1/fulllineageowner` check,
 * which the client runs when saving an invention BUILT OUT OF other inventions: it is
 * asking whether this player may use each piece. An invention is the player's if they
 * created it (`CreatorPlayerId`) or acquired it (a row in `inventory_invention`); an id
 * with no invention row is not owned, so a taken-down or made-up id makes the whole answer
 * false.
 *
 * Ownership is the whole test — price and `GeneralPermission` deliberately don't enter
 * into it. A free invention still has to be picked up before it can be used, and econ's
 * buyInvention writes the same inventory row for a 0-token acquisition as for a paid
 * one, so "acquired" already covers "free". Reading permission here as a second way to
 * qualify would let a player build on an invention they never took.
 *
 * The lineage is whatever the CLIENT asks about: it sends the invention plus every
 * invention nested inside it as repeated `id`s, so this checks exactly the ids given
 * and does not walk `ReferencedInventions` itself. Walking it here would answer a
 * different question than the one asked — the client knows which pieces the thing it
 * is holding is actually made of, and stale references on an old record don't.
 *
 * An empty list is owned: no invention in it is unowned. The client never asks that,
 * but false would read as "you don't own something" with nothing to name.
 */
export async function ownsAllInventions(
	db: D1Database,
	playerId: number,
	inventionIds: number[]
): Promise<boolean> {
	if (inventionIds.length === 0) return true

	// The client repeats an id when the same invention is nested more than once.
	const unique = [...new Set(inventionIds)]
	const [inventions, ownedIds] = await Promise.all([
		getInventionsByIds(db, unique),
		getOwnedInventionIds(db, playerId),
	])

	const bought = new Set(ownedIds)
	const creators = new Map(inventions.map((i) => [i.InventionId, i.CreatorPlayerId]))
	return unique.every((id) => creators.get(id) === playerId || (creators.has(id) && bought.has(id)))
}

/**
 * Invention search — the browse/search list the client shows when picking an invention to
 * spawn. Only published, non-hidden inventions are visible here (a player's own unpublished
 * ones come from `getInventionsByCreator`). Newest first, paginated via skip/take. Returns a
 * bare array — the shape the client expects from v2/search.
 *
 * `value` is split into terms on whitespace and `+`, and EVERY term must match (AND, not OR),
 * which is what makes typing more words narrow the list. Each is matched case-insensitively
 * against the NAME and the DESCRIPTION.
 *
 * Filtered, ordered and paged entirely IN SQL. It used to read every published invention into
 * memory, filter there and slice — which meant the cost of a search grew with the whole
 * catalogue no matter how narrow the query or how small the page, and a browse screen asking
 * for 100 rows paid for all of them. `Name`, `Description` and `CreatedAt` live inside the JSON
 * blob, so they are reached with `json_extract`; `is_published`/`hide_from_player` are already
 * generated columns.
 *
 * Both sides of the comparison are lowered rather than leaning on `LIKE`, which folds case for
 * ASCII only — and invention names are full of things it would not fold. `%` and `_` in a term
 * are escaped so a player searching for one finds it instead of matching everything.
 *
 * A term starting with `#` is NOT special here: the browse screen's filter chips send `#small`,
 * and a tag appears in no name or description, so those searches find nothing. Matching tags
 * needs them out of the JSON blob and into something indexable first; until then this stays a
 * text search rather than one that scans every row to look at its tags.
 *
 * A value starting with `@` IS special: `@djdevin` is a search for that player's inventions —
 * the public ones, the same set `v1/fromcreators` lists for their portfolio — resolved by
 * username, case-insensitively, through the indexed `username_lower`. Any terms after the
 * `@name` narrow that player's inventions as text, so `@djdevin sofa` works. A username nobody
 * has matches nothing rather than falling back to a text search for "@djdevin": a player who
 * typed an `@` meant a person, and a list of inventions whose descriptions mention them is not
 * what they asked for.
 */
export async function searchInventions(
	db: D1Database,
	value: string,
	skip: number,
	take: number
): Promise<SavedInvention[]> {
	const limit = Math.max(take, 0)
	const offset = Math.max(skip, 0)
	if (limit === 0) return []

	const where = [...VISIBLE_IN_FEEDS]
	const binds: Array<string | number> = []
	/** Bind a value and get its placeholder, so the numbering can't drift as terms are added. */
	const bind = (v: string | number): string => `?${binds.push(v)}`

	const terms = value
		.trim()
		.toLowerCase()
		.split(/[\s+]+/)
		.filter(Boolean)

	if (terms[0]?.startsWith('@')) {
		const username = terms.shift()!.slice(1)
		const creator = username ? await getAccountByUsername(db, username) : null
		if (!creator) return []
		where.push(`creator_player_id = ${bind(creator.accountId)}`)
	}

	for (const term of terms) {
		const escaped = term.replace(/[\\%_]/g, (ch) => `\\${ch}`)
		const pattern = bind(`%${escaped}%`)
		where.push(
			`(lower(json_extract(data, '$.Name')) LIKE ${pattern} ESCAPE '\\'` +
				` OR lower(json_extract(data, '$.Description')) LIKE ${pattern} ESCAPE '\\')`
		)
	}

	const limitAt = bind(limit)
	const offsetAt = bind(offset)
	const { results } = await db
		.prepare(
			`SELECT data FROM invention WHERE ${where.join(' AND ')}
			 ORDER BY json_extract(data, '$.CreatedAt') DESC, id DESC
			 LIMIT ${limitAt} OFFSET ${offsetAt}`
		)
		.bind(...binds)
		.all<InventionRow>()
	return results.map((r) => JSON.parse(r.data) as SavedInvention)
}

/**
 * Every invention any player may see: published and not hidden. The feeds and
 * search all draw from this set; a player's own unpublished inventions reach them
 * only through `getInventionsByCreator`. `featuredOnly` narrows to the curated
 * ones via the indexed `is_featured` column.
 */
async function publicInventions(db: D1Database, featuredOnly = false): Promise<SavedInvention[]> {
	// All three are generated columns off the JSON blob, so the filter stays in SQL.
	const { results } = await db
		.prepare(
			`SELECT data FROM invention
			 WHERE ${VISIBLE_IN_FEEDS.join(' AND ')}
			   ${featuredOnly ? 'AND is_featured = 1' : ''}`
		)
		.all<InventionRow>()
	return results.map((r) => JSON.parse(r.data) as SavedInvention)
}

/** Length of the "today" window — a trailing day, not the calendar one. */
const TOP_TODAY_WINDOW_MS = 24 * 60 * 60 * 1000

/** 24 hours ago, as the ISO timestamp `acquired_at` is compared against. */
function startOfWindow(): string {
	return new Date(Date.now() - TOP_TODAY_WINDOW_MS).toISOString()
}

/**
 * The "top today" feed — the inventions other players picked up in the last 24 hours,
 * most first.
 *
 * Ranked from the acquisitions the `econ` worker records in `inventory_invention` at
 * purchase time, grouped by invention, rather than from the lifetime counters on the
 * invention itself: those never reset, so "top today" used to mean "top ever" and the
 * shelf only changed when something overtook a total built up over months.
 *
 * "Today" is a TRAILING 24 hours, not the calendar UTC day, so the feed doesn't empty
 * itself at midnight UTC and slowly refill through the small hours — it always covers a
 * full day's worth of activity. It is still genuinely a window: an invention nobody has
 * picked up since yesterday falls off, and the feed IS EMPTY when nothing at all was
 * acquired in a day. Nothing stands in for it, the same way the featured feed serves
 * nothing while nothing is curated.
 *
 * An acquired invention that has since been unpublished or hidden drops out: this is a
 * public feed, so it is filtered like every other one. Paginated via skip/take AFTER
 * that filtering, so a hidden invention doesn't leave a hole in a page.
 */
export async function getTopInventions(
	db: D1Database,
	skip: number,
	take: number
): Promise<SavedInvention[]> {
	const counts = await getInventionAcquisitionCounts(db, startOfWindow())
	if (counts.length === 0) return []

	// getInventionsByIds answers in the order it is asked, so the ranking survives the
	// load; ids taken down or with no invention row simply drop out.
	const ranked = await getInventionsByIds(
		db,
		counts.map((c) => c.inventionId)
	)
	return ranked.filter((i) => i.IsPublished && !i.HideFromPlayer).slice(skip, skip + take)
}

/**
 * The featured feed — published inventions flagged `IsFeatured`, newest first.
 * Selected on the indexed `is_featured` column rather than by parsing every public
 * invention.
 *
 * Curated means curated: when nothing is flagged this serves an EMPTY list rather than
 * standing in the top feed. It used to fall back, from when no invention could be
 * featured at all, but a fallback makes the shelf lie — the client labels these as
 * hand-picked, and a feed that silently becomes "top today" hides the fact that nobody
 * has picked anything.
 */
export async function getFeaturedInventions(
	db: D1Database,
	skip: number,
	take: number
): Promise<SavedInvention[]> {
	const featured = await publicInventions(db, true)
	return featured
		.sort((a, b) => b.CreatedAt.localeCompare(a.CreatedAt) || b.InventionId - a.InventionId)
		.slice(skip, skip + take)
}

/**
 * Replace an invention's tags (the `v1/settags` write). Auto tags are the ones the
 * client derives from the invention itself (Type 2); custom tags are the creator's
 * own (Type 0). Both lists are replaced wholesale, normalized as
 * {@link normalizeInventionTags} describes. Returns the stored tag list, or null when
 * there's no such invention.
 */
export async function setInventionTags(
	db: D1Database,
	inventionId: number,
	autoTags: string[],
	customTags: string[]
): Promise<InventionTag[] | null> {
	const tags = normalizeInventionTags(autoTags, customTags)
	const stored = await editInvention(db, inventionId, (invention) => ({ ...invention, Tags: tags }))
	return stored === null ? null : tags
}

/**
 * The two tag lists as they are stored: auto first (Type 2), then custom (Type 0) —
 * the order they come back in — each trimmed, lowercased and de-duplicated across both
 * lists so `details` doesn't echo back near-duplicates. Blanks are dropped: the client
 * pads its lists with empties.
 *
 * Shared by `v1/settags` and by `v9/save`, which carries the same two lists in its
 * `tagsRequest` — a tag has to mean the same thing however it arrived.
 */
export function normalizeInventionTags(autoTags: string[], customTags: string[]): InventionTag[] {
	const tags: InventionTag[] = []
	const seen = new Set<string>()
	for (const [list, type] of [
		[autoTags, INVENTION_TAG_TYPE.auto],
		[customTags, INVENTION_TAG_TYPE.custom],
	] as const) {
		for (const raw of list) {
			const tag = raw.trim().toLowerCase()
			if (tag === '' || seen.has(tag)) continue
			seen.add(tag)
			tags.push({ Tag: tag, Type: type })
		}
	}
	return tags
}

/**
 * What other players may do with a published invention — the `GeneralPermission`
 * ladder, each level implying the ones below it. `v1/update` takes these by name or
 * number (`permission=useonly` / `permission=20`), and `v3/publish` defaults to
 * UseOnly.
 */
export const INVENTION_PERMISSION = {
	unassigned: 0,
	limitedoneuseonly: 10,
	// Recovered from the client's own ladder; nothing here sends it, and no name for it
	// appears in `v1/update`'s picker.
	disallowkeylock: 15,
	useonly: 20,
	editandsave: 40,
	publish: 60,
	charge: 80,
	unlimited: 100,
} as const

/**
 * Whether a PUBLISHED invention is in the store, which `v4/publish` sets and nothing before
 * it did. The publish sheet sends one of two values, and both publish:
 *
 * - `public` (1) — published and in the store: search and the browse feeds list it.
 * - `unlisted` (2) — published but NOT in the store. It is still published, so it is on the
 *   creator's portfolio (`v1/fromcreators`) and reachable by id; it just isn't for browsing.
 *
 * `private` (0) is what a save mints and what `v2/unpublish` puts back — the state of an
 * invention that isn't published at all. Whether anyone else can see an invention is
 * `IsPublished`; this field only decides, of the published ones, which the store shows.
 *
 * Every record published through the older `v3/publish` also still carries 0, since that
 * endpoint names no accessibility. So the store filter excludes `unlisted` by name rather
 * than requiring `public` — the latter would read all of those as private and drop them.
 */
export const INVENTION_ACCESSIBILITY = {
	private: 0,
	public: 1,
	unlisted: 2,
} as const

/**
 * The "is this in the store" test search and the browse feeds share: published, not hidden
 * by moderation, and not unlisted. A creator's portfolio deliberately does NOT apply the
 * last term (see `getInventionsByCreators`), nor do the by-id reads.
 *
 * `idx_invention_feed_newest` (SCHEMA_DDL, migrations/0027) and `idx_invention_creation_room`
 * (migrations/0039) are partial indexes over exactly these terms — edit one here and edit it
 * there, or the feed and the room's inventions go back to full scans.
 */
const VISIBLE_IN_FEEDS = [
	'is_published = 1',
	'hide_from_player = 0',
	`COALESCE(json_extract(data, '$.Accessibility'), 0) <> ${INVENTION_ACCESSIBILITY.unlisted}`,
]

/**
 * Parse a permission level the way the client sends it: a name (`useonly`,
 * `edit_and_save`) or the raw number. Undefined when it's neither.
 */
export function parsePermissionLevel(value: string): number | undefined {
	const key = value.trim().toLowerCase().replace(/_/g, '')
	if (Object.hasOwn(INVENTION_PERMISSION, key)) {
		return INVENTION_PERMISSION[key as keyof typeof INVENTION_PERMISSION]
	}
	const numeric = Number.parseInt(value.trim(), 10)
	return Number.isNaN(numeric) ? undefined : numeric
}

/** Fields `v1/update` can change. Anything left undefined keeps its stored value. */
export interface InventionPatch {
	name?: string
	description?: string
	imageName?: string
	allowTrial?: boolean
	generalPermission?: number
	/**
	 * The rest of what `v2/metadata` can edit. Undefined leaves the stored value alone,
	 * which is how both editors say "not this field" — `v1/update` by omitting the query
	 * param, `v2/metadata` by sending the key as null.
	 */
	longDescription?: string
	tags?: InventionTag[]
}

/**
 * Apply an edit to an invention's metadata (the `v1/update` write). Only the keys
 * present on the patch change; everything else — versions, counters, published
 * state — is left alone. Publishing and pricing are deliberately *not* here: they
 * go through `publishInvention` / `setInventionPrice`, as they do in the real API.
 * Returns the updated invention, or null when there's no such row.
 */
export async function updateInvention(
	db: D1Database,
	inventionId: number,
	patch: InventionPatch
): Promise<SavedInvention | null> {
	return editInvention(db, inventionId, (invention) => ({
		...invention,
		Name: patch.name ?? invention.Name,
		Description: patch.description ?? invention.Description,
		ImageName: patch.imageName ?? invention.ImageName,
		AllowTrial: patch.allowTrial ?? invention.AllowTrial,
		GeneralPermission: patch.generalPermission ?? invention.GeneralPermission,
		// Both of these are optional ON the record, so an untouched one resolves to
		// undefined and JSON.stringify drops the key — an invention that never had a long
		// description doesn't acquire an empty one by being edited.
		LongDescription: patch.longDescription ?? invention.LongDescription,
		Tags: patch.tags ?? invention.Tags,
	}))
}

/**
 * What a publish decides. Each is optional and an omitted one keeps what the invention
 * has — except the permission, which falls back to UseOnly, the level the older
 * `v3/publish` has always defaulted to when its query string named none.
 */
export interface InventionPublish {
	permissionLevel?: number
	accessibility?: number
	price?: number
}

/**
 * Publish an invention (`v3/publish`) — what puts it into search and the feeds.
 * Publishing sets the permission other players get (UseOnly unless the creator asks
 * for another level) and its price, and the first publish stamps `FirstPublishedAt`.
 * Returns the published invention, or null when there's no such row.
 */
export async function publishInvention(
	db: D1Database,
	inventionId: number,
	publish: InventionPublish = {}
): Promise<SavedInvention | null> {
	return editInvention(db, inventionId, (invention) => ({
		...invention,
		IsPublished: true,
		GeneralPermission: publish.permissionLevel ?? INVENTION_PERMISSION.useonly,
		Accessibility: publish.accessibility ?? invention.Accessibility,
		// An unmentioned price is the price it already has, not zero: a republish that says
		// nothing about money must not quietly give away something that was for sale. A
		// first publish is unaffected — a fresh invention's price is 0 either way.
		Price: publish.price ?? invention.Price,
		// The FIRST publish is the one that gets dated; re-publishing doesn't reset it.
		FirstPublishedAt: invention.FirstPublishedAt ?? new Date().toISOString(),
	}))
}

/**
 * Unpublish an invention (`v2/unpublish`) — back to what a save mints: not published, and
 * `Accessibility` private, so the next publish sets both afresh. Buyers keep it (`v2/mine`
 * lists a bought invention whatever its state), and `FirstPublishedAt` stays: it dates the
 * FIRST publish, which still happened. The permission and price are left for the next
 * publish to restate or keep. Returns the updated invention, or null when there's no such row.
 */
export async function unpublishInvention(
	db: D1Database,
	inventionId: number
): Promise<SavedInvention | null> {
	return editInvention(db, inventionId, (invention) => unpublished(invention))
}

function unpublished(invention: SavedInvention): SavedInvention {
	return { ...invention, IsPublished: false, Accessibility: INVENTION_ACCESSIBILITY.private }
}

/**
 * Set who can find an invention (`v2/accessibility`): public lists it in the store,
 * unlisted keeps it reachable by link and the creator's portfolio but out of the feeds.
 * Private on a PUBLISHED invention unpublishes it — a published record's stored 0 reads
 * as public (see `toInventionV9`), so storing 0 alone would leave it on sale. On an
 * unpublished one it is only remembered, for the next publish to keep. Returns the
 * updated invention, or null when there's no such row.
 */
export async function setInventionAccessibility(
	db: D1Database,
	inventionId: number,
	accessibility: number
): Promise<SavedInvention | null> {
	return editInvention(db, inventionId, (invention) =>
		accessibility === INVENTION_ACCESSIBILITY.private && invention.IsPublished
			? unpublished(invention)
			: { ...invention, Accessibility: accessibility }
	)
}

/**
 * Which of `ids` are dorm skins (`v1/dormskinsfromids`): inventions tagged `dormskin`,
 * the tag the client's "My Dorm Skins" shelf filters on. Ids with no row, or no such
 * tag, are left out. Order follows `ids`.
 */
export async function getDormSkinIds(db: D1Database, ids: number[]): Promise<number[]> {
	const inventions = await getInventionsByIds(db, ids)
	const skins = new Set(
		inventions
			.filter((i) => (i.Tags ?? []).some((t) => t.Tag.toLowerCase() === DORM_SKIN_TAG))
			.map((i) => i.InventionId)
	)
	return ids.filter((id) => skins.has(id))
}

/** The tag that makes an invention a dorm skin. */
export const DORM_SKIN_TAG = 'dormskin'

/**
 * The most tokens an invention may sell for, inclusive. Enforced on every price a player
 * can send — `v3/publish`, `v4/publish` and `v1/updateprice` — by refusing the write; the
 * client has no ceiling of its own. The same number as the custom-shirt cap
 * (`MAX_PLAYER_ITEM_PRICE`), kept separate because they are separate policies that happen
 * to agree. migrations/0033_invention_price_cap.sql lowered the rows already over it.
 */
export const MAX_INVENTION_PRICE = 1000

/**
 * Set an invention's price (`v1/updateprice`). Returns the updated invention, or
 * null when there's no such row; the caller rejects negative prices and ones over
 * {@link MAX_INVENTION_PRICE}.
 */
export async function setInventionPrice(
	db: D1Database,
	inventionId: number,
	price: number
): Promise<SavedInvention | null> {
	return editInvention(db, inventionId, (invention) => ({ ...invention, Price: price }))
}

/** The `deleted` column (migrations/0042): who an invention has been deleted for. */
export const INVENTION_DELETED = {
	/** Live. */
	no: 0,
	/** Deleted by its creator: off their shelf and out of the store, kept by its buyers. */
	byCreator: 1,
	/** Gone for everyone; every read treats the row as absent. */
	forEveryone: 2,
} as const

/**
 * Delete an invention (`v2/delete`). A SOFT delete: the row, its versions, its cheers and
 * its blob all stay, and only the `deleted` column and the published state change. Keeping
 * the row is also what keeps its id from being handed to the next save.
 *
 * A creator's delete unpublishes it and takes it off their shelf, but the players who
 * bought it keep it: `getMyInventions`, `ownsAllInventions` and the by-id reads still
 * resolve it. When nobody bought it there is no one to keep it for, so it is gone outright,
 * as is one staff take down (`forEveryone`), whoever bought it.
 *
 * Returns false when there was nothing to delete: no such row, or already deleted. A
 * takedown still applies to one its creator deleted, since its buyers have it.
 */
export async function deleteInvention(
	db: D1Database,
	inventionId: number,
	forEveryone = false
): Promise<boolean> {
	const { byCreator, forEveryone: gone, no } = INVENTION_DELETED
	const deleted = forEveryone
		? `${gone}`
		: `CASE WHEN EXISTS (SELECT 1 FROM inventory_invention WHERE invention_id = ?1)
			THEN ${byCreator} ELSE ${gone} END`
	const { meta } = await db
		.prepare(
			`UPDATE invention
			 SET deleted = ${deleted},
			     data = json_set(data, '$.IsPublished', json('false'),
			       '$.Accessibility', ${INVENTION_ACCESSIBILITY.private})
			 WHERE id = ?1 AND ${forEveryone ? `deleted <> ${gone}` : `deleted = ${no}`}`
		)
		.bind(inventionId)
		.run()
	return meta.changes > 0
}

/**
 * Set or clear one player's cheer on an invention and resync the invention's denormalized
 * `CheerCount`. Repeating either state is idempotent because the interaction row is keyed by
 * `(player_id, invention_id)` and the public count is always derived from those rows.
 */
export async function setInventionCheer(
	db: D1Database,
	playerId: number,
	inventionId: number,
	cheer: boolean
): Promise<number> {
	await db
		.prepare(
			`INSERT INTO invention_interaction (player_id, invention_id, cheered, created_at)
			 VALUES (?1, ?2, ?3, ?4)
			 ON CONFLICT(player_id, invention_id) DO UPDATE SET cheered = ?3`
		)
		.bind(playerId, inventionId, cheer ? 1 : 0, new Date().toISOString())
		.run()

	const row = await db
		.prepare(
			'SELECT COUNT(*) AS n FROM invention_interaction WHERE invention_id = ?1 AND cheered = 1'
		)
		.bind(inventionId)
		.first<{ n: number }>()
	const count = row?.n ?? 0
	await db
		.prepare(
			"UPDATE invention SET data = json_set(data, '$.CheerCount', CAST(?2 AS INTEGER)) WHERE id = ?1"
		)
		.bind(inventionId, count)
		.run()
	return count
}

/** Whether one player currently cheers an invention. */
export async function isInventionCheered(
	db: D1Database,
	playerId: number,
	inventionId: number
): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT 1 AS found FROM invention_interaction
			 WHERE player_id = ?1 AND invention_id = ?2 AND cheered = 1`
		)
		.bind(playerId, inventionId)
		.first<{ found: number }>()
	return row !== null
}

/**
 * What `v2/delete` answers: the same `{ Value, Success, Error, error_id }` envelope the
 * other newer-client invention routes use, with `Value` always NULL — the invention is
 * gone, so there is nothing for the client to redraw from and it reads only `Success`
 * (and `Error`, the one string that reaches a human). This is why the delete does not
 * borrow {@link InventionSaveV9Result}: that envelope's `Value` carries an invention the
 * client dereferences, and a delete has none to give.
 */
export interface InventionDeleteResult {
	Value: null
	Success: boolean
	Error: string | null
	error_id: string | null
}

/** The delete envelope: a refusal when given a message, success when given null. */
export function inventionDeleteResult(error: string | null = null): InventionDeleteResult {
	return { Value: null, Success: error === null, Error: error, error_id: null }
}

/** The tag filter chips the client offers when browsing inventions. */
export interface InventionTagFilters {
	PinnedFilters: string[]
	PopularFilters: string[]
	TrendingFilters: string[] | null
}

/**
 * The tag filters shown on the invention browse screen (`v1/tagfilters`), derived
 * from the tags actually in use: the most common tags across published inventions,
 * most popular first, with the top few pinned. `TrendingFilters` is null — that
 * needs recent-activity tracking we don't keep, and the client treats it as absent.
 *
 * With no published, tagged inventions this is empty, which just means no chips.
 */
export async function getInventionTagFilters(db: D1Database): Promise<InventionTagFilters> {
	const counts = new Map<string, number>()
	for (const invention of await publicInventions(db)) {
		for (const tag of invention.Tags ?? []) {
			counts.set(tag.Tag, (counts.get(tag.Tag) ?? 0) + 1)
		}
	}

	const popular = [...counts.entries()]
		.sort(([tagA, countA], [tagB, countB]) => countB - countA || tagA.localeCompare(tagB))
		.slice(0, 20)
		.map(([tag]) => tag)

	return {
		PinnedFilters: popular.slice(0, 5),
		PopularFilters: popular,
		TrendingFilters: null,
	}
}

/**
 * Look up a batch of inventions by id (`v2/batch?id=1&id=2`). Returns whatever
 * exists, in the order the ids were asked for; unknown ids are simply absent. The
 * caller decides who may see what — an unpublished invention is visible only to its
 * creator — so this returns the rows unfiltered, but for ones gone for everyone.
 */
export async function getInventionsByIds(
	db: D1Database,
	inventionIds: number[]
): Promise<SavedInvention[]> {
	if (inventionIds.length === 0) return []
	// One bound JSON array rather than a placeholder per id: D1 caps a statement at 100
	// bound variables, and the top-today window or a big collection easily passes that.
	const { results } = await db
		.prepare(
			`SELECT data FROM invention
			 WHERE id IN (SELECT value FROM json_each(?1)) AND deleted <> ${INVENTION_DELETED.forEveryone}`
		)
		.bind(JSON.stringify(inventionIds))
		.all<InventionRow>()

	const byId = new Map<number, SavedInvention>()
	for (const row of results) {
		const invention = JSON.parse(row.data) as SavedInvention
		byId.set(invention.InventionId, invention)
	}
	return inventionIds.map((id) => byId.get(id)).filter((i): i is SavedInvention => i !== undefined)
}

/**
 * The inventions belonging to a room (`v1/room?id=…`) — the ones created there,
 * matched on `CreationRoomId`. Published, non-hidden only, so this can't expose a
 * creator's drafts to everyone else in the room. Newest first, paginated via
 * skip/take; bare array, like the other invention lists.
 */
export async function getInventionsByRoom(
	db: D1Database,
	roomId: number,
	skip: number,
	take: number
): Promise<SavedInvention[]> {
	const { results } = await db
		.prepare(
			`SELECT data FROM invention
			 WHERE json_extract(data, '$.CreationRoomId') = ?1
			   AND ${VISIBLE_IN_FEEDS.join(' AND ')}`
		)
		.bind(roomId)
		.all<InventionRow>()
	return results
		.map((r) => JSON.parse(r.data) as SavedInvention)
		.sort((a, b) => b.CreatedAt.localeCompare(a.CreatedAt) || b.InventionId - a.InventionId)
		.slice(skip, skip + take)
}

/**
 * The `version` that means "whichever is current" rather than a version number to match.
 *
 * Zero is not a version any invention has — a fresh save is version 1 — so a caller sending
 * it does not know which version it wants, and reading it literally finds nothing.
 */
const CURRENT_INVENTION_VERSION = 0

/**
 * A single version of an invention (`v1/version?inventionId=…&version=…`), which
 * is how the client resolves the blob to download for a given version number.
 *
 * The current version lives on the record; earlier ones live in `invention_version`,
 * written by {@link addInventionVersion} (`v8/addversion`). A number that is neither
 * the current one nor in that history reports null rather than inventing a version
 * whose blob doesn't exist.
 *
 * VERSION 0 is the exception: it means "whichever version is current" rather than a
 * version number to match, and gets {@link CURRENT_INVENTION_VERSION}. The client asks
 * for 0 when it has an invention id but no version to go with it — a discovery row or a
 * spawn that carries the id alone — and there is no version 0 to find, so matching it
 * literally 404s and the invention silently fails to load. Answering with the current
 * version is what it would have asked for had it known the number.
 */
export async function getInventionVersion(
	db: D1Database,
	bucket: R2Bucket,
	inventionId: number,
	versionNumber: number
): Promise<InventionVersion | null> {
	const invention = await getInventionById(db, inventionId)
	if (invention === null) return null
	if (
		versionNumber !== CURRENT_INVENTION_VERSION &&
		invention.CurrentVersionNumber !== versionNumber
	) {
		const past = await getPastInventionVersion(db, inventionId, versionNumber)
		return past === null
			? null
			: {
					...past,
					ReferencedInventions: past.ReferencedInventions ?? invention.ReferencedInventions,
					ReferencedUnityAssetIds:
						past.ReferencedUnityAssetIds ?? invention.ReferencedUnityAssetIds ?? [],
				}
	}

	// A version saved before its blob finished uploading (or before we hashed on
	// save at all) carries no hash. Hash it now and keep the result, so the other
	// invention endpoints serve it too and this stays a one-time cost per blob.
	// ModifiedAt is deliberately left alone: reading a version is not an edit.
	if (invention.CurrentVersion.BlobHash === null) {
		const hash = await backfillInventionBlobHash(db, bucket, invention)
		if (hash !== null) {
			invention.CurrentVersion = { ...invention.CurrentVersion, BlobHash: hash }
		}
	}
	// The spawn path fetches this version independently of the save response. Studio
	// prefab bundles must be loaded before decoding its objects, including in rooms
	// that have never loaded the source room's assets. Older records keep references
	// on the invention, so project them here rather than requiring a resave.
	return {
		...invention.CurrentVersion,
		ReferencedInventions: invention.ReferencedInventions,
		ReferencedUnityAssetIds: invention.ReferencedUnityAssetIds ?? [],
	}
}

/**
 * Hash the blob of the invention's current version and store the result, returning the
 * hash (null when the blob isn't there yet). Only `$.CurrentVersion.BlobHash` is written,
 * and only while the stored record is still the version the caller read and still has no
 * hash: writing the whole record back would revert a version a concurrent `v8/addversion`
 * made in between. When that happened this changes nothing.
 */
export async function backfillInventionBlobHash(
	db: D1Database,
	bucket: R2Bucket,
	invention: SavedInvention
): Promise<string | null> {
	const hash = await inventionBlobHash(bucket, invention.CurrentVersion.BlobName)
	if (hash === null) return null
	await db
		.prepare(
			`UPDATE invention SET data = json_set(data, '$.CurrentVersion.BlobHash', ?1)
			 WHERE id = ?2
			   AND json_extract(data, '$.CurrentVersionNumber') = ?3
			   AND json_extract(data, '$.CurrentVersion.BlobHash') IS NULL`
		)
		.bind(hash, invention.InventionId, invention.CurrentVersionNumber)
		.run()
	return hash
}

/** One archived version from `invention_version`, or null when there's no such row. */
async function getPastInventionVersion(
	db: D1Database,
	inventionId: number,
	versionNumber: number
): Promise<InventionVersion | null> {
	const row = await db
		.prepare('SELECT data FROM invention_version WHERE invention_id = ?1 AND version_number = ?2')
		.bind(inventionId, versionNumber)
		.first<InventionRow>()
	return row ? (JSON.parse(row.data) as InventionVersion) : null
}

/**
 * Every version of an invention, oldest first (`v1/versions`): the archived ones from
 * `invention_version` and the current one off the record. An invention never updated
 * has just its current version. Null when there's no such invention.
 */
export async function getInventionVersions(
	db: D1Database,
	inventionId: number
): Promise<InventionVersion[] | null> {
	const invention = await getInventionById(db, inventionId)
	if (invention === null) return null
	const { results } = await db
		.prepare(
			'SELECT data FROM invention_version WHERE invention_id = ?1 AND version_number <> ?2 ORDER BY version_number'
		)
		.bind(inventionId, invention.CurrentVersionNumber)
		.all<InventionRow>()
	const current: InventionVersion = {
		...invention.CurrentVersion,
		CreatedAt: invention.CurrentVersion.CreatedAt ?? invention.CreatedAt,
		ReferencedInventions: invention.ReferencedInventions,
		ReferencedUnityAssetIds: invention.ReferencedUnityAssetIds ?? [],
	}
	return [...results.map((r) => JSON.parse(r.data) as InventionVersion), current]
}

/**
 * What `v8/addversion` sends: a new data blob for an existing invention, with the costs,
 * references and tags that go with it. Name, description and image are not here — the
 * client changes those with a `v2/metadata` call right after.
 */
export interface NewInventionVersion {
	inventionDataFilename: string
	instantiationCost?: number
	lightsCost?: number
	chipsCost?: number
	cloudVariablesCost?: number
	aiCost?: number
	hasBetaContent?: boolean
	ugcVersion?: number
	referencedInventions?: number[]
	referencedUnityAssetIds?: string[]
	/** Replaces the stored tags when set; undefined keeps them. */
	tags?: InventionTag[]
}

/**
 * The most versions an invention keeps. `v8/addversion` never refuses for it: past it, the
 * oldest archived versions are dropped (version 1 is kept) so the history stays this long.
 */
export const MAX_INVENTION_VERSIONS = 100

/** What {@link addInventionVersion} answers: the updated invention, or why it refused. */
export type AddInventionVersionResult = { invention: SavedInvention } | { refused: 'changed' }

/**
 * Add a new version to an invention (`v8/addversion`) and make it current. The version
 * it replaces is archived in `invention_version` first, so `v1/version` and
 * `v1/versions` can still serve it. Everything about the invention that isn't the
 * version — id, creator, price, published state, counters — is kept.
 *
 * Refuses, changing nothing, when another update made a new version first (`changed`).
 * The number keeps counting up past {@link MAX_INVENTION_VERSIONS}; the same batch that
 * archives the old version then deletes the oldest archived ones, so at most that many
 * versions exist, version 1 among them.
 *
 * Costs default to the previous version's when omitted, since an omitted cost is the
 * client not saying, not the cost becoming 0. References are replaced when sent: a new
 * build can drop a sub-invention the old one had.
 */
export async function addInventionVersion(
	db: D1Database,
	bucket: R2Bucket,
	invention: SavedInvention,
	input: NewInventionVersion
): Promise<AddInventionVersionResult> {
	const previous = invention.CurrentVersion
	const now = new Date().toISOString()
	const blobName = inventionBlobName(input.inventionDataFilename)
	const versionNumber = invention.CurrentVersionNumber + 1
	const hasBetaContent = input.hasBetaContent ?? previous.HasBetaContent
	const next: InventionVersion = {
		InventionId: invention.InventionId,
		ReplicationId: crypto.randomUUID(),
		VersionNumber: versionNumber,
		BlobName: blobName,
		BlobHash: await inventionBlobHash(bucket, blobName),
		InstantiationCost: input.instantiationCost ?? previous.InstantiationCost,
		LightsCost: input.lightsCost ?? previous.LightsCost,
		ChipsCost: input.chipsCost ?? previous.ChipsCost,
		CloudVariablesCost: input.cloudVariablesCost ?? previous.CloudVariablesCost,
		AICost: input.aiCost ?? previous.AICost,
		CreatedAt: now,
		...(hasBetaContent === undefined ? {} : { HasBetaContent: hasBetaContent }),
	}
	const referencedUnityAssetIds = input.referencedUnityAssetIds ?? invention.ReferencedUnityAssetIds
	const updated: SavedInvention = {
		...invention,
		CurrentVersionNumber: versionNumber,
		CurrentVersion: next,
		ModifiedAt: now,
		ReferencedInventions: input.referencedInventions ?? invention.ReferencedInventions,
		...(referencedUnityAssetIds === undefined
			? {}
			: { ReferencedUnityAssetIds: referencedUnityAssetIds }),
		...(input.ugcVersion === undefined ? {} : { UgcVersion: input.ugcVersion }),
		...(input.tags === undefined ? {} : { Tags: input.tags }),
	}
	// The archived copy carries the references it was saved with, which live on the
	// invention rather than the version (see `getInventionVersion`).
	const archived: InventionVersion = {
		...previous,
		// Keyed by the record's number, which is what `v1/version` looks it up by; a legacy
		// record can carry a different one on the version itself.
		VersionNumber: invention.CurrentVersionNumber,
		// Only a version 1 saved before addversion lacks it; it was minted with the invention.
		CreatedAt: previous.CreatedAt ?? invention.CreatedAt,
		ReferencedInventions: invention.ReferencedInventions,
		ReferencedUnityAssetIds: invention.ReferencedUnityAssetIds ?? [],
	}
	// Guarded on the version number it read, so two updates racing can't both become
	// version N+1: the loser's UPDATE matches no row and it answers `changed`, for the caller
	// to refuse. Its archive insert is harmless — it archived the same previous version.
	// Past the cap the same batch drops the oldest archived versions: of the numbers below
	// the new one, only the newest MAX - 2 survive beside version 1 and the new current one.
	// A loser's delete is harmless too: it names the same cutoff the winner's does.
	const keepFrom = versionNumber - (MAX_INVENTION_VERSIONS - 2)
	const [, write] = await db.batch([
		db
			.prepare(
				'INSERT OR IGNORE INTO invention_version (invention_id, version_number, data, created_at) VALUES (?1, ?2, ?3, ?4)'
			)
			.bind(invention.InventionId, invention.CurrentVersionNumber, JSON.stringify(archived), now),
		db
			.prepare(
				"UPDATE invention SET data = ?1 WHERE id = ?2 AND json_extract(data, '$.CurrentVersionNumber') = ?3 AND deleted = 0"
			)
			.bind(JSON.stringify(updated), invention.InventionId, invention.CurrentVersionNumber),
		...(versionNumber > MAX_INVENTION_VERSIONS
			? [
					db
						.prepare(
							'DELETE FROM invention_version WHERE invention_id = ?1 AND version_number > 1 AND version_number < ?2'
						)
						.bind(invention.InventionId, keepFrom),
				]
			: []),
	])
	if ((write?.meta.changes ?? 0) === 0) return { refused: 'changed' }
	return { invention: updated }
}

/**
 * Read an invention, apply `build` to it and store the result, bumping ModifiedAt. The whole
 * record is one JSON blob, so the write is guarded on the version number that was read: if
 * a `v8/addversion` landed in between, the write matches no row, and rather than revert that
 * version this reads the record again and applies the change to it. Guarded on `deleted`
 * too, so an edit can't put a deleted invention back on sale. Returns the stored invention,
 * or null when there's no such row or it is deleted. Throws if the record keeps changing under it.
 */
export async function editInvention(
	db: D1Database,
	inventionId: number,
	build: (invention: SavedInvention) => SavedInvention | Promise<SavedInvention>
): Promise<SavedInvention | null> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const found = await getInventionRecord(db, inventionId)
		if (found === null || found.deleted) return null
		const { invention } = found
		const updated = { ...(await build(invention)), ModifiedAt: new Date().toISOString() }
		const write = await db
			.prepare(
				"UPDATE invention SET data = ?1 WHERE id = ?2 AND json_extract(data, '$.CurrentVersionNumber') = ?3 AND deleted = 0"
			)
			.bind(JSON.stringify(updated), inventionId, invention.CurrentVersionNumber)
			.run()
		if (write.meta.changes > 0) return updated
	}
	throw new Error(`Invention ${inventionId} kept changing while it was edited`)
}

/**
 * The tags shown on an invention's detail card (`v1/details`). Returns null when
 * there's no such invention, so the route can 404 rather than pretend the id is a
 * real, untagged invention. Untagged inventions come back as an empty list — which
 * is every invention that was saved or retagged without any.
 */
export async function getInventionTags(
	db: D1Database,
	inventionId: number
): Promise<InventionTag[] | null> {
	const invention = await getInventionById(db, inventionId)
	return invention === null ? null : (invention.Tags ?? [])
}

/**
 * Look up a single invention by its numeric id, or null when there's no such row or it is
 * gone for everyone. One its creator deleted is still found, for the players who bought it.
 */
export async function getInventionById(
	db: D1Database,
	inventionId: number
): Promise<SavedInvention | null> {
	return (await getInventionRecord(db, inventionId))?.invention ?? null
}

/** {@link getInventionById}, plus whether its creator deleted it — for them it is gone. */
export async function getInventionRecord(
	db: D1Database,
	inventionId: number
): Promise<{ invention: SavedInvention; deleted: boolean } | null> {
	const row = await db
		.prepare(
			`SELECT data, deleted FROM invention
			 WHERE id = ?1 AND deleted <> ${INVENTION_DELETED.forEveryone}`
		)
		.bind(inventionId)
		.first<InventionRow & { deleted: number }>()
	if (row === null) return null
	return {
		invention: JSON.parse(row.data) as SavedInvention,
		deleted: row.deleted !== INVENTION_DELETED.no,
	}
}
