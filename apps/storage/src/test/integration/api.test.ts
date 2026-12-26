import { adminSecretsStore, env, SELF } from 'cloudflare:test'
import { beforeAll, expect, it } from 'vitest'

import { ACCOUNT_IP_SCHEMA_DDL, FILE_SCHEMA_DDL } from '@repo/domain'
import { SCHEMA_DDL as ACCOUNT_SCHEMA_DDL } from '@repo/domain/src/accounts-db'

import { SCHEMA_DDL as REPORTS_SCHEMA_DDL } from '../../../../api/src/reports-db'
import { PLATFORM_SCHEMA_DDL } from '../../../../auth/src/platform-db'

import type { Env } from '../../context'

declare module 'cloudflare:test' {
	interface ProvidedEnv extends Env {}
}

const ORIGIN = 'https://example.com'

/** The PNG signature — what an Image (FileType 3) upload must at least begin with. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

beforeAll(async () => {
	// Seed the shared JWT signing key into the local Secrets Store so .get() resolves.
	await adminSecretsStore(env.JWT_SECRET).create('test-signing-key')
	// The `file` table every upload records to (this worker's own migration).
	for (const ddl of FILE_SCHEMA_DDL) await env.DB.prepare(ddl).run()
	// What an Image upload reads to resolve a ban: the `report` table (the `api` worker's)
	// and the account, address-history and platform tables its evasion arms join (`auth`'s).
	for (const ddl of [
		...REPORTS_SCHEMA_DDL,
		...ACCOUNT_SCHEMA_DDL,
		...ACCOUNT_IP_SCHEMA_DDL,
		...PLATFORM_SCHEMA_DDL,
	]) {
		await env.DB.prepare(ddl).run()
	}
})

// Mint a token the way the `auth` worker does, signing with the shared test key seeded into the JWT_SECRET store, so the
// storage worker's validation accepts it.
const TEST_SECRET = 'test-signing-key'

it('stores avatar source and baked uploads with immutable account ownership metadata', async () => {
	for (const [type, prefix] of [
		[13, 'avatar'],
		[14, 'avatarunityasset'],
	] as const) {
		const form = new FormData()
		form.set('fileType', String(type))
		form.set('file', new File(['avatar source'], 'source.bin'))
		const r = await SELF.fetch(ORIGIN + '/upload', {
			method: 'POST',
			headers: { ...(await bearer('42', ['betastudio'])), 'User-Agent': 'RRStudio' },
			body: form,
		})
		expect(r.status).toBe(200)
		const body = await r.json<{ Filename: string; Hash: string }>()
		expect(body.Hash).toBeTruthy()
		const object = await env.CDN_ASSETS.head(prefix + '/' + body.Filename)
		expect(object?.customMetadata?.ownerId).toBe('42')
	}
})

function b64url(input: ArrayBuffer | string): string {
	const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function bearer(sub = '42', role: string[] = []): Promise<Record<string, string>> {
	const now = Math.floor(Date.now() / 1000)
	const signingInput = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(
		JSON.stringify({ sub, role, exp: now + 3600 })
	)}`
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(TEST_SECRET),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	)
	const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput))
	return { Authorization: `Bearer ${signingInput}.${b64url(sig)}` }
}

/** Build the client's multipart upload body: FileType + File. */
function uploadForm(fileType: string, bytes: Uint8Array): FormData {
	const form = new FormData()
	form.set('FileType', fileType)
	form.set('File', new File([bytes], 'file.bin', { type: 'application/octet-stream' }))
	return form
}

it('response with hello world', async () => {
	const res = await SELF.fetch(ORIGIN)
	expect(res.status).toBe(200)
	expect(await res.text()).toMatchInlineSnapshot(`"hello, world!"`)
})

it('POST /upload 401s without a token', async () => {
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		body: uploadForm('6', new Uint8Array([1])),
	})
	expect(res.status).toBe(401)
})

it('POST /upload stores a RoomMetadata (FileType 6) file under room/ and returns its name', async () => {
	// Mirrors the client's multipart upload: FileType=6, File=<binary>.
	const bytes = new Uint8Array([0x10, 0x02, 0x1a, 0x00])
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: uploadForm('6', bytes),
	})
	expect(res.status).toBe(200)
	const { filename } = (await res.json()) as { filename: string }
	expect(filename).toMatch(
		/^\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.meta$/
	)

	// The bytes are persisted in the shared CDN bucket under `room/`, the same folder as a
	// scene blob: the client downloads the room's `DataBlob` from the cdn's `/room/<name>`.
	const stored = await env.CDN_ASSETS.get(`room/${filename}`)
	expect(stored).not.toBeNull()
	expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(bytes)
})

