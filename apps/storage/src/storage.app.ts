import { Hono } from 'hono'
import { describeRoute, openAPIRouteHandler } from 'hono-openapi'
import { useWorkersLogger } from 'workers-tagged-logger'

import {
	getFileByIdForPlayer,
	getFileForPlayer,
	listFilesForPlayer,
	markFileDeleted,
	markFileUploaded,
	recordFile,
	recordUploadedFile,
	withDatabase,
} from '@repo/domain'
import {
	intVar,
	logger,
	signOwnershipProof,
	SNIFFED_IMAGE_FORMATS,
	sniffImage,
	withCleanSpec,
	withDefaultCors,
	withNotFound,
	withOnError,
} from '@repo/hono-helpers'
import {
	can,
	isStaff as hasStaffRole,
	PERMISSIONS,
	validateAndGetAccountId,
	validateAndGetRoles,
} from '@repo/jwt'

import { banEvasionMatch, isPlayerBlocked } from '../../api/src/bans-db'
import {
	AUTHED,
	ErrorResponse,
	FileDeleteResponse,
	FileListResponse,
	json,
	jsonBody,
	text,
	UNAUTHORIZED_RESPONSE,
	UPLOAD_REQUEST_BODY,
	UploadResponse,
	VideoUploadCompleteRequest,
	VideoUploadCompleteResponse,
	VideoUploadRequest,
	VideoUploadResponse,
} from './openapi'
import {
	maxSourceFileBytes,
	planSourceUploads,
	presignSourceUpload,
	SOURCE_UPLOAD_TTL_SECONDS,
	sourceFileName,
} from './source-upload'
import {
	planVideoUpload,
	presignVideoUpload,
	r2UploadConfig,
	VIDEO_UPLOAD_TTL_SECONDS,
} from './video-upload'

import type { Context } from 'hono'
import type { UploadedFile } from '@repo/domain'
import type { App, Env } from './context'

/**
 * Storage worker. Handles client file uploads (`POST /upload`) into the shared
 * CDN R2 bucket, foldered by the posted `FileType` so the `cdn` worker can serve
 * them back.
 */

/**
 * The client's `UploadFileType` enum → the R2 subfolder uploads of that type are
 * stored under. `Unknown` (0) is intentionally absent: like the referencecdn
 * server's `makeUploadName`, an unrecognized type has no destination and is
 * rejected rather than stored.
 *
 * RoomSave (1) lands under `room/` (not `roomsave/`) so the `cdn` worker's
 * `GET /room/:dataBlob` route serves the blob back — both bind the same
 * `recflare-cdn` bucket, so the key prefixes must match. RoomMetadata (6) — the
 * room-level blob a room save posts as `RoomData`, which the room then names as its
 * `DataBlob` — lands under `room/` too: the client fetches it from the same
 * `/room/<name>` path it fetches the scene from. It once went under `roommetadata/`,
 * where nothing ever asked for it. The two never collide — every upload is named by
 * a fresh GUID under the day's folder.
 */
const UPLOAD_SUBFOLDER: Record<number, string> = {
	1: 'room',
	2: 'data',
	3: 'image',
	4: 'video',
	5: 'invention',
	6: 'room',
	8: 'room',
	9: 'roomunityasset',
	10: 'unityasset',
	13: 'avatar',
	14: 'avatarunityasset',
}

/** Resolve the storage subfolder for a posted FileType, or `undefined` when unknown. */
function subfolderForFileType(fileType: string): string | undefined {
	return UPLOAD_SUBFOLDER[Number.parseInt(fileType, 10)]
}

/**
 * The file extension an upload of a given type keeps, on both the stored key and the
 * returned name. An Invention needs `.inv`: the client expects it on the `BlobName` it
 * later gets back from the api worker, so the key has to carry it too, or the blob
 * wouldn't be there to download. A RoomSave (`.room`), Holotar (`.htr`) and RoomMetadata
 * (`.meta`) get one so a downloaded blob says what it is: the key's last segment is the
 * filename a browser saves it under. The client only stores the name it is handed and
 * fetches it back from the matching cdn path, so the extension needs nothing else. Keys stored before this
 * have no extension and still resolve as they are. Other types keep a bare name.
 */
const UPLOAD_EXTENSION: Record<number, string> = {
	1: '.room',
	2: '.htr',
	5: '.inv',
	6: '.meta',
}

/**
 * A Worker must not accept an unbounded user-controlled blob into memory and R2.
 * Operators can tune this for known room sizes, but an unset or invalid value keeps
 * the safe 64 MiB default. Non-positive values are invalid rather than disabling the
 * limit: a public upload endpoint must always have a finite ceiling.
 */
