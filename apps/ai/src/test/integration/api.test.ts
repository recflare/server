import { adminSecretsStore, env, SELF } from 'cloudflare:test'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'

import {
	getRoomieKeyRow,
	RATE_LIMIT_SCHEMA_DDL,
	resealRoomieKeyRow,
	ROOMIE_API_KEY_SCHEMA_DDL,
} from '@repo/domain'

import '../../ai.app'

import { openKey, parseKeyring, sealKey } from '../../roomie-key'

import type { Env } from '../../context'

declare module 'cloudflare:test' {
	interface ProvidedEnv extends Env {}
}

const ORIGIN = 'https://example.com'

/** A version-1 keyring: 32 bytes, base64. Test material only. */
const KEYRING = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 1)))

beforeAll(async () => {
	// Seed the shared JWT signing key into the local Secrets Store so .get() resolves.
	await adminSecretsStore(env.JWT_SECRET).create('test-signing-key')
	// The keyring the Roomie API keys are sealed with.
	await adminSecretsStore(env.ROOMIE_KEY_ENCRYPTION_KEY).create(KEYRING)
	// This worker's own table (apps/ai/migrations/0001_roomie_api_key.sql) and `auth`'s
	// rate-limit counters.
	for (const stmt of ROOMIE_API_KEY_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of RATE_LIMIT_SCHEMA_DDL) await env.DB.prepare(stmt).run()
})

// Mint a token the way the `auth` worker does, signing with the shared test key seeded
// into the JWT_SECRET store.
const TEST_SECRET = 'test-signing-key'

function b64url(input: ArrayBuffer | string): string {
	const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function bearer(sub = '42', version?: string): Promise<Record<string, string>> {
	const now = Math.floor(Date.now() / 1000)
	const signingInput = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(
		JSON.stringify({ sub, exp: now + 3600, 'rn.ver': version })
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

const REFUSAL = {
	success: false,
	error_id: 'AI.RoomDoesNotSupportGameAI',
	error: 'This room does not support Rec Room Game AI',
}

describe('ai endpoints', () => {
	it('GET / reports service status', async () => {
		const res = await SELF.fetch(`${ORIGIN}/`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ service: 'ai', status: 'ok' })
	})
})

describe('GET /gameai/user/access', () => {
	// A refusal, not an HTTP error: the client branches on the body, so a 4xx here would
	// read as a failed request rather than "Game AI isn't available in this room".
	it('refuses with a 200 body', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/user/access?roomId=1234`, {
			headers: await bearer(),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual(REFUSAL)
	})

	// The 20260323 client is granted, agreeing with the spend summary that shows its "use
	// Roomie" button. Any point release of the build, and no other build.
	it.each(['20260323', '20260323.01', '20260323.14'])('grants the %s client', async (version) => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/user/access?roomId=78`, {
			headers: await bearer('42', version),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ Success: true, Error: null, error_id: null })
	})

	it('still refuses the 2025 client', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/user/access?roomId=78`, {
			headers: await bearer('42', '20250718.01'),
		})
		expect(await res.json()).toEqual(REFUSAL)
	})

	// `roomId` is optional in the reference signature and ignored here, so both forms and
	// any room answer identically.
	it.each(['', '?roomId=1', '?roomId=18446744073709551615'])(
		'answers the same for %s',
		async (query) => {
			const res = await SELF.fetch(`${ORIGIN}/gameai/user/access${query}`, {
				headers: await bearer(),
			})
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual(REFUSAL)
		}
	)

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/user/access?roomId=1234`)
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})

	it('401s with a garbage token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/user/access`, {
			headers: { Authorization: 'Bearer not-a-real-token' },
		})
		expect(res.status).toBe(401)
	})
})