it('POST /upload returns an OwnershipProof the rooms worker can verify', async () => {
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer('42'),
		body: uploadForm('6', new Uint8Array([0x10, 0x02, 0x1a, 0x00])),
	})
	expect(res.status).toBe(200)
	const { filename, OwnershipProof } = (await res.json()) as {
		filename: string
		OwnershipProof: string
	}
	// The proof the `rooms` save recomputes: base64 HMAC-SHA256 of `<filename>:<accountId>`.
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(TEST_SECRET),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	)
	const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${filename}:42`))
	expect(OwnershipProof).toBe(btoa(String.fromCharCode(...new Uint8Array(sig))))
})

it('POST /upload folders each FileType under its own subfolder', async () => {
	const headers = await bearer()
	const cases: Array<[string, string]> = [
		// RoomSave lands under `room/` so the cdn worker's /room/:dataBlob serves it.
		['1', 'room'],
		['3', 'image'],
		['5', 'invention'],
	]
	for (const [fileType, subfolder] of cases) {
		const res = await SELF.fetch(`${ORIGIN}/upload`, {
			method: 'POST',
			headers,
			// An image has to look like one; the other types take any bytes.
			body: uploadForm(fileType, subfolder === 'image' ? PNG_BYTES : new Uint8Array([1, 2, 3])),
		})
		expect(res.status).toBe(200)
		const { filename } = (await res.json()) as { filename: string }
		expect(await env.CDN_ASSETS.get(`${subfolder}/${filename}`)).not.toBeNull()
	}
})

it('POST /upload names an Invention (FileType 5) upload with the .inv extension', async () => {
	// The client expects the `.inv` extension on the BlobName it later reads back from
	// the api worker, so the extension has to be on the stored key too — otherwise the
	// cdn worker would have nothing to serve at that name.
	const bytes = new Uint8Array([0x49, 0x4e, 0x56])
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: uploadForm('5', bytes),
	})
	expect(res.status).toBe(200)
	const { filename } = (await res.json()) as { filename: string }
	expect(filename).toMatch(/^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.inv$/)

	const stored = await env.CDN_ASSETS.get(`invention/${filename}`)
	expect(stored).not.toBeNull()
	expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(bytes)
})

it('POST /upload names a RoomSave (FileType 1) upload with the .room extension', async () => {
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: uploadForm('1', new Uint8Array([1, 2, 3])),
	})
	expect(res.status).toBe(200)
	const { filename } = (await res.json()) as { filename: string }
	expect(filename).toMatch(/^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.room$/)
	expect(await env.CDN_ASSETS.get(`room/${filename}`)).not.toBeNull()
})

it('POST /upload names a Holotar (FileType 2) upload with the .htr extension', async () => {
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: uploadForm('2', new Uint8Array([1, 2, 3])),
	})
	expect(res.status).toBe(200)
	const { filename } = (await res.json()) as { filename: string }
	expect(filename).toMatch(/^\d{4}-\d{2}-\d{2}\/[0-9a-f-]{36}\.htr$/)
	expect(await env.CDN_ASSETS.get(`data/${filename}`)).not.toBeNull()
})

it('POST /upload 400s for a binary with an unknown/missing FileType', async () => {
	// Unknown type (999) and the Unknown enum value (0) have no destination → 400.
	for (const fileType of ['999', '0']) {
		const res = await SELF.fetch(`${ORIGIN}/upload`, {
			method: 'POST',
			headers: await bearer(),
			body: uploadForm(fileType, new Uint8Array([9])),
		})
		expect(res.status).toBe(400)
	}
})

it('POST /upload rejects a binary above the configured size limit without storing it', async () => {
	const original = env.MAX_UPLOAD_BYTES
	env.MAX_UPLOAD_BYTES = '3'
	try {
		const res = await SELF.fetch(`${ORIGIN}/upload`, {
			method: 'POST',
			headers: await bearer(),
			body: uploadForm('3', new Uint8Array([1, 2, 3, 4])),
		})
		expect(res.status).toBe(413)
		expect((await res.json()) as { error: string }).toEqual({
			error: 'file exceeds the 3-byte upload limit',
		})
	} finally {
		env.MAX_UPLOAD_BYTES = original
	}
})

it('POST /upload lets staff upload past the size limit', async () => {
	const original = env.MAX_UPLOAD_BYTES
	env.MAX_UPLOAD_BYTES = '3'
	try {
		for (const role of ['developer', 'moderator']) {
			const res = await SELF.fetch(`${ORIGIN}/upload`, {
				method: 'POST',
				headers: await bearer('42', ['gameClient', role]),
				body: uploadForm('3', PNG_BYTES),
			})
			expect(res.status).toBe(200)
			const { filename } = (await res.json()) as { filename: string }
			expect((await env.CDN_ASSETS.get(`image/${filename}`))?.size).toBe(PNG_BYTES.length)
		}
	} finally {
		env.MAX_UPLOAD_BYTES = original
	}
})

// An Image (3) is served back by the `img` worker under the stored content-type, so the
// type comes from the bytes rather than the part's claim, and a non-image is refused —
// otherwise an HTML body would be a page on the image origin.
it('POST /upload refuses an Image (FileType 3) whose bytes are not an image', async () => {
	const form = new FormData()
	form.set('FileType', '3')
	form.set('File', new File(['<script>alert(1)</script>'], 'photo.jpg', { type: 'image/jpeg' }))
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: form,
	})
	expect(res.status).toBe(400)
	expect(await res.json()).toEqual({ error: 'file is not a PNG or JPEG image' })
})

// A banned account still holds a token, so the upload has to refuse it here — every type, not
// only an Image: a room blob is as public on the CDN as a photo, whatever it claims to be.
it('POST /upload refuses every upload from a banned account', async () => {
	await env.DB.prepare(
		`INSERT INTO report (reporter_player_id, reported_player_id, created_at, banned)
		 VALUES (1, 7741, ?1, 1)`
	)
		.bind(new Date().toISOString())
		.run()
	const upload = async (sub: string, fileType: string) => {
		const form = new FormData()
		form.set('FileType', fileType)
		form.set('File', new File([PNG_BYTES], 'photo.png', { type: 'image/png' }))
		return SELF.fetch(`${ORIGIN}/upload`, {
			method: 'POST',
			headers: await bearer(sub),
			body: form,
		})
	}
	const objectsBefore = (await env.CDN_ASSETS.list({ prefix: 'image/' })).objects.length

	const refused = await upload('7741', '3')
	expect(refused.status).toBe(403)
	expect(await refused.json()).toEqual({ error: 'Account is banned' })
	expect((await env.CDN_ASSETS.list({ prefix: 'image/' })).objects.length).toBe(objectsBefore)

	// Its other types are refused too — RoomSave, Holotar, Invention, RoomMetadata — and so is
	// the name-only echo. Nothing lands in the bucket and nothing is filed.
	const stored = async () => (await env.CDN_ASSETS.list()).objects.length
	const filed = async () =>
		(await env.DB.prepare('SELECT COUNT(*) AS n FROM file WHERE player_id = 7741').first<{
			n: number
		}>())!.n
	const storedBefore = await stored()
	for (const fileType of ['1', '2', '5', '6']) {
		const res = await upload('7741', fileType)
		expect(res.status).toBe(403)
		expect(await res.json()).toEqual({ error: 'Account is banned' })
	}
	const echo = new FormData()
	echo.set('imageName', 'echo.png')
	expect(
		(
			await SELF.fetch(`${ORIGIN}/upload`, {
				method: 'POST',
				headers: await bearer('7741'),
				body: echo,
			})
		).status
	).toBe(403)
	expect(await stored()).toBe(storedBefore)
	expect(await filed()).toBe(0)

	// Holding Studio access does not get a banned account past it, on either Studio path.
	const studio = await bearer('7741', ['betastudio'])
	const source = new FormData()
	source.append('file', new File(['banned source'], 'a.txt'))
	const refusedSource = await SELF.fetch(`${ORIGIN}/upload/unityassets`, {
		method: 'POST',
		headers: studio,
		body: source,
	})
	expect(refusedSource.status).toBe(403)
	expect(await refusedSource.json()).toEqual({ error: 'Account is banned' })
	expect(
		(
			await SELF.fetch(`${ORIGIN}/upload`, {
				method: 'POST',
				headers: studio,
				body: uploadForm('9', new Uint8Array([1])),
			})
		).status
	).toBe(403)
	expect(await stored()).toBe(storedBefore)

	// Someone else's uploads still go through.
	expect((await upload('42', '3')).status).toBe(200)
	expect((await upload('42', '6')).status).toBe(200)
})

// Studio's folders take Studio's callers only: the `betastudio` claim `auth` stamps for the
// account's own role or a Discord role in STUDIO_ROLLOUT. Before this any signed-in account
// could write `unityasset/` — which is how a throwaway's probe file got there.
it('refuses Studio uploads from a caller without Studio access', async () => {
	const stored = async () =>
		(
			await Promise.all(
				['unityasset/', 'roomunityasset/', 'avatar/', 'avatarunityasset/'].map((prefix) =>
					env.CDN_ASSETS.list({ prefix })
				)
			)
		).reduce((n, list) => n + list.objects.length, 0)
	const before = await stored()
	const source = async (headers: Record<string, string>) => {
		const body = new FormData()
		body.append('file', new File(['RECFLARE_PROBE'], 'probe.assetbundle'))
		return SELF.fetch(`${ORIGIN}/upload/unityassets`, { method: 'POST', headers, body })
	}

	// No role at all, and a staff role: developer does not imply Studio access.
	for (const headers of [await bearer('7750'), await bearer('7751', ['developer'])]) {
		const res = await source(headers)
		expect(res.status).toBe(403)
		expect(await res.json()).toEqual({ error: 'Studio access is required' })
		for (const fileType of ['9', '10', '13', '14']) {
			const typed = await SELF.fetch(`${ORIGIN}/upload`, {
				method: 'POST',
				headers,
				body: uploadForm(fileType, new Uint8Array([1, 2, 3])),
			})
			expect(typed.status).toBe(403)
			expect(await typed.json()).toEqual({ error: 'Studio access is required' })
		}
		// The game's own types are untouched by the gate.
		expect(
			(
				await SELF.fetch(`${ORIGIN}/upload`, {
					method: 'POST',
					headers,
					body: uploadForm('6', new Uint8Array([1])),
				})
			).status
		).toBe(200)
	}
	expect(await stored()).toBe(before)
	expect(
		await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM file WHERE player_id IN (7750, 7751) AND kind <> 'room'`
		).first()
	).toEqual({ n: 0 })

	// With the claim, all of them go through.
	const studio = await bearer('7752', ['betastudio'])
	expect((await source(studio)).status).toBe(200)
	for (const fileType of ['9', '10', '13', '14']) {
		expect(
			(
				await SELF.fetch(`${ORIGIN}/upload`, {
					method: 'POST',
					headers: studio,
					body: uploadForm(fileType, new Uint8Array([1, 2, 3])),
				})
			).status
		).toBe(200)
	}
})