const DEFAULT_MAX_UPLOAD_BYTES = 64 * 1024 * 1024

function maxUploadBytes(value: unknown): number {
	const configured = intVar(value, DEFAULT_MAX_UPLOAD_BYTES)
	return configured > 0 ? configured : DEFAULT_MAX_UPLOAD_BYTES
}

/**
 * The ceiling on an Image (FileType 3) — the website's picture upload, the one type here that
 * is a photo rather than game data. It obeys the operator's image knob,
 * `MAX_API_UPLOAD_BYTES` (`RECFLARE_MAX_API_UPLOAD_BYTES`), the same one that bounds the
 * photos the game posts to `api`, so a picture is held to one size whichever door it comes
 * in by. Never above the general limit: unset, invalid or larger, the general limit stands.
 */
function maxImageUploadBytes(value: unknown, limit: number): number {
	const configured = intVar(value, limit)
	return configured > 0 ? Math.min(configured, limit) : limit
}

function extensionForFileType(fileType: string): string {
	return UPLOAD_EXTENSION[Number.parseInt(fileType, 10)] ?? ''
}

/**
 * The folders only Rec Room Studio writes to: a project's source files, its manifest, and an
 * avatar item's source and baked bundle. The game client never posts these types, so an upload
 * into one of them needs Studio access — see {@link hasStudioClaim}.
 */
const STUDIO_SUBFOLDERS: ReadonlySet<string> = new Set([
	'roomunityasset',
	'unityasset',
	'avatar',
	'avatarunityasset',
])

/**
 * Whether the caller's token carries Studio upload access: the `betastudio` claim, which
 * `auth` stamps for an account holding the role itself OR a Discord role named in
 * `STUDIO_ROLLOUT` (`RECFLARE_STUDIO_ROLLOUT`) — the two grants `hasStudioAccess` describes.
 * The claim is read rather than the grant re-derived because a project save is hundreds of
 * requests a minute, and the editor already needs that exact claim before it will upload at
 * all. Staff roles do not imply it, here or in `auth`.
 */
function hasStudioClaim(roles: readonly string[] | null | undefined): boolean {
	return roles?.includes('betastudio') ?? false
}

/**
 * Whether a ban reaches this caller — the test matchmake applies: the account's own ban plus
 * the evasion arms the operator leaves on (BAN_EVASION_MATCH).
 *
 * A banned account still holds a token (it needs one to reach the block screen), so being kept
 * out of rooms does not keep it from posting here. Asked before the body is read, so a refused
 * upload costs one query and no bytes — and on every upload type, not only the ones other
 * players are shown: a room blob or a Studio source file is public on the CDN the moment it
 * lands, whatever it claims to be.
 */
async function uploadBlocked(c: Context<App>, accountId: number): Promise<boolean> {
	return isPlayerBlocked(c.env.DB, accountId, {
		identity: { ip: c.req.header('cf-connecting-ip') },
		arms: banEvasionMatch(c.env.BAN_EVASION_MATCH),
	})
}

/**
 * The `file` kind of a developer's presigned video — the one kind `GET /files` lists and
 * `DELETE /files/:id` removes. Everything else on the table is named by something (a room, an
 * image, an invention) that would be left pointing at nothing if its uploader could delete it.
 */
const MANAGED_FILE_KIND = 'video'

/**
 * File an upload that went through this worker on the `file` table, once it is in the bucket.
 *
 * Unlike the presigned video's row, a failure here does NOT fail the request: the object is
 * already stored and the client is waiting on its name, so losing a room save to a tracking
 * write would cost more than the row is worth. It is logged instead.
 */
async function trackUpload(db: D1Database, file: UploadedFile): Promise<void> {
	try {
		await recordUploadedFile(db, file)
	} catch (error) {
		logger.error('failed to record an upload on the file table', {
			accountId: file.playerId,
			key: file.key,
			error: String(error),
		})
	}
}

/** Read a text form field by any of its accepted names, matched case-insensitively. */
function textField(body: Record<string, unknown>, ...names: string[]): string | undefined {
	for (const [key, value] of Object.entries(body)) {
		if (typeof value === 'string' && names.includes(key.toLowerCase())) return value
	}
	return undefined
}