describe('GET /roomieai/user/access', () => {
	it('selects the 2026 no-credit companion fallback without model credentials', async () => {
		const headers = await bearer('42', '20260323.14')
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, { headers })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			success: false,
			error_id: 'AI.InsufficientRoomieAICreditNoSub',
			error: 'AI conversation is disabled. Roomie companion mode is available.',
			value: { MaxEnergyFromSubscriptions: 0, EnergyLeft: 0, OutputAudioEnabled: false },
		})
		// Entitlement to local activities must never mint a model credential.
		const session = await SELF.fetch(`${ORIGIN}/realtime-session/create`, {
			method: 'POST',
			headers: { ...headers, 'Content-Type': 'application/json' },
			body: JSON.stringify({ AIType: 'Roomie' }),
		})
		expect(session.status).toBe(200)
		expect(await session.json()).toMatchObject({ success: false, value: null })
	})

	it('preserves the older build budget', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, {
			headers: await bearer('42', '20250718.01'),
		})
		expect(await res.json()).toMatchObject({
			value: { EnergyLeft: 2147483647, OutputAudioEnabled: true },
		})
	})

	// Granted, unlike the Game AI check: Roomie runs on the client and only asks for its
	// energy budget, which nothing here meters.
	it('grants an int32-max energy budget', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, { headers: await bearer() })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			success: true,
			error_id: null,
			error: null,
			value: {
				// int.MaxValue — the client's field is a signed 32-bit int, so a larger number
				// overflows on the way in and reads as negative, i.e. no energy at all.
				MaxEnergyFromSubscriptions: 2147483647,
				EnergyLeft: 2147483647,
				NextSubscriptionEnergyRechargeAt: null,
				OutputAudioEnabled: true,
			},
		})
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`)
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})

	it('401s with a garbage token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, {
			headers: { Authorization: 'Bearer not-a-real-token' },
		})
		expect(res.status).toBe(401)
	})
})

describe('GET /gameai/room/:roomId/spendsummary', () => {
	// Same refusal as the access check but with an explicit `value: null` — the access
	// check omits the key. toEqual pins that difference: don't unify the two shapes.
	it('refuses with a 200 body carrying a null value', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/room/1234/spendsummary`, {
			headers: await bearer(),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ ...REFUSAL, value: null })
	})

	// Room ids are ulong on the wire, so the largest one has 20 digits and exceeds what a
	// JS number holds exactly. It's never parsed here, only matched by the route pattern.
	it.each(['1', '18446744073709551615'])('answers the same for room %s', async (roomId) => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/room/${roomId}/spendsummary`, {
			headers: await bearer(),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ ...REFUSAL, value: null })
	})

	// The 20260323 client binds a room's "use Roomie" button to this answer: it needs a
	// success at both levels, a non-zero PromoBalanceStatus and a positive AvailableBalance.
	it.each(['20260323', '20260323.01', '20260323.14'])(
		'grants the %s client a summary its Roomie button accepts',
		async (version) => {
			const res = await SELF.fetch(`${ORIGIN}/gameai/room/78/spendsummary`, {
				headers: await bearer('42', version),
			})
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({
				Success: true,
				Error: null,
				error_id: null,
				Value: {
					GameAIStatus: { Success: true, Error: null, error_id: null },
					PromoBalanceStatus: 2,
					AmountSpent: 0,
					AmountSpentSince: null,
					AvailableBalance: 1000,
				},
			})
		}
	)

	it('still refuses the 2025 client', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/room/78/spendsummary`, {
			headers: await bearer('42', '20250718.01'),
		})
		expect(await res.json()).toEqual({ ...REFUSAL, value: null })
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/gameai/room/1234/spendsummary`)
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('GET /roomieai/user/facts', () => {
	// Nothing observes players here, so Roomie's memory of the caller is empty — and empty
	// in both halves: no prose profile, no facts behind one.
	it('reports an empty profile', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/facts`, { headers: await bearer() })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ UserContext: '', UserFacts: [] })
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/facts`)
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('POST /roomieai/user/processconversation', () => {
	// Temporary: a canned memory, the fact under a random GUID.
	it('answers the canned profile and fact', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/processconversation`, {
			method: 'POST',
			headers: await bearer('42'),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			UserFacts: [
				{
					Id: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
					Predicate: 'likes',
					Object: 'recflare',
					Emotion: 'excited',
					CreatedAt: '2026-12-01T00:00:00Z',
				},
			],
			UserContext: 'Plays most days; prefers co-op.',
		})
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/processconversation`, { method: 'POST' })
		expect(res.status).toBe(401)
	})
})

describe('GET /makerai/user/access', () => {
	// Granted, and pinned whole: the casing is mixed on purpose (PascalCase `Success`/`Error`
	// beside a snake_case `error_id`) and matches neither neighbour on this worker, so a
	// "consistency" edit has to fail here rather than on the client.
	it('grants access', async () => {
		const res = await SELF.fetch(`${ORIGIN}/makerai/user/access?roomInstanceSpecificCheck=True`, {
			headers: await bearer(),
		})
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toContain('application/json')
		expect(await res.json()).toEqual({ Success: true, Error: null, error_id: null })
	})

	it('answers the same without the query param', async () => {
		// `roomInstanceSpecificCheck` is ignored, so its presence, absence and value change
		// nothing.
		const granted = { Success: true, Error: null, error_id: null }
		const res = await SELF.fetch(`${ORIGIN}/makerai/user/access`, { headers: await bearer() })
		expect(await res.json()).toEqual(granted)
		const falseCheck = await SELF.fetch(
			`${ORIGIN}/makerai/user/access?roomInstanceSpecificCheck=False`,
			{
				headers: await bearer(),
			}
		)
		expect(await falseCheck.json()).toEqual(granted)
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/makerai/user/access`)
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('GET /makerai/user/balances', () => {
	// Zeroed rather than refused: the client renders a usage meter from these, and a server
	// that bills nothing has spent nothing. A flat body — no envelope.
	it('reports zeroed balances', async () => {
		const res = await SELF.fetch(`${ORIGIN}/makerai/user/balances`, { headers: await bearer() })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			UsageDollars: 0,
			UsersMaxUsageDollars: 0,
			RRPlusUsageDollars: 0,
			UsersMaxRRPlusUsageDollars: 0,
			// An untouched allowance reports `Good`; the time bucket is `Empty` at
			// DateTime.MinValue, this server selling no timed access to hold there.
			TimeBalanceStatus: 'Empty',
			TimeExpiresAt: '0001-01-01T00:00:00',
			UsageBalanceStatus: 'Good',
			UsagePercent: 0,
			RRPlusUsageBalanceStatus: 'Good',
			RRPlusUsagePercent: 0,
		})
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/makerai/user/balances`)
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('POST /realtime-session/create', () => {
	// The one call whose real answer is a working credential, so the one that can't be
	// served statically. Note `error_id` is an empty string, not a code, and `value` null.
	it('refuses to open a session', async () => {
		const res = await SELF.fetch(`${ORIGIN}/realtime-session/create`, {
			method: 'POST',
			headers: { ...(await bearer()), 'Content-Type': 'application/json' },
			body: JSON.stringify({ AIType: 'Roomie' }),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			success: false,
			error: 'Realtime AI sessions are not available on this server',
			error_id: '',
			value: null,
		})
	})

	// The body is never read, so a missing or malformed one must not 500 — the answer is
	// the same refusal either way.
	it.each([
		['no body', undefined],
		['an empty body', '{}'],
		['a malformed body', 'not json'],
	])('refuses with %s', async (_label, body) => {
		const res = await SELF.fetch(`${ORIGIN}/realtime-session/create`, {
			method: 'POST',
			headers: { ...(await bearer()), 'Content-Type': 'application/json' },
			body,
		})
		expect(res.status).toBe(200)
		expect((await res.json()) as { success: boolean }).toMatchObject({ success: false })
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/realtime-session/create`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ AIType: 'Roomie' }),
		})
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('GET /openapi.json', () => {
	it('documents every route, with no dangling $refs', async () => {
		const res = await SELF.fetch(`${ORIGIN}/openapi.json`)
		expect(res.status).toBe(200)
		const spec = (await res.json()) as {
			openapi: string
			paths: Record<string, Record<string, { summary?: string }>>
		}
		expect(spec.openapi).toMatch(/^3\.1/)

		// The spec route hides itself; everything else is described. Adding a route without
		// a describeRoute() block fails here rather than shipping an incomplete spec.
		const documented = new Set(
			Object.entries(spec.paths).flatMap(([path, ops]) =>
				Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`)
			)
		)
		expect([...documented].sort()).toEqual([
			'DELETE /roomieai/key',
			'GET /',
			'GET /gameai/room/{roomId}/spendsummary',
			'GET /gameai/user/access',
			'GET /makerai/user/access',
			'GET /makerai/user/balances',
			'GET /roomieai/key',
			'GET /roomieai/user/access',
			'GET /roomieai/user/facts',
			'POST /realtime-session/create',
			'POST /realtime-session/logs',
			'POST /roomieai/chat',
			'POST /roomieai/describeimagefile',
			'POST /roomieai/user/processconversation',
			'PUT /roomieai/key',
			'PUT /roomieai/session/spend',
		])

		for (const ops of Object.values(spec.paths)) {
			for (const op of Object.values(ops)) expect(op.summary).toBeTruthy()
		}

		// Schemas must inline: a `$ref` here is a dangling reference (see openapi.ts).
		expect(JSON.stringify(spec).includes('"$ref"')).toBe(false)
	})
})

// ---- Roomie on the player's own OpenAI key ----------------------------------------------

// Keys the OpenAI stub (vitest.config.ts) answers by prefix.
const GOOD_KEY = 'sk-test-good-0123456789abcdefghij'
const REVOKED_KEY = 'sk-test-revoked-0123456789abcdefghij'
const NO_REALTIME_KEY = 'sk-test-norealtime-0123456789abcdefghij'
const FLAKY_KEY = 'sk-test-flaky-0123456789abcdefghij'
const QUOTA_KEY = 'sk-test-quota-0123456789abcdefghij'
const NO_MODEL_KEY = 'sk-test-nomodel-0123456789abcdefghij'

/** Seal `apiKey` straight into the table for `accountId`, bypassing the save route. */
async function storeSealed(
	accountId: number,
	sealed: { keyVersion: number; iv: Uint8Array; ciphertext: Uint8Array }
) {
	await env.DB.prepare(
		'INSERT OR REPLACE INTO roomie_api_key (account_id, key_version, iv, ciphertext, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, 0, 0)'
	)
		.bind(accountId, sealed.keyVersion, sealed.iv, sealed.ciphertext)
		.run()
}

const GRANTED = {
	success: true,
	error_id: null,
	error: null,
	value: {
		MaxEnergyFromSubscriptions: 2147483647,
		EnergyLeft: 2147483647,
		NextSubscriptionEnergyRechargeAt: null,
		OutputAudioEnabled: true,
	},
}

async function putKey(sub: string, apiKey: unknown) {
	return SELF.fetch(`${ORIGIN}/roomieai/key`, {
		method: 'PUT',
		headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
		body: JSON.stringify({ apiKey }),
	})
}

async function openSession(sub: string, body: unknown = { AIType: 'Roomie' }) {
	return SELF.fetch(`${ORIGIN}/realtime-session/create`, {
		method: 'POST',
		headers: { ...(await bearer(sub, '20260323.14')), 'Content-Type': 'application/json' },
		body: JSON.stringify(body),
	})
}

/** The last request the OpenAI stub received, or null. */
async function lastOpenAiRequest() {
	const res = await env.OPENAI!.fetch('https://api.openai.com/__last')
	return (await res.json()) as { authorization: string; body: string } | null
}

beforeEach(async () => {
	await env.OPENAI!.fetch('https://api.openai.com/__last', { method: 'DELETE' })
})

describe('Roomie API keys', () => {
	it('reports no key on file', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/key`, { headers: await bearer('500') })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ available: true, configured: false, updatedAt: null })
	})

	it('saves a key OpenAI accepts, after checking it with OpenAI', async () => {
		const res = await putKey('501', GOOD_KEY)
		expect(res.status).toBe(200)
		const text = await res.text()
		expect(text).not.toContain(GOOD_KEY)
		expect(JSON.parse(text)).toMatchObject({ available: true, configured: true })

		// The check is a Realtime client-secret mint: exactly the permission Roomie needs.
		const sent = await lastOpenAiRequest()
		expect(sent?.authorization).toBe(`Bearer ${GOOD_KEY}`)
		expect(JSON.parse(sent!.body)).toMatchObject({
			session: { type: 'realtime', model: 'gpt-realtime-mini-2025-12-15' },
		})

		const status = await SELF.fetch(`${ORIGIN}/roomieai/key`, { headers: await bearer('501') })
		const statusText = await status.text()
		expect(statusText).not.toContain(GOOD_KEY)
		expect(JSON.parse(statusText)).toMatchObject({
			configured: true,
			updatedAt: expect.any(String),
		})
	})

	it('stores only ciphertext: no part of the key is in the row', async () => {
		await putKey('502', GOOD_KEY)
		const row = await env.DB.prepare('SELECT * FROM roomie_api_key WHERE account_id = 502').first<
			Record<string, unknown>
		>()
		expect(row).not.toBeNull()
		expect(JSON.stringify(row)).not.toContain(GOOD_KEY)
		// Not even the distinguishing tail of it.
		const ciphertext = String.fromCharCode(...Array.from(row!.ciphertext as ArrayLike<number>))
		expect(ciphertext).not.toContain(GOOD_KEY.slice(-8))
	})

	it('refuses something that is not an OpenAI key, without calling OpenAI', async () => {
		for (const apiKey of ['', 'hello', 'sk-short', 'sk-has spaces in it 0123456789', 42, null]) {
			const res = await putKey('503', apiKey)
			expect(res.status).toBe(400)
		}
		expect(await lastOpenAiRequest()).toBeNull()
	})

	it('refuses a key OpenAI rejects, without echoing it or OpenAI’s message', async () => {
		const res = await putKey('504', REVOKED_KEY)
		expect(res.status).toBe(400)
		const text = await res.text()
		expect(text).not.toContain(REVOKED_KEY.slice(0, 12))
		expect(text).not.toContain('Incorrect API key')
		const status = await SELF.fetch(`${ORIGIN}/roomieai/key`, { headers: await bearer('504') })
		expect(await status.json()).toMatchObject({ configured: false })
	})

	it('refuses a key that cannot use Realtime', async () => {
		const res = await putKey('505', NO_REALTIME_KEY)
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toMatch(/Realtime/)
	})

	it('answers 502 when OpenAI fails, and stores nothing', async () => {
		const res = await putKey('506', FLAKY_KEY)
		expect(res.status).toBe(502)
		const status = await SELF.fetch(`${ORIGIN}/roomieai/key`, { headers: await bearer('506') })
		expect(await status.json()).toMatchObject({ configured: false })
	})

	it('tells a key with no credit apart from OpenAI being down', async () => {
		const res = await putKey('509', QUOTA_KEY)
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toMatch(/credit/)
	})

	it('tells a project without the realtime model apart from OpenAI being down', async () => {
		const res = await putKey('510', NO_MODEL_KEY)
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toMatch(/model/)
	})

	it('caps save attempts per account', async () => {
		const statuses: number[] = []
		for (let i = 0; i < 11; i++) statuses.push((await putKey('507', GOOD_KEY)).status)
		expect(statuses.slice(0, 10).every((s) => s === 200)).toBe(true)
		expect(statuses[10]).toBe(429)
	})

	it('removes a key', async () => {
		await putKey('508', GOOD_KEY)
		const res = await SELF.fetch(`${ORIGIN}/roomieai/key`, {
			method: 'DELETE',
			headers: await bearer('508'),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ available: true, configured: false, updatedAt: null })
		expect(await (await openSession('508')).json()).toMatchObject({ success: false, value: null })
	})

	it('answers the website’s CORS preflight', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/key`, {
			method: 'OPTIONS',
			headers: {
				Origin: 'https://recflare.net',
				'Access-Control-Request-Method': 'PUT',
				'Access-Control-Request-Headers': 'authorization, content-type',
			},
		})
		expect(res.headers.get('access-control-allow-origin')).toBe('*')
		expect(res.headers.get('access-control-allow-methods')).toContain('PUT')
	})

	it.each(['GET', 'PUT', 'DELETE'])('%s 401s without a bearer token', async (method) => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/key`, { method })
		expect(res.status).toBe(401)
	})
})

