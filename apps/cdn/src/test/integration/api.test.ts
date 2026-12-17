import { env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { describe, expect, test } from 'vitest'

import '../../cdn.app'

import type { Env } from '../../context'

declare module 'cloudflare:test' {
	interface ProvidedEnv extends Env {}
}

const ORIGIN = 'https://example.com'

test('serves opaque avatar source manifests and SDK avatar bundle GET/HEAD/ranges', async () => {
	const source = '2026-10-18/11111111-1111-1111-1111-111111111111'
	await env.CDN_ASSETS.put('avatarunityasset/' + source, '{"Version":3}')
	expect(await (await exports.default.fetch(ORIGIN + '/avatarunityasset/' + source)).text()).toBe(
		'{"Version":3}'
	)
	await env.DB.prepare(
		'CREATE TABLE IF NOT EXISTS unity_asset(unity_asset_id TEXT NOT NULL,target INTEGER NOT NULL,version INTEGER NOT NULL,kind TEXT NOT NULL,filename TEXT NOT NULL,hash TEXT NOT NULL,PRIMARY KEY(unity_asset_id,target,version,kind))'
	).run()
	const name = 'quest/studio-avatar/test/item/lease.material.assetbundle'
	await env.DB.prepare(
		'INSERT INTO unity_asset(unity_asset_id,target,version,kind,filename,hash) VALUES (?,2,6,?,?,?)'
	)
		.bind('avatar-fixture', 'material', name, 'hash')
		.run()
	await env.CDN_ASSETS.put('avatar/' + name, 'UnityFS\0avatar')
	expect(
		(await exports.default.fetch(ORIGIN + '/unityasset/' + name, { method: 'HEAD' })).status
	).toBe(200)
	const response = await exports.default.fetch(ORIGIN + '/unityasset/' + name, {
		headers: { Range: 'bytes=0-7' },
	})
	expect(response.status).toBe(206)
	expect(await response.text()).toBe('UnityFS\0')
})

describe('cdn endpoints', () => {
	test('GET / reports service status', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ service: 'cdn', status: 'ok' })
	})

	// A stored blob carries whatever type it was uploaded with; the routes force
	// octet-stream, and these headers make that binding and sandbox anything that is served
	// under its own type (the configs). The hand-rolled HEAD sits outside Hono and must
	// carry them too.
	test('every response carries headers that stop a stored document executing', async () => {
		await env.CDN_ASSETS.put('data/a-stored-page', '<script>alert(1)</script>', {
			httpMetadata: { contentType: 'text/html' },
		})
		for (const path of [
			'/',
			'/config/LoadingScreenTipData',
			'/config/RRPlusConfig_v3',
			'/data/a-stored-page',
		]) {
			const res = await exports.default.fetch(`${ORIGIN}${path}`)
			expect(res.status, path).toBe(200)
			expect(res.headers.get('x-content-type-options'), path).toBe('nosniff')
			expect(res.headers.get('content-security-policy'), path).toBe("default-src 'none'; sandbox")
		}
		const blob = await exports.default.fetch(`${ORIGIN}/data/a-stored-page`)
		expect(blob.headers.get('content-type')).toBe('application/octet-stream')

		await env.CDN_ASSETS.put('unityasset/plain.assetbundle', new Uint8Array([1, 2, 3]))
		const head = await exports.default.fetch(`${ORIGIN}/unityasset/plain.assetbundle`, {
			method: 'HEAD',
		})
		expect(head.status).toBe(200)
		expect(head.headers.get('content-length')).toBe('3')
		expect(head.headers.get('x-content-type-options')).toBe('nosniff')
		expect(head.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
	})

	test('GET /config/LoadingScreenTipData returns the tip array', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/config/LoadingScreenTipData`)
		expect(res.status).toBe(200)
		const body = (await res.json()) as Array<{ Title: string }>
		expect(Array.isArray(body)).toBe(true)
		expect(body.length).toBeGreaterThan(0)
		expect(body[0]).toHaveProperty('Title')
	})

	// The config directory is served by filename through the ASSETS binding, so a file
	// dropped into `static/config/` is reachable without touching the worker.
	test.each(['RRPlusConfig_v3', 'SkuConfig_v1'])(
		'GET /config/%s serves the file from static/config',
		async (name) => {
			const res = await exports.default.fetch(`${ORIGIN}/config/${name}`)
			expect(res.status).toBe(200)
			expect(res.headers.get('content-type')).toContain('application/json')
			expect((await res.text()).length).toBeGreaterThan(0)
		}
	)

	// The custom dorm template's saved scene ships in static/room-templates/, so a fresh
	// deployment serves it at the DataBlob the rooms migration names — unless R2 has its own.
	test('GET /room/templates/:name falls back to the bundled template save', async () => {
		const bundled = await exports.default.fetch(
			`${ORIGIN}/room/templates/customdormroomtemplate.room`
		)
		expect(bundled.status).toBe(200)
		expect(bundled.headers.get('content-type')).toBe('application/octet-stream')
		const bytes = new Uint8Array(await bundled.arrayBuffer())
		// A PersistedRoomData blob: field 1 (varint 38) then the persistence views.
		expect([...bytes.slice(0, 2)]).toEqual([0x08, 0x26])

		await env.CDN_ASSETS.put('room/templates/customdormroomtemplate.room', new Uint8Array([9, 9]))
		const fromR2 = await exports.default.fetch(
			`${ORIGIN}/room/templates/customdormroomtemplate.room`
		)
		expect([...new Uint8Array(await fromR2.arrayBuffer())]).toEqual([9, 9])
		await env.CDN_ASSETS.delete('room/templates/customdormroomtemplate.room')

		expect((await exports.default.fetch(`${ORIGIN}/room/templates/nothing-here.room`)).status).toBe(
			404
		)
		expect((await exports.default.fetch(`${ORIGIN}/room/not-a-template.room`)).status).toBe(404)
	})

	// Not everything in the directory is JSON: a config may be an opaque blob named by
	// GUID, which is served as-is under its own name.
	test('GET /config/:name serves an extension-less binary config', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/config/1b057e6e-979d-4f30-8856-a386f77c90da`)
		expect(res.status).toBe(200)
		expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0)
	})

	// The game configs name these files WITH the extension (`Econ.MakerAI.DayPass.Config`
	// is `"SkuConfig_v1.json"`), so both spellings have to land on the same file.
	test('GET /config/:name accepts the .json suffix', async () => {
		const bare = await exports.default.fetch(`${ORIGIN}/config/SkuConfig_v1`)
		const suffixed = await exports.default.fetch(`${ORIGIN}/config/SkuConfig_v1.json`)
		expect(suffixed.status).toBe(200)
		expect(await suffixed.text()).toBe(await bare.text())
	})

	// Byte-for-byte: RRPlusConfig_v3.json opens with a UTF-8 BOM, as the real CDN served
	// it. Re-serializing the file (or parsing and re-emitting it) would strip those bytes.
	test('GET /config/RRPlusConfig_v3 keeps the file’s bytes, BOM included', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/config/RRPlusConfig_v3`)
		const bytes = new Uint8Array(await res.arrayBuffer())
		expect(Array.from(bytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf])
		// `text()` decodes the BOM away, so the remainder still parses as the config.
		expect(JSON.parse(new TextDecoder().decode(bytes))).toHaveProperty('BenefitLists')
	})

	test('GET /config/:name 404s a config that is not published', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/config/NoSuchConfig`)
		expect(res.status).toBe(404)
	})

	// The name reaches the binding as a filename, so anything that could climb out of
	// `static/config/` is refused before it gets there. (A bare `..` never arrives: the
	// URL is normalized to `/` before routing, which is the liveness probe.)
	test.each(['%2e%2e%2floading-screen-tip-data.json', 'sub%2Fdir', '.hidden', 'Sku.Config'])(
		'GET /config/%s 404s rather than reaching the asset server',
		async (name) => {
			const res = await exports.default.fetch(`${ORIGIN}/config/${name}`)
			expect(res.status).toBe(404)
		}
	)

	// `run_worker_first` keeps the asset server from answering ahead of the Worker: the
	// tip data is an asset too (`static/loading-screen-tip-data.json`), and it must stay
	// unreachable at that path — its route is `/config/LoadingScreenTipData`.
	test('assets are not served at their own paths', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/loading-screen-tip-data.json`)
		expect(res.status).toBe(404)
	})

	test('GET /config/LoadingScreenTipData still wins over the wildcard', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/config/LoadingScreenTipData`)
		expect(res.status).toBe(200)
		expect(Array.isArray(await res.json())).toBe(true)
	})

	test('GET /sigs/:sigName 404s when the blob is absent', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/sigs/does-not-exist`)
		expect(res.status).toBe(404)
	})

	test('GET /sigs/:sigName streams the blob from R2 as octet-stream', async () => {
		await env.CDN_ASSETS.put('sigs/682c1283', new Uint8Array([1, 2, 3, 4]))
		const res = await exports.default.fetch(`${ORIGIN}/sigs/682c1283`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/octet-stream')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))
	})

	// Every file this worker hands back carries the same 30-day Cache-Control — the R2
	// blobs, the configs served through the ASSETS binding, and the bundled tip data.
	test('every served file carries the 30-day Cache-Control', async () => {
		const CACHE_CONTROL = `public, max-age=${86400 * 30}`
		await env.CDN_ASSETS.put('room/2026-02-03/cached', new Uint8Array([1, 2, 3]))

		for (const path of [
			'/room/2026-02-03/cached',
			'/config/RRPlusConfig_v3.json',
			'/config/LoadingScreenTipData',
		]) {
			const res = await exports.default.fetch(`${ORIGIN}${path}`)
			expect(res.status, path).toBe(200)
			expect(res.headers.get('cache-control'), path).toBe(CACHE_CONTROL)
		}

		// A ranged read is still a served file, and a 304 has to carry it too — otherwise a
		// revalidation would answer "no change" with no instruction on how long that holds.
		const ranged = await exports.default.fetch(`${ORIGIN}/room/2026-02-03/cached`, {
			headers: { Range: 'bytes=0-1' },
		})
		expect(ranged.status).toBe(206)
		expect(ranged.headers.get('cache-control')).toBe(CACHE_CONTROL)

		const etag = (await exports.default.fetch(`${ORIGIN}/room/2026-02-03/cached`)).headers.get(
			'etag'
		)
		const revalidated = await exports.default.fetch(`${ORIGIN}/room/2026-02-03/cached`, {
			headers: { 'If-None-Match': etag ?? '' },
		})
		expect(revalidated.status).toBe(304)
		expect(revalidated.headers.get('cache-control')).toBe(CACHE_CONTROL)
	})

	test('GET /sigs/:sigName honors a Range request with 206', async () => {
		await env.CDN_ASSETS.put('sigs/ranged', new Uint8Array([10, 11, 12, 13, 14, 15]))
		const res = await exports.default.fetch(`${ORIGIN}/sigs/ranged`, {
			headers: { Range: 'bytes=2-4' },
		})
		expect(res.status).toBe(206)
		expect(res.headers.get('content-range')).toBe('bytes 2-4/6')
		expect(res.headers.get('accept-ranges')).toBe('bytes')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([12, 13, 14]))
	})

	// The other two Range forms. Both resolve to a concrete offset/length inside R2, so
	// they exercise the same Content-Range math as the closed range above — which read
	// every range as a suffix range and emitted `bytes NaN-NaN/6` until it was fixed.
	test('GET /sigs/:sigName honors open-ended and suffix Range requests', async () => {
		await env.CDN_ASSETS.put('sigs/ranged2', new Uint8Array([10, 11, 12, 13, 14, 15]))
		const fetchRange = (range: string) =>
			exports.default.fetch(`${ORIGIN}/sigs/ranged2`, { headers: { Range: range } })

		// `bytes=4-` — from an offset to the end.
		const open = await fetchRange('bytes=4-')
		expect(open.status).toBe(206)
		expect(open.headers.get('content-range')).toBe('bytes 4-5/6')
		expect(new Uint8Array(await open.arrayBuffer())).toEqual(new Uint8Array([14, 15]))

		// `bytes=-2` — the last N bytes.
		const suffix = await fetchRange('bytes=-2')
		expect(suffix.status).toBe(206)
		expect(suffix.headers.get('content-range')).toBe('bytes 4-5/6')
		expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(new Uint8Array([14, 15]))
	})

	// The corrupting answer to a byte-range request is a bare 200 carrying the whole
	// object: the downloader asked for a slice, so it writes the body at that offset and
	// the reassembled file is wrong (EAC "Signatures don't match"). R2 resolves a value
	// it cannot parse or satisfy to the WHOLE object rather than failing, so these are
	// exactly the inputs that used to fall through to a 200 — every one of them must
	// still come back 206 with a Content-Range stating what the body actually holds.
	test('GET /sigs/:sigName never answers a bytes range with a whole-object 200', async () => {
		await env.CDN_ASSETS.put('sigs/ranged3', new Uint8Array([10, 11, 12, 13, 14, 15]))
		const fetchRange = (range: string) =>
			exports.default.fetch(`${ORIGIN}/sigs/ranged3`, { headers: { Range: range } })

		for (const range of [
			'bytes=100-200', // wholly past the end of a 6-byte object
			'bytes=abc', // not the byte-range grammar
			'bytes=0-1,3-4', // multi-range, which R2 does not serve
			'bytes=0-5', // satisfiable, and covers everything
		]) {
			const res = await fetchRange(range)
			expect(res.status, range).toBe(206)
			expect(res.headers.get('content-range'), range).toBe('bytes 0-5/6')
		}

		// A range that runs off the end but starts inside is a real partial read.
		const partial = await fetchRange('bytes=4-99')
		expect(partial.status).toBe(206)
		expect(partial.headers.get('content-range')).toBe('bytes 4-5/6')
		expect(new Uint8Array(await partial.arrayBuffer())).toEqual(new Uint8Array([14, 15]))

		// A unit other than bytes must be ignored outright — RFC 9110 — not answered
		// with a byte-denominated Content-Range.
		const other = await fetchRange('items=0-1')
		expect(other.status).toBe(200)
		expect(other.headers.get('content-range')).toBeNull()
		expect(new Uint8Array(await other.arrayBuffer())).toEqual(
			new Uint8Array([10, 11, 12, 13, 14, 15])
		)
	})

	test('GET /room/:dataBlob streams the room blob from R2', async () => {
		await env.CDN_ASSETS.put('room/94tp5zjtwz0gppp8xlv1j9l5b.room', new Uint8Array([9, 8, 7]))
		const res = await exports.default.fetch(`${ORIGIN}/room/94tp5zjtwz0gppp8xlv1j9l5b.room`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/octet-stream')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7]))
	})

	test('GET /room/:dataBlob 404s when the blob is absent', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/room/missing.room`)
		expect(res.status).toBe(404)
	})

	// The website lets a room's owner download their own scene data (the room page in
	// `www`), which is a browser reading these bytes from another origin. Without the
	// header it can fetch them but not read the result — and the page can't tell that
	// apart from the blob being gone.
	test('answers CORS so a browser on another origin can read a blob', async () => {
		await env.CDN_ASSETS.put('room/2026-08-01/cors-check', new Uint8Array([4, 2]))
		const res = await exports.default.fetch(`${ORIGIN}/room/2026-08-01/cors-check`, {
			headers: { origin: 'https://www.example.net' },
		})
		expect(res.status).toBe(200)
		expect(res.headers.get('access-control-allow-origin')).toBe('*')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([4, 2]))
	})

	test('GET /invention/:dataBlob streams the invention blob from R2', async () => {
		// Date-foldered, `.inv`-suffixed — the name the storage worker generates and the
		// api worker hands back as the invention's BlobName.
		const name = '2026-07-12/6f1c0c3e-1b6a-4a52-9f52-0f4a1a6d2f77.inv'
		await env.CDN_ASSETS.put(`invention/${name}`, new Uint8Array([1, 2, 3]))
		const res = await exports.default.fetch(`${ORIGIN}/invention/${name}`)
		expect(res.status).toBe(200)
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
	})

	test('GET /invention/:dataBlob 404s when the blob is absent', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/invention/missing.inv`)
		expect(res.status).toBe(404)
	})

	test('GET /data/:id streams the data blob from R2', async () => {
		// Date-foldered — the name the storage worker generates for a FileType 2 upload.
		const name = '2026-08-05/3b9c1f0a-5d2e-4c1b-9a77-2e6f0b4d8c31'
		await env.CDN_ASSETS.put(`data/${name}`, new Uint8Array([4, 5, 6]))
		const res = await exports.default.fetch(`${ORIGIN}/data/${name}`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/octet-stream')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6]))
	})

	test('GET /data/:id 404s when the blob is absent', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/data/missing`)
		expect(res.status).toBe(404)
	})

	test('GET /avatar/:asset streams the custom avatar item assetbundle from R2', async () => {
		// A bare filename — what a first-party item's `CurrentSaves[].UnityAsset` names.
		const name = 'anx442dm1a79kp9n4kugkbgd0.assetbundle'
		await env.CDN_ASSETS.put(`avatar/${name}`, new Uint8Array([7, 8, 9]))
		const res = await exports.default.fetch(`${ORIGIN}/avatar/${name}`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/octet-stream')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([7, 8, 9]))
	})

	test('GET /avatar/:asset 404s when the assetbundle is absent', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/avatar/missing.assetbundle`)
		expect(res.status).toBe(404)
	})

	test('GET /video/:name streams a developer video with the content type it was stored with', async () => {
		const name = 'intro-1a2b3c4d.mp4'
		await env.CDN_ASSETS.put(`video/${name}`, new Uint8Array([1, 2, 3, 4, 5, 6]), {
			httpMetadata: { contentType: 'video/mp4' },
		})
		const res = await exports.default.fetch(`${ORIGIN}/video/${name}`)
		expect(res.status).toBe(200)
		// Unlike every other prefix, which is octet-stream whatever was stored.
		expect(res.headers.get('content-type')).toBe('video/mp4')
		expect(res.headers.get('accept-ranges')).toBe('bytes')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]))

		// A player seeks with Range, and has to get a 206 back.
		const ranged = await exports.default.fetch(`${ORIGIN}/video/${name}`, {
			headers: { Range: 'bytes=2-3' },
		})
		expect(ranged.status).toBe(206)
		expect(ranged.headers.get('content-range')).toBe('bytes 2-3/6')
		expect(new Uint8Array(await ranged.arrayBuffer())).toEqual(new Uint8Array([3, 4]))
	})

	test('GET /video/:name falls back to octet-stream when no type was stored, and 404s when absent', async () => {
		await env.CDN_ASSETS.put('video/untyped.bin', new Uint8Array([9]))
		const untyped = await exports.default.fetch(`${ORIGIN}/video/untyped.bin`)
		expect(untyped.status).toBe(200)
		expect(untyped.headers.get('content-type')).toBe('application/octet-stream')
		expect((await exports.default.fetch(`${ORIGIN}/video/missing.mp4`)).status).toBe(404)
	})

	test('GET and HEAD /unityasset/:filename stream a stored studio bundle', async () => {
		await env.DB.prepare('DROP TABLE IF EXISTS unity_asset').run()
		const absent = await exports.default.fetch(`${ORIGIN}/unityasset/not-stored.assetbundle`)
		expect(absent.status).toBe(404)

		// The rooms worker's table (UNITY_ASSET_SCHEMA_DDL in @repo/domain), inlined like
		// the route's own lookup is.
		await env.DB.prepare(
			`CREATE TABLE IF NOT EXISTS unity_asset (
				unity_asset_id TEXT NOT NULL,
				target INTEGER NOT NULL,
				version INTEGER NOT NULL,
				kind TEXT NOT NULL DEFAULT 'main',
				filename TEXT NOT NULL,
				hash TEXT NOT NULL,
				PRIMARY KEY (unity_asset_id, target, version, kind)
			)`
		).run()
		// The filename IS the R2 key.
		const filename = 'studio/20930/abc111.windows.main.assetbundle'
		await env.DB.prepare(
			`INSERT INTO unity_asset (unity_asset_id, target, version, kind, filename, hash)
			 VALUES ('asset-a', 0, 1, 'main', ?1, 'n2SnR+G5fxMfq7a0Rylsm28CAeefs8U1bmx36JtqgGo=')`
		)
			.bind(filename)
			.run()
		await env.CDN_ASSETS.put(filename, new Uint8Array([1, 2, 3, 4]))
		// A key in the bucket that no row records is not served.
		await env.CDN_ASSETS.put('studio/20930/unrecorded.assetbundle', new Uint8Array([9]))

		const res = await exports.default.fetch(`${ORIGIN}/unityasset/${filename}`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toBe('application/octet-stream')
		expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]))

		const head = await exports.default.fetch(`${ORIGIN}/unityasset/${filename}`, { method: 'HEAD' })
		expect(head.status).toBe(200)
		expect(head.headers.get('content-length')).toBe('4')
		expect(await head.arrayBuffer()).toEqual(new ArrayBuffer(0))
		// Current room/consumable builds live in the game's room namespace.
		await env.CDN_ASSETS.put('room/' + filename, new Uint8Array([5, 6, 7, 8, 9]))
		const current = await exports.default.fetch(`${ORIGIN}/unityasset/${filename}`, {
			headers: { Range: 'bytes=1-2' },
		})
		expect(current.status).toBe(206)
		expect(new Uint8Array(await current.arrayBuffer())).toEqual(new Uint8Array([6, 7]))
		const currentHead = await exports.default.fetch(`${ORIGIN}/unityasset/${filename}`, {
			method: 'HEAD',
		})
		expect(currentHead.status).toBe(200)
		expect(currentHead.headers.get('content-length')).toBe('5')

		expect((await exports.default.fetch(`${ORIGIN}/unityasset/other.assetbundle`)).status).toBe(404)
		expect(
			(await exports.default.fetch(`${ORIGIN}/unityasset/studio/20930/unrecorded.assetbundle`))
				.status
		).toBe(404)
		expect((await exports.default.fetch(`${ORIGIN}/unityasset/a..b`)).status).toBe(400)
	})

	test('GET /openapi.json documents every route', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/openapi.json`)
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
		// an incomplete spec. Hono's `:param` syntax becomes OpenAPI's `{param}`.
		const documented = new Set(
			Object.entries(spec.paths).flatMap(([path, ops]) =>
				Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`)
			)
		)
		expect([...documented].sort()).toEqual([
			'GET /',
			'GET /avatar/{asset}',
			'GET /config/LoadingScreenTipData',
			'GET /config/{name}',
			'GET /data/{id}',
			'GET /invention/{dataBlob}',
			'GET /room/{dataBlob}',
			'GET /roomunityasset/{filename}',
			'GET /sigs/{sigName}',
			'GET /unityasset/{filename}',
			'GET /video/{name}',
			'HEAD /unityasset/{filename}',
		])

		// Every operation carries a summary — a path present but undescribed is not
		// documentation.
		for (const ops of Object.values(spec.paths)) {
			for (const op of Object.values(ops)) expect(op.summary).toBeTruthy()
		}

		// Schemas must inline: a `$ref` here is a dangling reference (see openapi.ts).
		expect(JSON.stringify(spec).includes('"$ref"')).toBe(false)
	})
})

test('Studio authoring source manifests and source files remain distinct from baked bundles', async () => {
	await env.CDN_ASSETS.put(
		'roomunityasset/studio-source-fixture.json',
		'{"Version":3,"Files":[]}',
		{ httpMetadata: { contentType: 'application/json' } }
	)
	const source = await exports.default.fetch(`${ORIGIN}/roomunityasset/studio-source-fixture.json`)
	expect(source.status).toBe(200)
	expect(await source.json()).toEqual({ Version: 3, Files: [] })
	await env.CDN_ASSETS.put('unityasset/studio-source-fixture.txt', 'source data')
	const file = await exports.default.fetch(`${ORIGIN}/unityasset/studio-source-fixture.txt`)
	expect(await file.text()).toBe('source data')
	expect(
		(
			await exports.default.fetch(`${ORIGIN}/unityasset/studio-source-fixture.txt`, {
				method: 'HEAD',
			})
		).status
	).toBe(200)
	expect((await exports.default.fetch(`${ORIGIN}/roomunityasset/missing-source.json`)).status).toBe(
		404
	)
})