/** Workers requires quoted disposition parameters; Mono emits valid bare tokens. */
function normalizeMultipartHeaders(contentType: string): TransformStream<Uint8Array, Uint8Array> {
	const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
	const marker = new TextEncoder().encode(`\r\n--${boundary?.[1] ?? boundary?.[2]}`)
	let pending = new Uint8Array(0)
	let headers = true
	return new TransformStream({
		transform(chunk, controller) {
			const bytes = new Uint8Array(pending.length + chunk.length)
			bytes.set(pending)
			bytes.set(chunk, pending.length)
			pending = bytes
			while (pending.length) {
				if (headers) {
					let end = -1
					for (let i = 0; i + 3 < pending.length; i++)
						if (
							pending[i] === 13 &&
							pending[i + 1] === 10 &&
							pending[i + 2] === 13 &&
							pending[i + 3] === 10
						) {
							end = i + 4
							break
						}
					if (end < 0) {
						if (pending.length > 64 * 1024) throw new Error('Multipart headers exceed limit')
						return
					}
					const text = new TextDecoder()
						.decode(pending.subarray(0, end))
						.replace(/^Content-Disposition:[^\r\n]*/gim, (line) =>
							line.replace(
								/(;\s*(?:name|filename)=)([!#$%&'*+\-.^_`|~0-9a-z]+)(?=;|\r|$)/gi,
								'$1"$2"'
							)
						)
					controller.enqueue(new TextEncoder().encode(text))
					pending = pending.subarray(end)
					headers = false
				} else {
					let start = -1
					for (let i = 0; i + marker.length + 1 < pending.length; i++) {
						if (
							pending[i] === 13 &&
							marker.every((byte, j) => pending[i + j] === byte) &&
							pending[i + marker.length] === 13 &&
							pending[i + marker.length + 1] === 10
						) {
							start = i
							break
						}
					}
					if (start < 0) {
						const end = Math.max(0, pending.length - marker.length - 2)
						if (end) controller.enqueue(pending.subarray(0, end))
						pending = pending.subarray(end)
						return
					}
					const end = start + marker.length + 2
					controller.enqueue(pending.subarray(0, end))
					pending = pending.subarray(end)
					headers = true
				}
			}
		},
		flush(controller) {
			if (pending.length) controller.enqueue(pending)
		},
	})
}

/** Studio compresses the entire multipart body, not the individual file parts. */
async function readUploadForm(
	request: Request,
	limit: number
): Promise<{ form: FormData } | { error: string; status: 400 | 413 | 415 }> {
	const encoding = request.headers.get('content-encoding')?.trim().toLowerCase()
	if (encoding && encoding !== 'identity' && encoding !== 'gzip')
		return { error: 'Unsupported upload encoding.', status: 415 }
	let tooLarge = false
	try {
		let stream = request.body
		if (!stream) return { form: new FormData() }
		if (encoding === 'gzip') stream = stream.pipeThrough(new DecompressionStream('gzip'))
		let decodedBytes = 0
		stream = stream.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					decodedBytes += chunk.byteLength
					// Account for the multipart envelope while bounding expanded input before parsing.
					if (decodedBytes > limit + 64 * 1024) {
						tooLarge = true
						throw new Error('Decoded upload exceeds limit')
					}
					controller.enqueue(chunk)
				},
			})
		)
		const headers = new Headers(request.headers)
		headers.delete('content-encoding')
		headers.delete('content-length')
		if (/^multipart\/form-data\s*;/i.test(headers.get('content-type') ?? ''))
			stream = stream.pipeThrough(normalizeMultipartHeaders(headers.get('content-type')!))
		return {
			form: await new Request(request.url, { method: 'POST', headers, body: stream }).formData(),
		}
	} catch {
		return {
			error: tooLarge ? 'Files exceed the upload limit.' : 'Invalid upload form.',
			status: tooLarge ? 413 : 400,
		}
	}
}

/**
 * The presign list as JSON, plain or gzip (Studio's request builder can compress it). The
 * decoded body is capped, so a small compressed request cannot expand without bound.
 */
async function readJsonBody(
	request: Request,
	limit: number
): Promise<{ body: unknown } | { error: string; status: 400 | 413 | 415 }> {
	const encoding = request.headers.get('content-encoding')?.trim().toLowerCase()
	if (encoding && encoding !== 'identity' && encoding !== 'gzip')
		return { error: 'Unsupported request encoding.', status: 415 }
	let tooLarge = false
	try {
		let stream = request.body
		if (!stream) return { error: 'Invalid upload list.', status: 400 }
		if (encoding === 'gzip') stream = stream.pipeThrough(new DecompressionStream('gzip'))
		let decodedBytes = 0
		stream = stream.pipeThrough(
			new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					decodedBytes += chunk.byteLength
					if (decodedBytes > limit) {
						tooLarge = true
						throw new Error('Decoded request exceeds limit')
					}
					controller.enqueue(chunk)
				},
			})
		)
		return { body: JSON.parse(await new Response(stream).text()) }
	} catch {
		return tooLarge
			? { error: 'The upload list is too large.', status: 413 }
			: { error: 'Invalid upload list.', status: 400 }
	}
}