describe('Roomie conversation with a saved key', () => {
	beforeAll(async () => {
		await putKey('600', GOOD_KEY)
	})

	it('grants the 2026 build its full budget', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, {
			headers: await bearer('600', '20260323.14'),
		})
		expect(await res.json()).toEqual(GRANTED)
	})

	it('opens a session on an ephemeral secret, never the key', async () => {
		const res = await openSession('600')
		expect(res.status).toBe(200)
		const text = await res.text()
		expect(text).not.toContain(GOOD_KEY)
		expect(JSON.parse(text)).toEqual({
			success: true,
			error_id: null,
			error: null,
			value: { SessionId: 'sess_test_123', ClientSecret: 'ek_test_ephemeral_secret' },
		})
		expect((await lastOpenAiRequest())?.authorization).toBe(`Bearer ${GOOD_KEY}`)
	})

	it('mints the session for the model the game asks for', async () => {
		const mintedModel = async (body: unknown) => {
			expect(
				((await (await openSession('600', body)).json()) as { success: boolean }).success
			).toBe(true)
			const sent = await lastOpenAiRequest()
			return (JSON.parse(sent!.body) as { session: { model: string } }).session.model
		}
		// What the 20260323 client posts; only `Model` is read.
		expect(
			await mintedModel({
				AIType: 'RoomieAI',
				Model: 'gpt-realtime-2025-08-28',
				Instructions: 'You are Roomie.',
				Voice: 'sage',
				TranscriptionModel: 'gpt-4o-mini-transcribe',
				Temperature: 0.8,
			})
		).toBe('gpt-realtime-2025-08-28')
		// No model named, or something that isn't a model name: the client's usual one.
		expect(await mintedModel({ AIType: 'RoomieAI' })).toBe('gpt-realtime-mini-2025-12-15')
		expect(await mintedModel({ Model: 'not a model\n' })).toBe('gpt-realtime-mini-2025-12-15')
		expect(await mintedModel({ Model: 42 })).toBe('gpt-realtime-mini-2025-12-15')
	})

	it('answers a spend report with the budget, always as a success', async () => {
		const spend = async (headers: Record<string, string>) =>
			SELF.fetch(`${ORIGIN}/roomieai/session/spend`, {
				method: 'PUT',
				headers: { ...headers, 'Content-Type': 'application/json' },
				// What the 20260323 client sends.
				body: JSON.stringify({
					RoomieEnergyMode: 0,
					SpendSessionId: '44611e38-79a5-4362-a369-882d19172bff',
					RoomId: 78,
					RoomInstanceId: 2039719,
					Spend: 0.065330451,
				}),
			})
		const keyed = await spend(await bearer('600', '20260323.14'))
		expect(keyed.status).toBe(200)
		expect(await keyed.json()).toEqual(GRANTED)

		// No key: zero energy, but still a success — a refusal or an empty body only makes the
		// client re-send the same cost forever.
		const keyless = await spend(await bearer('699', '20260323.14'))
		expect(keyless.status).toBe(200)
		expect(await keyless.json()).toEqual({
			success: true,
			error_id: null,
			error: null,
			value: { MaxEnergyFromSubscriptions: 0, EnergyLeft: 0, OutputAudioEnabled: false },
		})

		expect((await spend({})).status).toBe(401)
	})

	it('accepts a session’s logs', async () => {
		const res = await SELF.fetch(`${ORIGIN}/realtime-session/logs`, {
			method: 'POST',
			headers: { ...(await bearer('600')), 'Content-Type': 'application/json' },
			body: '{}',
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error_id: null, error: null })
	})

	// The ciphertext is bound to its account: copying a row onto another account (to run
	// Roomie on someone else's key) leaves a row that cannot be opened.
	it('refuses a row copied from another account', async () => {
		await env.DB.prepare(
			`INSERT OR REPLACE INTO roomie_api_key (account_id, key_version, iv, ciphertext, created_at, updated_at)
			 SELECT 601, key_version, iv, ciphertext, created_at, updated_at FROM roomie_api_key WHERE account_id = 600`
		).run()
		const res = await openSession('601')
		const body = (await res.json()) as { success: boolean; error: string; value: unknown }
		expect(body).toMatchObject({ success: false, value: null })
		expect(body.error).toMatch(/could not be read/)
		expect(await lastOpenAiRequest()).toBeNull()
	})

	it('passes OpenAI’s refusal on as a session refusal', async () => {
		// Saved while valid, revoked since: sealed straight into the table, as the stub would
		// refuse it at save time.
		const ring = (await parseKeyring(KEYRING))!
		const sealed = await sealKey(ring, 602, REVOKED_KEY)
		await env.DB.prepare(
			'INSERT OR REPLACE INTO roomie_api_key (account_id, key_version, iv, ciphertext, created_at, updated_at) VALUES (602, ?1, ?2, ?3, 0, 0)'
		)
			.bind(sealed.keyVersion, sealed.iv, sealed.ciphertext)
			.run()
		const res = await openSession('602')
		const text = await res.text()
		expect(text).not.toContain(REVOKED_KEY.slice(0, 12))
		const body = JSON.parse(text) as { error: string }
		expect(body).toMatchObject({ success: false, error_id: '', value: null })
		expect(body.error).toMatch(/rejected/)
	})

	it('does not advertise a key whose keyring version is gone', async () => {
		// Sealed under version 7, which the test keyring (version 1 only) doesn't hold — as
		// after a rotation that dropped an old entry too early.
		const other = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 100 + i)))
		const ring = (await parseKeyring(`7:${other}`))!
		await storeSealed(603, await sealKey(ring, 603, GOOD_KEY))
		const res = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, {
			headers: await bearer('603', '20260323.14'),
		})
		expect(await res.json()).toMatchObject({
			success: false,
			error_id: 'AI.InsufficientRoomieAICreditNoSub',
		})
	})

	it('reports an OpenAI quota refusal as such', async () => {
		const ring = (await parseKeyring(KEYRING))!
		await storeSealed(604, await sealKey(ring, 604, QUOTA_KEY))
		const body = (await (await openSession('604')).json()) as { success: boolean; error: string }
		expect(body.success).toBe(false)
		expect(body.error).toMatch(/credit/)
	})
})