// The same reach matchmake gives a ban: an account sharing an address with a banned one is
// refused too, unless the operator has turned that arm off.
it('POST /upload refuses an upload from an account evasion matching links to a ban', async () => {
	for (const accountId of [7742, 7743]) {
		await env.DB.prepare('INSERT INTO account (data) VALUES (?1)')
			.bind(JSON.stringify({ accountId, username: `Evader${accountId}`, signupIp: '203.0.113.77' }))
			.run()
	}
	await env.DB.prepare(
		`INSERT INTO report (reporter_player_id, reported_player_id, created_at, banned)
		 VALUES (1, 7742, ?1, 1)`
	)
		.bind(new Date().toISOString())
		.run()
	const upload = async () => {
		const form = new FormData()
		form.set('FileType', '3')
		form.set('File', new File([PNG_BYTES], 'photo.png', { type: 'image/png' }))
		return SELF.fetch(`${ORIGIN}/upload`, {
			method: 'POST',
			headers: await bearer('7743'),
			body: form,
		})
	}

	expect((await upload()).status).toBe(403)

	const original = env.BAN_EVASION_MATCH
	try {
		env.BAN_EVASION_MATCH = 'off'
		expect((await upload()).status).toBe(200)
	} finally {
		env.BAN_EVASION_MATCH = original
	}
})

// The website's picture upload obeys the image knob `api` shares, not the far larger general
// limit that exists for room saves.
it('POST /upload holds an Image (FileType 3) to MAX_API_UPLOAD_BYTES', async () => {
	const big = new Uint8Array(64)
	big.set(PNG_BYTES)
	const upload = async (fileType: string, bytes: Uint8Array, headers: Record<string, string>) =>
		SELF.fetch(`${ORIGIN}/upload`, { method: 'POST', headers, body: uploadForm(fileType, bytes) })
	const player = await bearer()
	const original = env.MAX_API_UPLOAD_BYTES
	try {
		env.MAX_API_UPLOAD_BYTES = '16'
		const objectsBefore = (await env.CDN_ASSETS.list({ prefix: 'image/' })).objects.length
		const refused = await upload('3', big, player)
		expect(refused.status).toBe(413)
		expect(await refused.json()).toEqual({ error: 'image exceeds the 16-byte upload limit' })
		expect((await env.CDN_ASSETS.list({ prefix: 'image/' })).objects.length).toBe(objectsBefore)

		// At the limit it is stored; other types answer to the general limit only; staff are
		// exempt, as they are from that one.
		expect((await upload('3', PNG_BYTES, player)).status).toBe(200)
		expect((await upload('1', big, player)).status).toBe(200)
		expect((await upload('3', big, await bearer('90', ['moderator']))).status).toBe(200)

		// It can lower the ceiling for an image, never raise it past the general one.
		const general = env.MAX_UPLOAD_BYTES
		try {
			env.MAX_UPLOAD_BYTES = '32'
			env.MAX_API_UPLOAD_BYTES = '1000'
			expect((await upload('3', big, player)).status).toBe(413)
		} finally {
			if (general === undefined) delete env.MAX_UPLOAD_BYTES
			else env.MAX_UPLOAD_BYTES = general
		}

		// Unset or invalid, the general limit stands.
		for (const value of [undefined, '0', 'nonsense']) {
			if (value === undefined) delete env.MAX_API_UPLOAD_BYTES
			else env.MAX_API_UPLOAD_BYTES = value
			expect((await upload('3', big, player)).status).toBe(200)
		}
	} finally {
		if (original === undefined) delete env.MAX_API_UPLOAD_BYTES
		else env.MAX_API_UPLOAD_BYTES = original
	}
})