/** Plenty for thousands of `{ Hash, OwnershipProof }` entries. */
const MAX_PRESIGN_LIST_BYTES = 1024 * 1024

const app = new Hono<App>()
	.use(
		'*',
		// middleware
		(c, next) =>
			useWorkersLogger(c.env.NAME, {
				environment: c.env.ENVIRONMENT,
				release: c.env.SENTRY_RELEASE,
			})(c, next)
	)
	// The game posts here with no Origin at all, but the website does too — it uploads a
	// subroom's scene blob straight from the browser, the same way it calls `rooms` and
	// `accounts` directly. An `Authorization` header makes that a preflighted request, so
	// without this the OPTIONS gets a 404 and the upload never leaves the page.
	.use('*', withDefaultCors())

	.onError(withOnError())
	.notFound(withNotFound())

	.get(
		'/',
		describeRoute({
			tags: ['Meta'],
			summary: 'Health check',
			description: 'Plain-text liveness probe. No auth.',
			responses: { 200: text('Service is up (`hello, world!`)') },
		}),
		async (c) => {
			return c.text('hello, world!')
		}
	)

	// Rec Room Studio's source upload: every file of a project, one object each, named by its
	// hash. Studio access only (see hasStudioClaim) — without the gate any signed-in account
	// could fill `unityasset/` — and never for a caller a ban reaches.
	.post(
		'/upload/unityassets',
		describeRoute({
			tags: ['Upload'],
			summary: 'Upload Studio source files',
			security: AUTHED,
			description: [
				'Repeated multipart file parts, returned in request order with filename and SHA-256.',
				'Needs Studio access: a token carrying `betastudio`, which `auth` stamps for the',
				'account’s own role or a Discord role named in `STUDIO_ROLLOUT`. A caller a ban',
				'reaches (its own, or by evasion matching) is refused.',
			].join(' '),
			responses: {
				401: UNAUTHORIZED_RESPONSE,
				403: json(ErrorResponse, 'No Studio access, or a caller a ban reaches'),
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)
			if (!hasStudioClaim(await validateAndGetRoles(c.req.raw, secret))) {
				return c.json({ error: 'Studio access is required' }, 403)
			}
			if (await uploadBlocked(c, id)) return c.json({ error: 'Account is banned' }, 403)
			const limit = maxUploadBytes(c.env.MAX_UPLOAD_BYTES)
			const parsed = await readUploadForm(c.req.raw, limit)
			if ('error' in parsed) return c.json({ error: parsed.error }, parsed.status)
			const form = parsed.form
			const files = Array.from(form.values()).filter(
				(value): value is File => value instanceof File
			)
			if (files.length === 0) return c.json({ error: 'No source files supplied.' }, 400)
			if (files.reduce((size, file) => size + file.size, 0) > limit)
				return c.json({ error: 'Source files exceed the upload limit.' }, 413)
			const uploaded = []
			for (const file of files) {
				const bytes = await file.arrayBuffer()
				const hash = await crypto.subtle.digest('SHA-256', bytes)
				// The SDK's own content name (see sourceFileName): its source manifest
				// already contains this name before upload; random names cannot round-trip.
				const name = sourceFileName(new Uint8Array(hash))
				await c.env.CDN_ASSETS.put(`unityasset/${name}`, bytes, { sha256: hash })
				await trackUpload(c.env.DB, {
					key: `unityasset/${name}`,
					playerId: id,
					kind: 'unityasset',
					filename: file.name,
					contentType: file.type || 'application/octet-stream',
					size: bytes.byteLength,
				})
				uploaded.push({ Filename: name, Hash: btoa(String.fromCharCode(...new Uint8Array(hash))) })
			}
			return c.json(uploaded)
		}
	)
	// The direct alternative to the route above, used by the patched Studio SDK: one presigned
	// PUT per source file, so the files go Studio → R2 and never through this worker's request
	// and memory limits. Same names, same bucket, same login as `/upload/unityassets`.
	.post(
		'/upload/unityassets/presign',
		describeRoute({
			tags: ['Upload'],
			summary: 'Presign Studio source file uploads straight to R2',
			security: AUTHED,
			description: [
				'Takes the SDK’s `UploadFileResponseDTO` list (JSON, plain or `Content-Encoding: gzip`)',
				'for the files it is about to upload:',
				'`Hash` is each file’s base64 SHA-256 and `OwnershipProof` its length in bytes.',
				'Answers the same list in order with `Filename` (the content name the SDK’s',
				'manifest uses) and `OwnershipProof` set to a presigned `PUT` for',
				'`unityasset/<Filename>` in the CDN bucket. The signature binds the length and the',
				'`x-amz-checksum-sha256` header, so R2 stores exactly the declared bytes or nothing.',
				`URLs last ${SOURCE_UPLOAD_TTL_SECONDS} s. A file over`,
				'`MAX_SOURCE_UPLOAD_BYTES` (default 1 GiB) is 413; 503 until the operator configures',
				'the R2 credentials.',
			].join(' '),
			responses: {
				200: { description: 'One presigned upload per file, in request order' },
				400: json(ErrorResponse, 'A malformed file list'),
				401: UNAUTHORIZED_RESPONSE,
				403: json(ErrorResponse, 'No Studio access, or the account is banned'),
				413: json(ErrorResponse, 'A file over the size limit, or a list over 1 MiB'),
				415: json(ErrorResponse, 'A content encoding other than gzip'),
				503: json(ErrorResponse, 'The R2 credentials are not configured'),
			},
		}),
		async (c) => {
			// The same gates as the multipart route: these URLs write into the same bucket.
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)
			if (!hasStudioClaim(await validateAndGetRoles(c.req.raw, secret))) {
				return c.json({ error: 'Studio access is required' }, 403)
			}
			if (await uploadBlocked(c, id)) return c.json({ error: 'Account is banned' }, 403)
			const read = await readJsonBody(c.req.raw, MAX_PRESIGN_LIST_BYTES)
			if ('error' in read) return c.json({ error: read.error }, read.status)
			const planned = planSourceUploads(
				read.body,
				maxSourceFileBytes(c.env.MAX_SOURCE_UPLOAD_BYTES)
			)
			if ('error' in planned) return c.json({ error: planned.error }, planned.status)
			const config = await r2UploadConfig(c.env)
			if (config === null)
				return c.json({ error: 'Direct source uploads are not set up on this server.' }, 503)
			const answers = []
			for (const plan of planned.plans) {
				answers.push({
					Filename: plan.name,
					Hash: plan.hash,
					OwnershipProof: await presignSourceUpload(config, plan),
				})
			}
			logger.info('studio source uploads presigned', { accountId: id, files: answers.length })
			return c.json(answers)
		}
	)
	// A presigned PUT for a developer video: the browser uploads to the CDN bucket directly (the
	// file never crosses a Worker) and `cdn` serves it at /video/<name>. Developer-only because
	// the object is public the moment it lands.
	.post(
		'/upload/video',
		describeRoute({
			tags: ['Upload'],
			summary: 'Get a presigned upload for a developer video',
			security: AUTHED,
			description: [
				'Developer-only. Takes `{ filename }` and returns a short-lived presigned `PUT` URL for',
				'the CDN R2 bucket, the `key` it lands under (`video/<name>-<id>.<ext>`, served by the',
				'`cdn` worker at `/video/<name>`) and the `Content-Type` the `PUT` must send. The file',
				'itself goes browser → R2, never through this worker. `.mp4`, `.m4v`, `.webm` and `.mov`',
				'are accepted. 503 until the operator configures the R2 credentials. Each issued URL is',
				'recorded on the `file` table against the caller; follow the `PUT` with',
				'`POST /upload/video/complete` so the row learns the file landed and how big it is.',
			].join(' '),
			requestBody: jsonBody(VideoUploadRequest, 'The name of the file about to be uploaded'),
			responses: {
				200: json(VideoUploadResponse, 'The presigned upload'),
				400: json(ErrorResponse, 'A filename that is not an accepted video type'),
				401: UNAUTHORIZED_RESPONSE,
				403: json(ErrorResponse, 'A valid token without the `developer` role'),
				503: json(ErrorResponse, 'The R2 credentials are not configured'),
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)
			const roles = await validateAndGetRoles(c.req.raw, secret)
			if (!(await can(roles, PERMISSIONS.VIDEO_UPLOAD))) return c.json({ error: 'Forbidden' }, 403)

			const body = (await c.req.json().catch(() => ({}))) as { filename?: unknown }
			const filename = typeof body.filename === 'string' ? body.filename.trim() : ''
			const plan = planVideoUpload(filename)
			if (plan === null) {
				return c.json({ error: 'Choose an .mp4, .m4v, .webm or .mov video' }, 400)
			}
			const config = await r2UploadConfig(c.env)
			if (config === null) {
				return c.json({ error: 'Video uploads are not set up on this server' }, 503)
			}

			const uploadUrl = await presignVideoUpload(config, plan)
			// The record of who uploaded this. Written before the URL is handed over, and a
			// failure here fails the request: an upload nobody can be held to is not issued.
			await recordFile(c.env.DB, {
				key: plan.key,
				playerId: id,
				kind: MANAGED_FILE_KIND,
				filename,
				contentType: plan.contentType,
			})
			logger.info('developer issued a video upload url', { accountId: id, key: plan.key })
			return c.json({
				uploadUrl,
				key: plan.key,
				contentType: plan.contentType,
				expiresIn: VIDEO_UPLOAD_TTL_SECONDS,
			})
		}
	)
	// The other half of the video upload's record. The file went browser → R2, so nothing here
	// saw it arrive: the page says "done", and the bucket — not the page — says how big it is.
	.post(
		'/upload/video/complete',
		describeRoute({
			tags: ['Upload'],
			summary: 'Confirm a developer video upload',
			security: AUTHED,
			description: [
				'Developer-only. Takes the `{ key }` that `POST /upload/video` issued to this caller,',
				'once the `PUT` has succeeded, and stamps its `file` row with the upload time and the',
				'object’s size as the bucket reports it. Repeatable. 404 for a key this caller was',
				'never issued, or one nothing has been uploaded under yet.',
			].join(' '),
			requestBody: jsonBody(VideoUploadCompleteRequest, 'The key of the finished upload'),
			responses: {
				200: json(VideoUploadCompleteResponse, 'The confirmed upload'),
				401: UNAUTHORIZED_RESPONSE,
				403: json(ErrorResponse, 'A valid token without the `developer` role'),
				404: json(ErrorResponse, 'Not a key issued to this caller, or nothing uploaded yet'),
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)
			const roles = await validateAndGetRoles(c.req.raw, secret)
			if (!(await can(roles, PERMISSIONS.VIDEO_UPLOAD))) return c.json({ error: 'Forbidden' }, 403)

			const body = (await c.req.json().catch(() => ({}))) as { key?: unknown }
			const key = typeof body.key === 'string' ? body.key : ''
			// The row comes first, so this only ever looks in the bucket for a key the caller
			// was issued — never an arbitrary one.
			if (key === '' || (await getFileForPlayer(c.env.DB, key, id)) === null) {
				return c.json({ error: 'No upload was issued to you under that key' }, 404)
			}
			const object = await c.env.CDN_ASSETS.head(key)
			if (object === null) {
				return c.json({ error: 'Nothing has been uploaded under that key yet' }, 404)
			}
			await markFileUploaded(c.env.DB, key, id, object.size)
			logger.info('developer video upload landed', { accountId: id, key, size: object.size })
			return c.json({ key, size: object.size })
		}
	)
	// A staffer's own one-off uploads (the `file` table's `video` rows): what they put in the
	// bucket, so they can find a link again or take a file down. Own files only — the row's
	// `player_id` is the gate on every read and on the delete. The table also holds every game
	// upload, which are not listed or deletable here: see MANAGED_FILE_KIND.
	.get(
		'/files',
		describeRoute({
			tags: ['Files'],
			summary: 'List the caller’s uploaded files',
			security: AUTHED,
			description: [
				'Developer-only. The caller’s own videos that are in the bucket, newest first. An',
				'upload that was issued but never confirmed is looked up in the bucket here: found, it',
				'is confirmed and listed; not found, it is left out (nothing was uploaded).',
			].join(' '),
			responses: {
				200: json(FileListResponse, 'The caller’s files'),
				401: UNAUTHORIZED_RESPONSE,
				403: json(ErrorResponse, 'A valid token without the `developer` role'),
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)
			const roles = await validateAndGetRoles(c.req.raw, secret)
			if (!(await can(roles, PERMISSIONS.VIDEO_UPLOAD))) return c.json({ error: 'Forbidden' }, 403)

			const rows = await listFilesForPlayer(c.env.DB, id, MANAGED_FILE_KIND)
			// A row with no size was never confirmed: the page closed before it could report
			// back, or the upload never happened. The bucket knows which — and a file that IS
			// there must be listed, or its uploader could never delete it.
			const files = await Promise.all(
				rows.map(async (row) => {
					let size = row.size
					if (size === null) {
						const object = await c.env.CDN_ASSETS.head(row.key)
						if (object === null) return null
						await markFileUploaded(c.env.DB, row.key, id, object.size)
						size = object.size
					}
					return {
						id: row.file_id,
						key: row.key,
						kind: row.kind,
						filename: row.filename,
						contentType: row.content_type,
						size,
						createdAt: row.created_at,
					}
				})
			)
			return c.json({ files: files.filter((file) => file !== null) })
		}
	)
	.delete(
		'/files/:id',
		describeRoute({
			tags: ['Files'],
			summary: 'Delete one of the caller’s uploaded files',
			security: AUTHED,
			description: [
				'Developer-only. Removes the object from the bucket and marks the file deleted; the',
				'row is kept as the record of who uploaded it. 404 for a file that is not the',
				'caller’s, or is already deleted. A copy the CDN or a browser already cached can',
				'outlive the object.',
			].join(' '),
			responses: {
				200: json(FileDeleteResponse, 'The file was deleted'),
				401: UNAUTHORIZED_RESPONSE,
				403: json(ErrorResponse, 'A valid token without the `developer` role'),
				404: json(ErrorResponse, 'Not one of the caller’s files'),
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)
			const roles = await validateAndGetRoles(c.req.raw, secret)
			if (!(await can(roles, PERMISSIONS.VIDEO_UPLOAD))) return c.json({ error: 'Forbidden' }, 403)

			const fileId = Number(c.req.param('id'))
			const file = Number.isSafeInteger(fileId)
				? await getFileByIdForPlayer(c.env.DB, fileId, id, MANAGED_FILE_KIND)
				: null
			if (file === null) return c.json({ error: 'That is not one of your files' }, 404)

			// Object first, then the row: see markFileDeleted.
			await c.env.CDN_ASSETS.delete(file.key)
			await markFileDeleted(c.env.DB, file.file_id)
			logger.info('developer deleted an uploaded file', { accountId: id, key: file.key })
			return c.json({ success: true })
		}
	)
	.post(
		'/upload',
		describeRoute({
			tags: ['Upload'],
			summary: 'Upload a file',
			description: [
				'Stores the posted file in the shared CDN R2 bucket under',
				'`<type-subfolder>/<upload-date>/<random-name>` and returns the',
				'`<upload-date>/<random-name>` part the client references it by (the same name the',
				'`cdn` worker serves back). The subfolder comes from `FileType`; RoomSave (1) lands',
				'under `room/` so the cdn worker’s `GET /room/:dataBlob` finds it. RoomSave (1), Holotar',
				'(2), Invention (5) and RoomMetadata (6) carry an extension (`.room`, `.htr`, `.inv`,',
				'`.meta`) on',
				'both the key and the returned name. An Image (3) is',
				'identified by its bytes — it must be a PNG, JPEG, GIF, WebP or BMP, and is stored under',
				'that content-type rather than the part’s claimed one — because the `img` worker serves',
				'it back under the stored type; anything else is refused with a 400, and one larger than',
				'`MAX_API_UPLOAD_BYTES` (the image limit `api` shares) with a 413. An account a ban',
				'reaches (its own, or by evasion matching) is refused every upload with a 403. Auth-gated —',
				'any valid account token is allowed, except that the Studio types (RoomUnityAsset 9,',
				'UnityAsset 10, Avatar 13, AvatarUnityAsset 14) need a token carrying `betastudio`; staff',
				'(developer/moderator) skip the size limit. A post with no binary part but',
				'an explicit `imageName` / `filename` / `name` just echoes that name back. Mirrors',
				'the reference server’s `Upload`. Each stored file is recorded on the `file` table',
				'against the caller.',
			].join(' '),
			security: AUTHED,
			requestBody: UPLOAD_REQUEST_BODY,
			responses: {
				200: json(UploadResponse, 'The stored (or echoed) file name'),
				400: json(
					ErrorResponse,
					'Unknown/missing FileType, an Image (3) that is not an image, or neither a file nor a name'
				),
				401: UNAUTHORIZED_RESPONSE,
				403: json(
					ErrorResponse,
					'A caller a ban reaches, or a Studio type from a caller without Studio access'
				),
				413: json(
					ErrorResponse,
					'The binary file exceeds the configured upload limit, or an Image (3) the image limit (staff are exempt)'
				),
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return c.body(null, 401)

			if (await uploadBlocked(c, id)) return c.json({ error: 'Account is banned' }, 403)

			const roles = await validateAndGetRoles(c.req.raw, secret)
			// Staff uploads skip the size limit: they load first-party content by hand that
			// can outgrow it.
			const isStaff = hasStaffRole(roles)
			const limit = maxUploadBytes(c.env.MAX_UPLOAD_BYTES)
			const parsed = await readUploadForm(c.req.raw, isStaff ? Number.MAX_SAFE_INTEGER : limit)
			if ('error' in parsed) return c.json({ error: parsed.error }, parsed.status)
			const body = Object.fromEntries(parsed.form.entries())

			// The binary part is identified by being a file (filename/content-type),
			// not by its field name — matching the reference's part detection.
			const file = Object.values(body).find((v): v is File => v instanceof File)

			if (file) {
				if (!isStaff && file.size > limit) {
					return c.json({ error: `file exceeds the ${limit}-byte upload limit` }, 413)
				}

				const fileType = textField(body, 'filetype') ?? '0'
				const subfolder = subfolderForFileType(fileType)
				if (subfolder === undefined) {
					// makeUploadName == "" → no destination for an unknown/missing type.
					return c.json({ error: 'missing or unknown FileType' }, 400)
				}
				// The same gate as `POST /upload/unityassets`: a Studio manifest or source file
				// posted here lands in the same folders.
				if (STUDIO_SUBFOLDERS.has(subfolder) && !hasStudioClaim(roles)) {
					return c.json({ error: 'Studio access is required' }, 403)
				}
				// Folder each upload under its date (e.g. `room/2026-02-03/<uuid>`) so the
				// bucket stays browsable. The date is part of the returned name, so the key
				// the `cdn` worker reads back (`<subfolder>/<name>`) still round-trips — as
				// does the extension, which is why it goes on the key, not just the name.
				const datePrefix = new Date().toISOString().slice(0, 10)
				const filename = `${datePrefix}/${crypto.randomUUID()}${extensionForFileType(fileType)}`
				const bytes = await file.arrayBuffer()
				// An image is served back by the `img` worker under the stored content-type, so
				// the type comes from the bytes, not the part's claim — and a body that is not
				// an image is refused rather than stored as a document on the image origin.
				let contentType = file.type || 'application/octet-stream'
				if (subfolder === 'image') {
					const imageLimit = maxImageUploadBytes(c.env.MAX_API_UPLOAD_BYTES, limit)
					if (!isStaff && file.size > imageLimit) {
						return c.json({ error: `image exceeds the ${imageLimit}-byte upload limit` }, 413)
					}
					const image = sniffImage(new Uint8Array(bytes))
					if (!image) {
						return c.json({ error: `file is not a ${SNIFFED_IMAGE_FORMATS} image` }, 400)
					}
					contentType = image.contentType
				}
				await c.env.CDN_ASSETS.put(`${subfolder}/${filename}`, bytes, {
					customMetadata: { ownerId: String(id) },
					httpMetadata: { contentType },
					// Record the SHA-256 on the object. R2 stores an md5 on its own, but the
					// hashes the client is served (an invention's `BlobHash`) are SHA-256, and
					// only a checksum given at put time is readable later — this lets the `api`
					// worker answer one from a HEAD instead of downloading the blob to digest it.
					sha256: await crypto.subtle.digest('SHA-256', bytes),
				})
				await trackUpload(c.env.DB, {
					key: `${subfolder}/${filename}`,
					playerId: id,
					kind: subfolder,
					filename: file.name,
					contentType,
					size: bytes.byteLength,
				})
				// A proof that THIS account uploaded THIS file. The client round-trips it into a
				// room save, where the `rooms` worker verifies it so a scraped key cannot be
				// claimed under another account. Bound to `filename` (what the client sends back),
				// not the subfoldered R2 key.
				const ownershipProof = await signOwnershipProof(secret, filename, id)
				if (c.req.header('user-agent')?.startsWith('RRStudio')) {
					const hash = await crypto.subtle.digest('SHA-256', bytes)
					return c.json({
						Filename: filename,
						Hash: btoa(String.fromCharCode(...new Uint8Array(hash))),
						OwnershipProof: ownershipProof,
					})
				}
				return c.json({ filename, OwnershipProof: ownershipProof })
			}

			// No binary — accept an explicit name and echo it straight back.
			const explicitName = textField(body, 'imagename', 'filename', 'name')
			if (explicitName) return c.json({ filename: explicitName })

			return c.json({ error: 'missing filename or valid upload data' }, 400)
		}
	)

// The generated spec. Documentation only — no request is validated against it (see
// openapi.ts). `hide: true` keeps this route out of its own output.
app.get(
	'/openapi.json',
	describeRoute({ hide: true }),
	withCleanSpec(
		openAPIRouteHandler(app, {
			documentation: {
				info: {
					title: 'recflare storage',
					version: '1.0.0',
					description: [
						'File uploads for recflare, a private-server reimplementation of the Rec Room',
						'backend. The client posts room saves, holotars, images, videos, inventions and',
						'room metadata here; each lands in the shared CDN R2 bucket under a folder chosen',
						'by its `FileType`, and the `cdn` worker serves them back from the same bucket.',
					].join('\n'),
				},
				servers: [{ url: 'https://storage.recflare.net', description: 'Production' }],
				components: {
					securitySchemes: {
						bearerAuth: {
							type: 'http',
							scheme: 'bearer',
							bearerFormat: 'JWT',
							description: 'An `access_token` from the auth worker’s `POST /connect/token`.',
						},
					},
				},
			},
		})
	)
)

export default withDatabase<Env>(app)