describe('POST /roomieai/chat', () => {
	// What the 20260323 client posts for an outfit roast, shortened.
	const PROMPT =
		"I am playing Rec Room and I want you to roast me. Make it spicy.\r\nI am wearing\r\n, 'Krampus Winter Mittens' as Wrist\r\nBe concise.\r\n"

	async function chat(sub: string, body: unknown = { Model: null, Prompt: PROMPT }) {
		return SELF.fetch(`${ORIGIN}/roomieai/chat`, {
			method: 'POST',
			headers: { ...(await bearer(sub, '20260323.14')), 'Content-Type': 'application/json' },
			body: typeof body === 'string' ? body : JSON.stringify(body),
		})
	}

	const sentToOpenAi = async () =>
		JSON.parse((await lastOpenAiRequest())!.body) as { model: string; messages: unknown }

	beforeAll(async () => {
		await putKey('800', GOOD_KEY)
	})

	it('puts the prompt to OpenAI on the caller’s key, and answers its text', async () => {
		const res = await chat('800')
		expect(res.status).toBe(200)
		const text = await res.text()
		expect(text).not.toContain(GOOD_KEY)
		expect(JSON.parse(text)).toEqual({
			Value: { AIResponse: ['Nice mittens, Krampus.'], Cost: 0 },
			Success: true,
			Error: null,
			error_id: null,
		})

		expect((await lastOpenAiRequest())?.authorization).toBe(`Bearer ${GOOD_KEY}`)
		const sent = await sentToOpenAi()
		// `Model: null` is what the client sends: the server picks.
		expect(sent.model).toBe('gpt-4.1-mini')
		expect(sent.messages).toEqual([{ role: 'user', content: PROMPT }])
	})

	it('uses a model the request names, and its own for anything that is not one', async () => {
		await chat('800', { Model: 'gpt-5-mini', Prompt: PROMPT })
		expect((await sentToOpenAi()).model).toBe('gpt-5-mini')
		await chat('800', { Model: 'not a model\n', Prompt: PROMPT })
		expect((await sentToOpenAi()).model).toBe('gpt-4.1-mini')
		await chat('800', { Prompt: PROMPT })
		expect((await sentToOpenAi()).model).toBe('gpt-4.1-mini')
	})

	it('refuses a caller with no key, without calling OpenAI', async () => {
		const res = await chat('801')
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ Success: false, error_id: null, Value: null })
		expect(await lastOpenAiRequest()).toBeNull()
	})

	it.each([
		['no prompt', { Model: null }],
		['an empty prompt', { Model: null, Prompt: '  ' }],
		['a prompt that is not text', { Prompt: 42 }],
		['a malformed body', 'not json'],
	])('refuses %s, without calling OpenAI', async (_label, body) => {
		const res = await chat('800', body)
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ Success: false, Value: null })
		expect(await lastOpenAiRequest()).toBeNull()
	})

	it('passes OpenAI’s refusal on, without its message', async () => {
		const ring = (await parseKeyring(KEYRING))!
		await storeSealed(802, await sealKey(ring, 802, REVOKED_KEY))
		const text = await (await chat('802')).text()
		expect(text).not.toContain(REVOKED_KEY.slice(0, 12))
		const body = JSON.parse(text) as { Success: boolean; Error: string }
		expect(body.Success).toBe(false)
		expect(body.Error).toMatch(/rejected/)
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/chat`, { method: 'POST' })
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('POST /roomieai/describeimagefile', () => {
	const PROMPT =
		'This is a screen capture from RecRoom. Keep your response short.This is the question player is asking: "Is there a dart in front of me?".'
	// JPEG magic and a few bytes: the stub never decodes it.
	const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46])

	/** The form the client posts: `request.Prompt` and a JPEG named `file.bin`. */
	async function describeImageFile(sub: string, parts: { prompt?: string; file?: Blob } = {}) {
		const form = new FormData()
		const { prompt = PROMPT, file = new Blob([JPEG], { type: 'image/jpeg' }) } = parts
		if (prompt !== '') form.set('request.Prompt', prompt)
		if (file.size > 0) form.set('file', file, 'file.bin')
		return SELF.fetch(`${ORIGIN}/roomieai/describeimagefile`, {
			method: 'POST',
			headers: await bearer(sub, '20260323.14'),
			body: form,
		})
	}

	beforeAll(async () => {
		await putKey('700', GOOD_KEY)
	})

	it('puts the prompt and image to OpenAI on the caller’s key, and answers its text', async () => {
		const res = await describeImageFile('700')
		expect(res.status).toBe(200)
		const text = await res.text()
		expect(text).not.toContain(GOOD_KEY)
		expect(JSON.parse(text)).toEqual({
			Value: { AIResponse: ['Yes, a dart is right in front of you.'], Cost: 0 },
			Success: true,
			Error: null,
			error_id: null,
		})

		const sent = await lastOpenAiRequest()
		expect(sent?.authorization).toBe(`Bearer ${GOOD_KEY}`)
		const body = JSON.parse(sent!.body) as {
			model: string
			messages: Array<{ role: string; content: unknown[] }>
		}
		expect(body.model).toBe('gpt-4.1-mini')
		expect(body.messages).toEqual([
			{
				role: 'user',
				content: [
					{ type: 'text', text: PROMPT },
					{
						type: 'image_url',
						image_url: { url: `data:image/jpeg;base64,${btoa(String.fromCharCode(...JPEG))}` },
					},
				],
			},
		])
	})

	it('refuses a caller with no key, without calling OpenAI', async () => {
		const res = await describeImageFile('701')
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ Success: false, error_id: null, Value: null })
		expect(await lastOpenAiRequest()).toBeNull()
	})

	it.each([
		['no prompt', { prompt: '' }],
		['no file', { file: new Blob([]) }],
		['a file that is not an image', { file: new Blob(['hello'], { type: 'text/plain' }) }],
	])('refuses %s, without calling OpenAI', async (_label, parts) => {
		const res = await describeImageFile('700', parts)
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ Success: false, Value: null })
		expect(await lastOpenAiRequest()).toBeNull()
	})

	it('refuses a body that is not a form', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/describeimagefile`, {
			method: 'POST',
			headers: { ...(await bearer('700')), 'Content-Type': 'application/json' },
			body: '{}',
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ Success: false, Value: null })
	})

	it('passes OpenAI’s refusal on, without its message', async () => {
		const ring = (await parseKeyring(KEYRING))!
		await storeSealed(702, await sealKey(ring, 702, QUOTA_KEY))
		const body = (await (await describeImageFile('702')).json()) as {
			Success: boolean
			Error: string
		}
		expect(body.Success).toBe(false)
		expect(body.Error).toMatch(/credit/)
		expect(body.Error).not.toContain('exceeded')
	})

	it('401s without a bearer token', async () => {
		const res = await SELF.fetch(`${ORIGIN}/roomieai/describeimagefile`, { method: 'POST' })
		expect(res.status).toBe(401)
		expect(await res.text()).toBe('')
	})
})