it('POST /upload stores an Image (FileType 3) under the type its bytes say, not the claim', async () => {
	const form = new FormData()
	form.set('FileType', '3')
	form.set('File', new File([PNG_BYTES], 'photo.html', { type: 'text/html' }))
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: form,
	})
	expect(res.status).toBe(200)
	const { filename } = (await res.json()) as { filename: string }
	const stored = await env.CDN_ASSETS.get(`image/${filename}`)
	expect(stored?.httpMetadata?.contentType).toBe('image/png')

	// Other types keep the claimed content-type: they are not served as images.
	const blob = new FormData()
	blob.set('FileType', '2')
	blob.set(
		'File',
		new File([new Uint8Array([1, 2, 3])], 'file.bin', { type: 'application/octet-stream' })
	)
	const other = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: blob,
	})
	expect(other.status).toBe(200)
})

it('POST /upload echoes an explicit name when no binary is posted', async () => {
	const form = new FormData()
	form.set('FileType', '3')
	form.set('imageName', 'existing-image-key.png')
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: form,
	})
	expect(res.status).toBe(200)
	expect((await res.json()) as { filename: string }).toEqual({
		filename: 'existing-image-key.png',
	})
})

it('POST /upload 400s when there is neither a file nor a name', async () => {
	const form = new FormData()
	form.set('FileType', '6')
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'POST',
		headers: await bearer(),
		body: form,
	})
	expect(res.status).toBe(400)
})