describe('Roomie key re-sealing', () => {
	it('does not overwrite a key saved after the row it read', async () => {
		const ring = (await parseKeyring(KEYRING))!
		await storeSealed(611, await sealKey(ring, 611, GOOD_KEY))
		const stale = (await getRoomieKeyRow(env.DB, 611))!
		// A new key lands in between the read and the re-seal.
		await storeSealed(611, await sealKey(ring, 611, QUOTA_KEY))
		const wrote = await resealRoomieKeyRow(env.DB, 611, stale, await sealKey(ring, 611, GOOD_KEY))
		expect(wrote).toBe(false)
		expect(await openKey(ring, 611, (await getRoomieKeyRow(env.DB, 611))!)).toBe(QUOTA_KEY)
	})

	it('re-seals when nothing changed in between', async () => {
		const ring = (await parseKeyring(KEYRING))!
		await storeSealed(612, await sealKey(ring, 612, GOOD_KEY))
		const read = (await getRoomieKeyRow(env.DB, 612))!
		const fresh = await sealKey(ring, 612, GOOD_KEY)
		expect(await resealRoomieKeyRow(env.DB, 612, read, fresh)).toBe(true)
		expect(await openKey(ring, 612, (await getRoomieKeyRow(env.DB, 612))!)).toBe(GOOD_KEY)
	})
})

// Last: drops the table, then puts it back.
describe('before the ai migration has run', () => {
	it('treats a missing roomie_api_key table as no key, everywhere', async () => {
		await env.DB.prepare('DROP TABLE roomie_api_key').run()
		try {
			const access = await SELF.fetch(`${ORIGIN}/roomieai/user/access`, {
				headers: await bearer('620', '20260323.14'),
			})
			expect(access.status).toBe(200)
			expect(await access.json()).toMatchObject({ success: false })

			const status = await SELF.fetch(`${ORIGIN}/roomieai/key`, { headers: await bearer('620') })
			expect(status.status).toBe(200)
			expect(await status.json()).toMatchObject({ configured: false })

			const session = await openSession('620')
			expect(await session.json()).toMatchObject({ success: false, value: null })

			const save = await putKey('620', GOOD_KEY)
			expect(save.status).toBe(503)

			const removed = await SELF.fetch(`${ORIGIN}/roomieai/key`, {
				method: 'DELETE',
				headers: await bearer('620'),
			})
			expect(removed.status).toBe(200)
		} finally {
			for (const stmt of ROOMIE_API_KEY_SCHEMA_DDL) await env.DB.prepare(stmt).run()
		}
	})
})

describe('roomie-key sealing', () => {
	it('reads a bare base64 keyring as version 1', async () => {
		const ring = await parseKeyring(KEYRING)
		expect(ring?.current.version).toBe(1)
	})

	it('treats the first versioned entry as current and keeps the rest for opening', async () => {
		const older = (await parseKeyring(KEYRING))!
		const sealedOld = await sealKey(older, 9, GOOD_KEY)
		const newer = btoa(String.fromCharCode(...Array.from({ length: 32 }, (_, i) => 255 - i)))
		const ring = (await parseKeyring(`2:${newer}, 1:${KEYRING}`))!
		expect(ring.current.version).toBe(2)
		expect(await openKey(ring, 9, sealedOld)).toBe(GOOD_KEY)
		const sealedNew = await sealKey(ring, 9, GOOD_KEY)
		expect(sealedNew.keyVersion).toBe(2)
		expect(await openKey(ring, 9, sealedNew)).toBe(GOOD_KEY)
	})

	it.each([
		['empty', ''],
		['not base64', 'not-base64!!'],
		['the wrong length', btoa('too short')],
		['a bad version', `0:${KEYRING}`],
		['a duplicate version', `1:${KEYRING},1:${KEYRING}`],
	])('rejects a keyring that is %s', async (_label, secret) => {
		expect(await parseKeyring(secret)).toBeNull()
	})

	it('will not open a key for another account, or under a tampered version', async () => {
		const ring = (await parseKeyring(KEYRING))!
		const sealed = await sealKey(ring, 10, GOOD_KEY)
		expect(await openKey(ring, 11, sealed)).toBeNull()
		expect(await openKey(ring, 10, { ...sealed, keyVersion: 2 })).toBeNull()
		const flipped = Uint8Array.from(sealed.ciphertext)
		flipped[0] = flipped[0]! ^ 1
		expect(await openKey(ring, 10, { ...sealed, ciphertext: flipped })).toBeNull()
	})
})