it('answers the CORS preflight the website’s upload needs', async () => {
	// The room management page uploads a subroom's scene blob straight from the browser.
	// The bearer token makes that a preflighted request, so a missing OPTIONS handler
	// stops the upload before any of the tests above are even reached.
	const res = await SELF.fetch(`${ORIGIN}/upload`, {
		method: 'OPTIONS',
		headers: {
			Origin: 'https://www.example.com',
			'Access-Control-Request-Method': 'POST',
			'Access-Control-Request-Headers': 'authorization',
		},
	})
	expect(res.status).toBe(204)
	expect(res.headers.get('access-control-allow-origin')).toBe('*')
	expect(res.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('authorization')
})

// The form POSTs JSON with a bearer token, so the browser preflights it asking for BOTH headers —
// and a missing one stops the request before the route runs. The same middleware covers every
// route here; this pins it for the one that sends `Content-Type: application/json`.
it('answers the CORS preflight the website’s video upload form needs', async () => {
	const res = await SELF.fetch(`${ORIGIN}/upload/video`, {
		method: 'OPTIONS',
		headers: {
			Origin: 'https://www.example.com',
			'Access-Control-Request-Method': 'POST',
			'Access-Control-Request-Headers': 'authorization,content-type',
		},
	})
	expect(res.status).toBe(204)
	expect(res.headers.get('access-control-allow-origin')).toBe('*')
	const allowed = res.headers.get('access-control-allow-headers')?.toLowerCase() ?? ''
	expect(allowed).toContain('authorization')
	expect(allowed).toContain('content-type')
})

it('POST /upload/video answers with CORS headers so the page can read the signed URL', async () => {
	const res = await videoUpload({ filename: 'intro.mp4' }, await bearer('42', ['developer']))
	expect(res.headers.get('access-control-allow-origin')).toBe('*')
})

it('GET /openapi.json documents every route', async () => {
	const res = await SELF.fetch(`${ORIGIN}/openapi.json`)
	expect(res.status).toBe(200)
	const spec = (await res.json()) as {
		openapi: string
		paths: Record<string, Record<string, { summary?: string }>>
	}
	expect(spec.openapi).toMatch(/^3\.1/)

	// The spec route hides itself.
	expect(spec.paths['/openapi.json']).toBeUndefined()

	// Every route the worker serves is described. This is the drift guard: adding a
	// route without a describeRoute() block fails here rather than silently shipping
	// an incomplete spec.
	const documented = new Set(
		Object.entries(spec.paths).flatMap(([path, ops]) =>
			Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`)
		)
	)
	expect([...documented].sort()).toEqual([
		'DELETE /files/{id}',
		'GET /',
		'GET /files',
		'POST /upload',
		'POST /upload/unityassets',
		'POST /upload/unityassets/presign',
		'POST /upload/video',
		'POST /upload/video/complete',
	])

	// Every operation carries a summary — a path present but undescribed is not
	// documentation.
	for (const ops of Object.values(spec.paths)) {
		for (const op of Object.values(ops)) expect(op.summary).toBeTruthy()
	}

	// Every schema inlines: a `$ref` here would be a dangling reference (see openapi.ts).
	expect(JSON.stringify(spec).includes('"$ref"')).toBe(false)
})

it('uploads Studio source files in order with verified hashes and a manifest under its own prefix', async () => {
	const headers = { ...(await bearer('42', ['betastudio'])), 'User-Agent': 'RRStudio' }
	const body = new FormData()
	body.append('file', new File(['first'], 'a.txt'))
	body.append('file', new File(['second'], 'b.txt'))
	const res = await SELF.fetch(`${ORIGIN}/upload/unityassets`, { method: 'POST', headers, body })
	expect(res.status).toBe(200)
	const files = (await res.json()) as Array<{ Filename: string; Hash: string }>
	expect(files).toHaveLength(2)
	for (const [i, file] of files.entries()) {
		expect(file.Filename).toMatch(/^[0-9a-z]{40}$/)
		const stored = await env.CDN_ASSETS.get(`unityasset/${file.Filename}`)
		expect(await stored!.text()).toBe(i === 0 ? 'first' : 'second')
		const hash = await crypto.subtle.digest(
			'SHA-256',
			new TextEncoder().encode(i === 0 ? 'first' : 'second')
		)
		expect(file.Hash).toBe(btoa(String.fromCharCode(...new Uint8Array(hash))))
	}
	const manifest = new FormData()
	manifest.append('fileType', '9')
	manifest.append(
		'file',
		new File(['{"Version":3,"Files":[]}'], 'manifest.json', { type: 'application/json' })
	)
	const uploaded = await SELF.fetch(`${ORIGIN}/upload`, { method: 'POST', headers, body: manifest })
	expect(uploaded.status).toBe(200)
	const source = (await uploaded.json()) as { Filename: string; Hash: string }
	expect(source.Hash).toBeTruthy()
	expect(await (await env.CDN_ASSETS.get(`roomunityasset/${source.Filename}`))!.text()).toBe(
		'{"Version":3,"Files":[]}'
	)
	const unauthenticated = new FormData()
	unauthenticated.append('file', new File(['x'], 'x.txt'))
	expect(
		(await SELF.fetch(`${ORIGIN}/upload/unityassets`, { method: 'POST', body: unauthenticated }))
			.status
	).toBe(401)
})

it('accepts the Mono multipart wire format without changing binary file bytes', async () => {
	const boundary = 'mono-studio-boundary'
	const payload = new Uint8Array([0, 255, 128, 13, 10, 0, 200])
	const parts: Array<string | Uint8Array> = []
	for (let i = 0; i < 2; i++)
		parts.push(
			`--${boundary}\r\nContent-Type: application/octet-stream\r\nContent-Disposition: form-data; name=file; filename=file.bin; filename*=utf-8''file.bin\r\n\r\n`,
			payload,
			'\r\n'
		)
	parts.push(`--${boundary}--\r\n`)
	const body = await new Response(
		new Blob(parts).stream().pipeThrough(new CompressionStream('gzip'))
	).arrayBuffer()
	const result = await SELF.fetch(`${ORIGIN}/upload/unityassets`, {
		method: 'POST',
		headers: {
			...(await bearer('42', ['betastudio'])),
			'Content-Type': `multipart/form-data; boundary="${boundary}"`,
			'Content-Encoding': 'gzip',
		},
		body,
	})
	expect(result.status).toBe(200)
	const files = await result.json<Array<{ Filename: string }>>()
	expect(files).toHaveLength(2)
	expect(files[0].Filename).toBe(files[1].Filename)
	const saved = await env.CDN_ASSETS.get(`unityasset/${files[0].Filename}`)
	expect(new Uint8Array(await saved!.arrayBuffer())).toEqual(payload)
})

it('accepts Studio gzip multipart batches with stable content-addressed filenames', async () => {
	const body = new FormData()
	body.append('file', new File(['first'], 'file.bin'))
	body.append('file', new File(['second'], 'file.bin'))
	body.append('file', new File(['first'], 'file.bin'))
	const request = new Request(`${ORIGIN}/upload/unityassets`, { method: 'POST', body })
	const compressed = request.body!.pipeThrough(new CompressionStream('gzip'))
	const bytes = await new Response(compressed).arrayBuffer()
	const headers = {
		...(await bearer('42', ['betastudio'])),
		'User-Agent': 'RRStudio',
		'Content-Type': request.headers.get('content-type')!,
		'Content-Encoding': 'gzip',
	}
	const upload = async () => SELF.fetch(request.url, { method: 'POST', headers, body: bytes })
	const result = await upload()
	expect(result.status).toBe(200)
	const files = await result.json<Array<{ Filename: string; Hash: string }>>()
	expect(files).toHaveLength(3)
	expect(files.map((file) => file.Filename)).toEqual([
		'3jz19z865iu7adldcdxv6stlddxq0yp5qjvnon77',
		'4wk7uj0ueguhyik1bkmvgcl60upxvkg9wwjbdlrk',
		'3jz19z865iu7adldcdxv6stlddxq0yp5qjvnon77',
	])
	expect(files[0]).toEqual(files[2])
	expect(files[0]!.Filename).not.toBe(files[1]!.Filename)
	for (const [i, file] of files.entries()) {
		expect(await (await env.CDN_ASSETS.get(`unityasset/${file.Filename}`))!.text()).toBe(
			i === 1 ? 'second' : 'first'
		)
	}
	expect(await (await upload()).json()).toEqual(files)
	// The next SDK request compresses the source manifest through /upload too.
	const manifest = JSON.stringify({
		Version: 3,
		Files: files.map((file, i) => ({ n: file.Filename, p: `Assets/${i}.txt` })),
	})
	const manifestForm = new FormData()
	manifestForm.append('fileType', '9')
	manifestForm.append('file', new File([manifest], 'file.bin', { type: 'application/json' }))
	const manifestRequest = new Request(`${ORIGIN}/upload`, { method: 'POST', body: manifestForm })
	const manifestBytes = await new Response(
		manifestRequest.body!.pipeThrough(new CompressionStream('gzip'))
	).arrayBuffer()
	const saved = await SELF.fetch(manifestRequest.url, {
		method: 'POST',
		headers: { ...headers, 'Content-Type': manifestRequest.headers.get('content-type')! },
		body: manifestBytes,
	})
	expect(saved.status).toBe(200)
	const metadata = await saved.json<{ Filename: string }>()
	expect(await (await env.CDN_ASSETS.get(`roomunityasset/${metadata.Filename}`))!.text()).toBe(
		manifest
	)
})

it('rejects malformed and oversized compressed source uploads without an internal error', async () => {
	const headers = {
		...(await bearer('42', ['betastudio'])),
		'Content-Encoding': 'gzip',
		'Content-Type': 'multipart/form-data; boundary=test',
	}
	expect(
		(
			await SELF.fetch(`${ORIGIN}/upload/unityassets`, {
				method: 'POST',
				headers,
				body: 'invalid gzip',
			})
		).status
	).toBe(400)
	const original = env.MAX_UPLOAD_BYTES
	env.MAX_UPLOAD_BYTES = '16'
	try {
		const form = new FormData()
		form.append('file', new File([new Uint8Array(100_000)], 'large.bin'))
		const request = new Request(`${ORIGIN}/upload/unityassets`, { method: 'POST', body: form })
		const compressed = await new Response(
			request.body!.pipeThrough(new CompressionStream('gzip'))
		).arrayBuffer()
		expect(compressed.byteLength).toBeLessThan(1000)
		const response = await SELF.fetch(request.url, {
			method: 'POST',
			headers: { ...headers, 'Content-Type': request.headers.get('content-type')! },
			body: compressed,
		})
		expect(response.status).toBe(413)
	} finally {
		if (original === undefined) delete env.MAX_UPLOAD_BYTES
		else env.MAX_UPLOAD_BYTES = original
	}
})

// The developer video upload: storage only SIGNS a PUT for the CDN bucket (the file goes
// browser → R2), so what is pinned here is the gate, the closed state, and the shape of what is
// signed. vitest.config binds R2_ACCOUNT_ID; the S3 token halves come from the Secrets Store,
// which is NOT seeded until the last test below — so the first answers the unconfigured 503.
const videoUpload = async (body: unknown, headers: Record<string, string>) =>
	SELF.fetch(`${ORIGIN}/upload/video`, {
		method: 'POST',
		headers: { ...headers, 'content-type': 'application/json' },
		body: JSON.stringify(body),
	})

it('POST /upload/video 401s without a token, and 403s for anyone but a developer', async () => {
	expect((await SELF.fetch(`${ORIGIN}/upload/video`, { method: 'POST' })).status).toBe(401)
	const body = { filename: 'intro.mp4' }
	expect((await videoUpload(body, await bearer('42', []))).status).toBe(403)
	// Staff, but not a developer: the object is public the moment it lands.
	expect((await videoUpload(body, await bearer('42', ['moderator']))).status).toBe(403)
})

it('POST /upload/video 503s until the R2 credentials are set', async () => {
	const res = await videoUpload({ filename: 'intro.mp4' }, await bearer('42', ['developer']))
	expect(res.status).toBe(503)
	expect(await res.json()).toMatchObject({ error: expect.stringContaining('not set up') })
})

// Runs before the R2 credentials are seeded below, like the video case above.
it('POST /upload/unityassets/presign 503s until the R2 credentials are set', async () => {
	const res = await sourcePresign([{ Hash: b64(new Uint8Array(32)), OwnershipProof: '1' }], '42')
	expect(res.status).toBe(503)
})

it('POST /upload/video refuses a file that is not a video', async () => {
	const dev = await bearer('42', ['developer'])
	for (const filename of ['notes.txt', 'archive.mp4.zip', 'noextension', '', '.mp4x']) {
		expect((await videoUpload({ filename }, dev)).status, filename).toBe(400)
	}
	expect((await videoUpload({}, dev)).status).toBe(400)
})

it('POST /upload/video issues a presigned PUT pinned to the video content type', async () => {
	await adminSecretsStore(env.R2_ACCESS_KEY_ID).create('test-access-key')
	await adminSecretsStore(env.R2_SECRET_ACCESS_KEY).create('test-secret-key')
	const dev = await bearer('42', ['developer'])

	const res = await videoUpload({ filename: 'My Intro Clip!.MP4' }, dev)
	expect(res.status).toBe(200)
	const body = await res.json<{
		uploadUrl: string
		key: string
		contentType: string
		expiresIn: number
	}>()
	// Reduced to a safe name and given a random suffix, so a reused filename is a new object.
	expect(body.key).toMatch(/^video\/my-intro-clip-[0-9a-f]{8}\.mp4$/)
	expect(body.contentType).toBe('video/mp4')
	expect(body.expiresIn).toBe(900)

	const url = new URL(body.uploadUrl)
	expect(url.host).toBe('test-account.r2.cloudflarestorage.com')
	expect(url.pathname).toBe(`/recflare-cdn/${body.key}`)
	// Bound into the signature, so the browser has to send exactly this content type.
	expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe('content-type;host')
	expect(url.searchParams.get('X-Amz-Expires')).toBe('900')
	expect(url.searchParams.get('X-Amz-Credential')).toMatch(
		/^test-access-key\/\d{8}\/auto\/s3\/aws4_request$/
	)
	expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[0-9a-f]{64}$/)
	// The secret half never leaves the worker.
	expect(body.uploadUrl).not.toContain('test-secret-key')

	// The same filename twice is two keys.
	const again = await (
		await videoUpload({ filename: 'My Intro Clip!.MP4' }, dev)
	).json<{
		key: string
	}>()
	expect(again.key).not.toBe(body.key)
})

// Who uploaded the big files: every issued URL is a `file` row against the caller, and the
// row learns the size only when the uploader reports back and the bucket confirms it. Runs
// after the test above, which seeds the R2 credentials.
it('POST /upload/video records the upload, and /complete stamps it with the bucket’s size', async () => {
	const complete = async (body: unknown, headers: Record<string, string>) =>
		SELF.fetch(`${ORIGIN}/upload/video/complete`, {
			method: 'POST',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify(body),
		})
	const row = (key: string) =>
		env.DB.prepare('SELECT * FROM file WHERE key = ?1').bind(key).first<{
			player_id: number
			kind: string
			filename: string
			content_type: string
			size: number | null
			created_at: string
			uploaded_at: string | null
		}>()

	const dev = await bearer('77', ['developer'])
	const { key } = await (
		await videoUpload({ filename: 'Launch Trailer.webm' }, dev)
	).json<{ key: string }>()

	// Issued: filed against the caller under the name they gave it, with no size yet.
	expect(await row(key)).toMatchObject({
		player_id: 77,
		kind: 'video',
		filename: 'Launch Trailer.webm',
		content_type: 'video/webm',
		size: null,
		uploaded_at: null,
	})

	// Gated like the upload itself.
	expect((await complete({ key }, {})).status).toBe(401)
	expect((await complete({ key }, await bearer('77', ['moderator']))).status).toBe(403)
	// Nothing in the bucket yet, so there is nothing to confirm.
	expect((await complete({ key }, dev)).status).toBe(404)
	expect((await row(key))?.uploaded_at).toBeNull()

	// The browser's PUT, which goes to R2 and never through the worker.
	await env.CDN_ASSETS.put(key, new Uint8Array(1234))

	// Another developer cannot confirm (or probe) an upload that is not theirs.
	expect((await complete({ key }, await bearer('78', ['developer']))).status).toBe(404)
	expect((await complete({}, dev)).status).toBe(404)
	expect((await row(key))?.size).toBeNull()

	const res = await complete({ key }, dev)
	expect(res.status).toBe(200)
	// The size is the bucket's, not anything the caller claimed.
	expect(await res.json()).toEqual({ key, size: 1234 })
	const confirmed = await row(key)
	expect(confirmed?.size).toBe(1234)
	expect(confirmed?.uploaded_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
})

// Staff manage their own one-off uploads: the list is the caller's files and nobody else's,
// and a delete takes the object out of the bucket while the row stays as the record.
it('GET /files lists only the caller’s uploads, and DELETE /files/:id removes one', async () => {
	const files = async (headers: Record<string, string>) =>
		SELF.fetch(`${ORIGIN}/files`, { headers })
	const remove = async (id: number, headers: Record<string, string>) =>
		SELF.fetch(`${ORIGIN}/files/${id}`, { method: 'DELETE', headers })
	const list = async (headers: Record<string, string>) =>
		(
			await (
				await files(headers)
			).json<{ files: Array<{ id: number; key: string; size: number }> }>()
		).files

	expect((await files({})).status).toBe(401)
	expect((await files(await bearer('90', ['moderator']))).status).toBe(403)

	const mine = await bearer('90', ['developer'])
	const theirs = await bearer('91', ['developer'])
	const issue = async (filename: string, headers: Record<string, string>) =>
		(await (await videoUpload({ filename }, headers)).json<{ key: string }>()).key

	// Uploaded, but the page closed before it could confirm: found in the bucket by the list.
	const landed = await issue('landed.mp4', mine)
	await env.CDN_ASSETS.put(landed, new Uint8Array(500))
	// Issued and never uploaded: nothing to show.
	await issue('abandoned.mp4', mine)
	const other = await issue('other.mp4', theirs)
	await env.CDN_ASSETS.put(other, new Uint8Array(7))

	const listed = await list(mine)
	expect(listed).toMatchObject([{ key: landed, size: 500 }])
	const fileId = listed[0]!.id

	// Not theirs to delete, and not a file at all.
	expect((await remove(fileId, {})).status).toBe(401)
	expect((await remove(fileId, theirs)).status).toBe(404)
	expect((await remove(999_999, mine)).status).toBe(404)
	expect(await env.CDN_ASSETS.head(landed)).not.toBeNull()

	const res = await remove(fileId, mine)
	expect(res.status).toBe(200)
	expect(await res.json()).toEqual({ success: true })
	expect(await env.CDN_ASSETS.head(landed)).toBeNull()
	expect(await list(mine)).toEqual([])
	// The record of who uploaded it survives the file.
	const row = await env.DB.prepare('SELECT player_id, deleted_at FROM file WHERE file_id = ?1')
		.bind(fileId)
		.first<{ player_id: number; deleted_at: string | null }>()
	expect(row?.player_id).toBe(90)
	expect(row?.deleted_at).toMatch(/^\d{4}-/)
	// Gone is gone: a second delete finds nothing, and the other developer's file is untouched.
	expect((await remove(fileId, mine)).status).toBe(404)
	expect(await list(theirs)).toMatchObject([{ key: other, size: 7 }])
})

// Every upload that goes through the worker is filed against the caller, not just the videos —
// but only a developer's videos are theirs to list and delete.
it('POST /upload and /upload/unityassets record each stored file on the file table', async () => {
	const row = (key: string) =>
		env.DB.prepare('SELECT * FROM file WHERE key = ?1').bind(key).first<{
			file_id: number
			player_id: number
			kind: string
			filename: string
			content_type: string
			size: number | null
			uploaded_at: string | null
		}>()
	const dev = await bearer('95', ['developer', 'betastudio'])

	const form = new FormData()
	form.set('FileType', '3')
	form.set('File', new File([PNG_BYTES], 'selfie.png', { type: 'text/plain' }))
	const res = await SELF.fetch(`${ORIGIN}/upload`, { method: 'POST', headers: dev, body: form })
	expect(res.status).toBe(200)
	const { filename } = await res.json<{ filename: string }>()
	const image = await row(`image/${filename}`)
	expect(image).toMatchObject({
		player_id: 95,
		kind: 'image',
		filename: 'selfie.png',
		// The stored type, not the part's claim.
		content_type: 'image/png',
		size: PNG_BYTES.byteLength,
	})
	expect(image?.uploaded_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)

	// A name-only post stores nothing, so it records nothing.
	const before = await env.DB.prepare('SELECT COUNT(*) AS n FROM file').first<{ n: number }>()
	const echo = new FormData()
	echo.set('imageName', 'echo.png')
	await SELF.fetch(`${ORIGIN}/upload`, { method: 'POST', headers: dev, body: echo })
	expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM file').first()).toEqual(before)

	// A Studio source file is named by its hash, so the same bytes land on the same key —
	// and every upload of them is on record, whoever sent it.
	const source = async (headers: Record<string, string>) => {
		const body = new FormData()
		body.append('file', new File(['file-table source bytes'], 'Thing.prefab'))
		const r = await SELF.fetch(`${ORIGIN}/upload/unityassets`, { method: 'POST', headers, body })
		expect(r.status).toBe(200)
		return (await r.json<Array<{ Filename: string }>>())[0]!.Filename
	}
	const name = await source(dev)
	expect(await source(await bearer('96', ['betastudio']))).toBe(name)
	expect(await source(dev)).toBe(name)
	const { results: uploads } = await env.DB.prepare(
		'SELECT player_id, kind, filename, size FROM file WHERE key = ?1 ORDER BY file_id'
	)
		.bind(`unityasset/${name}`)
		.all()
	expect(uploads).toEqual(
		[95, 96, 95].map((player_id) => ({
			player_id,
			kind: 'unityasset',
			filename: 'Thing.prefab',
			size: 23,
		}))
	)

	// Not videos: neither listed for their uploader nor deletable through /files.
	const listed = await (
		await SELF.fetch(`${ORIGIN}/files`, { headers: dev })
	).json<{
		files: unknown[]
	}>()
	expect(listed.files).toEqual([])
	const remove = await SELF.fetch(`${ORIGIN}/files/${image!.file_id}`, {
		method: 'DELETE',
		headers: dev,
	})
	expect(remove.status).toBe(404)
	expect(await env.CDN_ASSETS.head(`image/${filename}`)).not.toBeNull()
})

// The patched Studio SDK's direct upload: it sends its own UploadFileResponseDTO list (Hash =
// base64 SHA-256, OwnershipProof = length) and PUTs each file to the URL it gets back.
const sourcePresign = async (body: unknown, sub?: string) =>
	SELF.fetch(`${ORIGIN}/upload/unityassets/presign`, {
		method: 'POST',
		headers: {
			...(sub === undefined ? {} : await bearer(sub, ['betastudio'])),
			'content-type': 'application/json',
		},
		body: JSON.stringify(body),
	})
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))

it('POST /upload/unityassets/presign needs Studio access, like the multipart route', async () => {
	const file = [{ Hash: b64(new Uint8Array(32)), OwnershipProof: '1' }]
	const res = await SELF.fetch(`${ORIGIN}/upload/unityassets/presign`, {
		method: 'POST',
		headers: { ...(await bearer('43', [])), 'content-type': 'application/json' },
		body: JSON.stringify(file),
	})
	expect(res.status).toBe(403)
	expect((await sourcePresign(file)).status).toBe(401)
})

it('POST /upload/unityassets/presign signs one PUT per file, bound to its length and SHA-256', async () => {
	// Runs after the video test above has seeded the R2 credentials.
	const files = ['first source', 'second source'].map((text) => new TextEncoder().encode(text))
	const hashes = await Promise.all(
		files.map(async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
	)
	const res = await sourcePresign(
		files.map((bytes, i) => ({ Hash: b64(hashes[i]!), OwnershipProof: String(bytes.length) })),
		'42'
	)
	expect(res.status).toBe(200)
	const answers =
		await res.json<Array<{ Filename: string; Hash: string; OwnershipProof: string }>>()
	expect(answers).toHaveLength(2)

	// The same content names the multipart route gives the same bytes, in request order.
	const form = new FormData()
	for (const bytes of files) form.append('file', new File([bytes], 'file.bin'))
	const multipart = await (
		await SELF.fetch(`${ORIGIN}/upload/unityassets`, {
			method: 'POST',
			headers: await bearer('42', ['betastudio']),
			body: form,
		})
	).json<Array<{ Filename: string; Hash: string }>>()
	expect(answers.map((a) => a.Filename)).toEqual(multipart.map((m) => m.Filename))
	expect(answers.map((a) => a.Hash)).toEqual(multipart.map((m) => m.Hash))

	for (const [i, answer] of answers.entries()) {
		const url = new URL(answer.OwnershipProof)
		expect(url.host).toBe('test-account.r2.cloudflarestorage.com')
		expect(url.pathname).toBe(`/recflare-cdn/unityasset/${answer.Filename}`)
		// R2 must see exactly the declared length and checksum, or it refuses the PUT.
		expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe(
			'content-length;host;x-amz-checksum-sha256'
		)
		expect(url.searchParams.get('X-Amz-Expires')).toBe('3600')
		expect(answer.Hash).toBe(b64(hashes[i]!))
		expect(answer.OwnershipProof).not.toContain('test-secret-key')
	}
})

it('POST /upload/unityassets/presign refuses no token, a bad list and an oversized file', async () => {
	const ok = { Hash: b64(new Uint8Array(32)), OwnershipProof: '10' }
	expect((await sourcePresign([ok])).status).toBe(401)
	for (const bad of [
		{},
		[],
		[{ Hash: 'not base64!', OwnershipProof: '10' }],
		[{ Hash: b64(new Uint8Array(16)), OwnershipProof: '10' }],
		[{ Hash: ok.Hash, OwnershipProof: '-1' }],
		[{ Hash: ok.Hash }],
	]) {
		expect((await sourcePresign(bad, '42')).status, JSON.stringify(bad)).toBe(400)
	}
	const original = env.MAX_SOURCE_UPLOAD_BYTES
	env.MAX_SOURCE_UPLOAD_BYTES = '5'
	try {
		expect((await sourcePresign([ok], '42')).status).toBe(413)
	} finally {
		if (original === undefined) delete env.MAX_SOURCE_UPLOAD_BYTES
		else env.MAX_SOURCE_UPLOAD_BYTES = original
	}
})

// Studio's request builder gzips the list and sets Content-Encoding: gzip, as the SDK sends it.
const gzip = async (text: string) =>
	new Uint8Array(
		await new Response(
			new Blob([new TextEncoder().encode(text)]).stream().pipeThrough(new CompressionStream('gzip'))
		).arrayBuffer()
	)
const gzipPresign = async (body: Uint8Array, encoding = 'gzip') =>
	SELF.fetch(`${ORIGIN}/upload/unityassets/presign`, {
		method: 'POST',
		headers: {
			...(await bearer('42', ['betastudio'])),
			'content-type': 'application/json; charset=utf-8',
			'content-encoding': encoding,
		},
		body,
	})

it('POST /upload/unityassets/presign takes the list gzip-compressed, as the SDK sends it', async () => {
	const bytes = new TextEncoder().encode('gzip source')
	const hash = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
	const list = [{ Hash: hash, OwnershipProof: String(bytes.length) }]
	const compressed = await gzip(JSON.stringify(list))
	expect([compressed[0], compressed[1]]).toEqual([0x1f, 0x8b])
	const res = await gzipPresign(compressed)
	expect(res.status).toBe(200)
	const plain = await (await sourcePresign(list, '42')).json<Array<{ Filename: string }>>()
	expect(
		(await res.json<Array<{ Filename: string; Hash: string }>>()).map((a) => [a.Filename, a.Hash])
	).toEqual([[plain[0]!.Filename, hash]])
})

it('POST /upload/unityassets/presign bounds a compressed list and refuses other encodings', async () => {
	// 2 MiB of JSON that compresses to a few KiB: refused once decoding passes 1 MiB.
	const bomb = await gzip(`[{"Hash":"${'A'.repeat(2 * 1024 * 1024)}","OwnershipProof":"1"}]`)
	expect(bomb.length).toBeLessThan(64 * 1024)
	expect((await gzipPresign(bomb)).status).toBe(413)
	expect((await gzipPresign(new TextEncoder().encode('not gzip'))).status).toBe(400)
	expect((await gzipPresign(await gzip('[]'), 'br')).status).toBe(415)
})
