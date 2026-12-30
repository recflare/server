import { adminSecretsStore, env } from 'cloudflare:test'
import { exports } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
	ACCOUNT_IP_SCHEMA_DDL,
	addXp,
	applyLevelUps,
	AUDIT_LOG_SCHEMA_DDL,
	createImage,
	GAME_VERSION,
	getImageByName,
	grantInvention,
	IMAGE_SCHEMA_DDL,
	INVENTORY_INVENTION_SCHEMA_DDL,
	isImageNameDeleted,
	LEVEL_REQUIRED_XP,
	LEVEL_REWARDS,
	markPlayerImagesDeleted,
	MAX_LEVEL,
	MessageType,
	NOTIFICATION_SCHEMA_DDL,
	OUTFIT_SCHEMA_DDL,
	PRESENCE_SCHEMA_DDL,
	PRESENCE_TTL_SECONDS,
	PROGRESSION_SCHEMA_DDL,
	recordAccountIp,
	RELATIONSHIP_SCHEMA_DDL,
	ROOM_INSTANCE_SCHEMA_DDL,
	ROOM_SCHEMA_DDL,
	seedRoomWithSubRooms,
	SUBROOM_SCHEMA_DDL,
	SUPPORTED_GAME_VERSIONS,
} from '@repo/domain'

import '../../api.app'

import { PLATFORM_SCHEMA_DDL } from '../../../../auth/src/platform-db'
import { SCHEMA_DDL as MESSAGE_SCHEMA_DDL } from '../../../../chat/src/message-db'
import {
	createThread,
	postMessage,
	SYSTEM_SENDER_ID,
	THREAD_SCHEMA_DDL,
} from '../../../../chat/src/thread-db'
import { INVENTORY_CUSTOM_SCHEMA_DDL } from '../../../../econ/src/inventory-custom-db'
import priceCapSql from '../../../migrations/0032_custom_avatar_item_price_cap.sql?raw'
import inventionPriceCapSql from '../../../migrations/0033_invention_price_cap.sql?raw'
import { banEvasionMatch, linkedAccounts, resolveBan } from '../../bans-db'
import {
	createCustomAvatarItem,
	SCHEMA_DDL as CUSTOM_AVATAR_ITEM_SCHEMA_DDL,
	deleteCustomAvatarItem,
	getCustomAvatarItem,
	importCustomAvatarItem,
	MAX_PLAYER_ITEM_PRICE,
} from '../../custom-avatar-items-db'
import {
	customAvatarItemRowLiteral,
	storefrontCurrencies,
	withStorefrontCurrency,
} from '../../custom-avatar-items-load'
import {
	countGoing,
	SCHEMA_DDL as EVENTS_SCHEMA_DDL,
	FALLBACK_EVENT_IMAGE,
	getEventAttendees,
	getEventResponse,
} from '../../events-db'
import {
	addInventionVersion,
	backfillInventionBlobHash,
	editInvention,
	getInventionById,
	SCHEMA_DDL as INVENTIONS_SCHEMA_DDL,
	MAX_INVENTION_PRICE,
	MAX_INVENTION_VERSIONS,
	parsePermissionLevel,
} from '../../inventions-db'
import {
	banFromReport,
	createReport,
	getActiveBan,
	getBansInForce,
	getReportById,
	getReportsAgainst,
	getTopReported,
	isPlayerBanned,
	SCHEMA_DDL as REPORTS_SCHEMA_DDL,
	searchReports,
} from '../../reports-db'
import {
	CheerCategory,
	DAILY_CHEER_CREDIT,
	getCheerCredit,
	getReputation,
	SCHEMA_DDL as REPUTATION_SCHEMA_DDL,
	spendCheerCredit,
} from '../../reputation-db'
import { charadesWordsFor } from '../../routes/gameplay'
import { SCHEMA_DDL as VOTES_SCHEMA_DDL } from '../../votes-db'
import { getWarningsAgainst, SCHEMA_DDL as WARNINGS_SCHEMA_DDL } from '../../warnings-db'

import type { SavedImage } from '@repo/domain'
import type { Env } from '../../context'
import type { EventTag, PlayerEvent, PlayerEventEnvelope, PlayerEventResult } from '../../events-db'
import type {
	InventionSaveResult,
	InventionSaveV9Result,
	SavedInvention,
} from '../../inventions-db'

declare module 'cloudflare:test' {
	interface ProvidedEnv extends Env {}
}

const ORIGIN = 'https://example.com'

/** The PNG signature — the least an upload route accepts as an image. */
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** A PNG no other upload shares: uploadsaved refuses bytes it has already stored. */
const freshPng = () => new Uint8Array([...PNG_BYTES, ...crypto.getRandomValues(new Uint8Array(16))])

// `/api/rooms/v1/verifyRole` reads room roles from the shared recflare D1. Set
// up the schema (matching the rooms worker's migration) + a couple of rooms.
const TEST_ROOMS = [
	{
		RoomId: 2,
		Name: 'RecCenter',
		IsDorm: false,
		CreatorAccountId: 1,
		SubRooms: [{ SubRoomId: 2 }],
	},
	{
		// Owned by account 1; account 42 holds Role 30 (a co-owner) for verifyRole tests.
		RoomId: 3,
		Name: 'RoleRoom',
		IsDorm: false,
		CreatorAccountId: 1,
		SubRooms: [{ SubRoomId: 3 }],
		Roles: [{ AccountId: 42, Role: 30, LastChangedByAccountId: null, InvitedRole: 0 }],
	},
	{
		// The instant kick's room. Owned by account 42 (the default test token); 43 holds
		// Moderator (20) and 44 only Host (10) — the tier just below that gate. 45 is a
		// CoOwner (30), for `roomModKick`, which is gated on owners rather than moderators.
		RoomId: 4,
		Name: 'KickRoom',
		IsDorm: false,
		CreatorAccountId: 42,
		SubRooms: [{ SubRoomId: 4 }],
		Roles: [
			{ AccountId: 43, Role: 20, LastChangedByAccountId: null, InvitedRole: 0 },
			{ AccountId: 44, Role: 10, LastChangedByAccountId: null, InvitedRole: 0 },
			{ AccountId: 45, Role: 30, LastChangedByAccountId: null, InvitedRole: 0 },
		],
	},
]

beforeAll(async () => {
	// Seed the shared JWT signing key into the local Secrets Store so .get() resolves.
	await adminSecretsStore(env.JWT_SECRET).create('test-signing-key')
	// The rooms worker's schema (room + interaction) — reading a room aggregates its
	// cheer/favorite Stats from `interaction`, so both tables have to be here.
	for (const stmt of ROOM_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	// Subrooms live in their own table now; getRoomById hydrates from it, so create it and
	// split each seeded room's subrooms into it (mirrors the rooms worker's 0007 migration).
	for (const stmt of SUBROOM_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const r of TEST_ROOMS) await seedRoomWithSubRooms(env.DB, r as Record<string, unknown>)

	// Accounts table (matching the auth worker's migration) — uploadsaved records
	// profile thumbnails on the account row. Seed the account the test token (sub
	// 42) authenticates as.
	await env.DB.prepare(
		`CREATE TABLE IF NOT EXISTS account (
			data TEXT NOT NULL,
			account_id INTEGER GENERATED ALWAYS AS (json_extract(data, '$.accountId')) VIRTUAL,
			username_lower TEXT GENERATED ALWAYS AS (lower(json_extract(data, '$.username'))) VIRTUAL,
			signup_ip TEXT GENERATED ALWAYS AS (json_extract(data, '$.signupIp')) VIRTUAL,
			last_login_ip TEXT GENERATED ALWAYS AS (json_extract(data, '$.lastLoginIp')) VIRTUAL
		)`
	).run()
	await env.DB.prepare('INSERT OR IGNORE INTO account (data) VALUES (?1)')
		.bind(
			JSON.stringify({ accountId: 42, username: 'Tester', profileImage: 'DefaultProfileImage.jpg' })
		)
		.run()
	// Every address an account has been seen from (owned by auth) — the ban-evasion IP arm
	// reads it beside the blob's two fields.
	for (const stmt of ACCOUNT_IP_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Images table (owned by the img worker) — uploadsaved records a row here.
	for (const stmt of IMAGE_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of AUDIT_LOG_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Relationships table (owned by the api worker) — friendship endpoints use it.
	for (const stmt of RELATIONSHIP_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Presence (owned by the rooms worker) — the online-friend count joins onto it.
	for (const stmt of PRESENCE_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Room instances (owned by the rooms worker) — the instant kick resolves the game
	// session it is given to the room whose staff may kick from it.
	for (const stmt of ROOM_INSTANCE_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Outfit table (owned by the econ worker) — /outfits/me reads and writes slot 0.
	for (const stmt of OUTFIT_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Inventions table (owned by the api worker) — invention save/mine use it.
	for (const stmt of INVENTIONS_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Bought-invention ownership (owned by the econ worker) — `v2/mine` folds it in.
	for (const stmt of INVENTORY_INVENTION_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of PROGRESSION_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Reports table (owned by the api worker) — player reports are recorded here.
	for (const stmt of REPORTS_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	// Vote-to-kick ballots (owned by the api worker) — one row per vote cast.
	for (const stmt of VOTES_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	// Platform identity links (owned by the auth worker) — the sharp arm of the
	// ban-evasion resolution matches on them.
	for (const stmt of PLATFORM_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of INVENTORY_CUSTOM_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Warnings table (owned by the api worker) — moderator-issued warnings land here.
	for (const stmt of WARNINGS_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Player events table (owned by the api worker) — scheduled events live here.
	for (const stmt of EVENTS_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Reputation + cheer credit (owned by the api worker) — cheering writes both.
	for (const stmt of REPUTATION_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Custom avatar items (owned by the api worker).
	for (const stmt of CUSTOM_AVATAR_ITEM_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// The message store (owned by the api worker) — the inbox reads it and every send
	// writes to it.
	for (const stmt of NOTIFICATION_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// Chat messages and thread membership (owned by the chat worker) — a chat report reads
	// the reported player off the message, and gates on the reporter being in its thread.
	for (const stmt of MESSAGE_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of THREAD_SCHEMA_DDL) await env.DB.prepare(stmt).run()
})

// Mint a token the way the `auth` worker does, signing with the shared test key seeded into the JWT_SECRET store, so the
// api worker's validation accepts it. Kept inline to avoid a cross-package import.
const TEST_SECRET = 'test-signing-key'

function b64url(input: ArrayBuffer | string): string {
	const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// `roles` mints the `role` claim the auth worker stamps from an account's flags; left
// off, the token carries none, which is what a plain player's looks like to the
// role-gated routes. `version` mints the `rn.ver` claim auth stamps from the build the
// client posted at login; left off, the token carries none, like one issued before the
// claim existed. `plus` mints the `rn.plus` claim auth stamps from `account.hasPlus`.
async function bearer(
	sub = '42',
	roles?: string[],
	version?: string,
	plus?: boolean,
	platform?: number
): Promise<Record<string, string>> {
	const now = Math.floor(Date.now() / 1000)
	const signingInput = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(
		JSON.stringify({
			sub,
			exp: now + 3600,
			...(roles && { role: roles }),
			...(version && { 'rn.ver': version }),
			...(plus && { 'rn.plus': true }),
			...(platform !== undefined && { 'rn.plat': String(platform) }),
		})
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

/** Base64 SHA-256 — the form an invention version's `BlobHash` takes. */
async function base64Sha256(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes)
	return btoa(String.fromCharCode(...new Uint8Array(digest)))
}

describe('public endpoints', () => {
	test('GET /api/config/v1/amplitude', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/config/v1/amplitude`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			AmplitudeKey: '',
			UseRudderStack: false,
			RudderStackKey: '',
			UseStatSig: false,
			StatSigKey: '',
			StatSigEnvironment: 0,
		})
	})

	test('GET /api/config/v1/azurespeech', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/config/v1/azurespeech`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			Key: 'dce8de5b297747d9b5bddcc7f19e8c5b',
			Region: 'eastus',
			Enabled: false,
		})
	})

	test('GET /api/config/v1/backtrace', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/config/v1/backtrace`)
		expect(res.status).toBe(200)
		const body = (await res.json()) as { ReportBudget: number; VersionRegex: string }
		expect(body).toMatchObject({ ReportBudget: 0, ANRThresholdMs: 0, VersionRegex: '' })
	})

	test('GET /api/versioncheck/v4 reports current for the matching build', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4?v=${GAME_VERSION}`)
		expect(await res.json()).toMatchObject({ VersionStatus: 0 })
	})

	test('GET /api/versioncheck/v4 reports current for every supported build', async () => {
		for (const version of SUPPORTED_GAME_VERSIONS) {
			const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4?v=${version}`)
			expect(await res.json(), version).toMatchObject({ VersionStatus: 0 })
		}
	})

	test('GET /api/versioncheck/v4 ignores the point release: every .NN of a supported build is current', async () => {
		// The list holds bare dates; the client reports `YYYYMMDD.NN`, and the `.NN` is a
		// same-day rebuild of the same build. All of these are the beta build.
		for (const version of ['20250718.01', '20250718.2', '20250718', '20250718.99']) {
			const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4?v=${version}`)
			expect(await res.json(), version).toMatchObject({ VersionStatus: 0 })
		}
		// ...and a point release of a build that ISN'T supported is still not.
		const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4?v=19990101.01`)
		expect(await res.json()).toMatchObject({ VersionStatus: 1 })
	})

	test('GET /api/versioncheck/v4 flags a mismatched build', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4?v=19990101`)
		expect(await res.json()).toMatchObject({ VersionStatus: 1 })
	})

	test('GET /api/versioncheck/v4 flags a client that sends no build', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4`)
		expect(await res.json()).toMatchObject({ VersionStatus: 1 })
	})

	// The list is the operator's SUPPORTED_GAME_VERSIONS var when set, plus every build
	// under rollout (ROLLOUT_GAME_VERSIONS) — the same lists `auth` gates tokens on, so a
	// build told to update here is refused there too.
	test('GET /api/versioncheck/v4 reads the lists from vars', async () => {
		const status = async (version: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/v4?v=${version}`)
			return ((await res.json()) as { VersionStatus: number }).VersionStatus
		}
		const originals = {
			SUPPORTED_GAME_VERSIONS: env.SUPPORTED_GAME_VERSIONS,
			ROLLOUT_GAME_VERSIONS: env.ROLLOUT_GAME_VERSIONS,
		}
		try {
			// Forced upgrade: the 2025 build drops out, every point release of it.
			env.SUPPORTED_GAME_VERSIONS = '20230414,20260323'
			expect(await status('20250718.01')).toBe(1)
			expect(await status('20250718')).toBe(1)
			expect(await status(GAME_VERSION)).toBe(0)
			expect(await status('20260323.14')).toBe(0)
			// Alphas not named in the var are gone too: the var replaces the default list.
			expect(await status('20231207')).toBe(1)

			// A build under rollout is current even when the var omits it: who may sign in on
			// it is `auth`'s call, and the version check must not send a supporter to update.
			env.SUPPORTED_GAME_VERSIONS = '20230414'
			expect(await status('20260323.14')).toBe(0)
			env.ROLLOUT_GAME_VERSIONS = 'off'
			expect(await status('20260323.14')).toBe(1)
			env.ROLLOUT_GAME_VERSIONS = '20250718'
			expect(await status('20250718.01')).toBe(0)

			// Entries are builds: a copied point release matches, and `off` empties the list.
			env.ROLLOUT_GAME_VERSIONS = undefined
			env.SUPPORTED_GAME_VERSIONS = '20250718.01'
			expect(await status('20250718.2')).toBe(0)
			expect(await status(GAME_VERSION)).toBe(1)
			env.SUPPORTED_GAME_VERSIONS = 'off'
			env.ROLLOUT_GAME_VERSIONS = 'off'
			for (const version of SUPPORTED_GAME_VERSIONS) expect(await status(version), version).toBe(1)

			// Blank is unset: the default list.
			env.SUPPORTED_GAME_VERSIONS = ''
			env.ROLLOUT_GAME_VERSIONS = ''
			for (const version of SUPPORTED_GAME_VERSIONS) expect(await status(version), version).toBe(0)
		} finally {
			env.SUPPORTED_GAME_VERSIONS = originals.SUPPORTED_GAME_VERSIONS
			env.ROLLOUT_GAME_VERSIONS = originals.ROLLOUT_GAME_VERSIONS
		}
	})

	// Two catalogs, picked off the token's `rn.ver`: a build newer than GAME_VERSION gets
	// the 2025 one. `Avatars.AdvancedFaceCustomizationEnabled` is a key only that catalog
	// has, so its presence identifies which body was served.
	const gameConfigKeys = async (version?: string) => {
		const res = await exports.default.fetch(`${ORIGIN}/api/gameconfigs/v1/all`, {
			headers: version === undefined ? {} : await bearer('42', undefined, version),
		})
		expect(res.status).toBe(200)
		return new Set(((await res.json()) as Array<{ Key: string }>).map((e) => e.Key))
	}
	const KEY_2025_ONLY = 'Avatars.AdvancedFaceCustomizationEnabled'

	test('GET /api/gameconfigs/v1/all enables world-marker beacons for every newer-client account', async () => {
		for (const version of ['20260323.14', '20250718.01']) {
			for (const accountId of ['42', '43']) {
				const res = await exports.default.fetch(`${ORIGIN}/api/gameconfigs/v1/all`, {
					headers: await bearer(accountId, undefined, version),
				})
				const entries = (await res.json()) as Array<{
					Key: string
					Value: string
					ActiveExperiments: string | null
				}>
				const configs = Object.fromEntries(entries.map((entry) => [entry.Key, entry]))
				for (const key of [
					'BeaconMVPEnabled',
					'AllowVRPlayerBeaconControls',
					'ReceiveAnnouncement',
				]) {
					expect(configs[`Retention.Coordinate.${key}`]).toMatchObject({
						Value: 'true',
						ActiveExperiments: null,
					})
				}
				expect(configs['Retention.Coordinate.BeaconDurationS']).toMatchObject({
					Value: '8',
					ActiveExperiments: null,
				})
				expect(configs['Retention.Coordinate.BeaconBeaconDurationS']).toBeUndefined()
				expect(
					entries.some(
						(entry) =>
							entry.Key.startsWith('Retention.Coordinate.') &&
							entry.ActiveExperiments?.includes('retention_2024q4_coordinate_')
					)
				).toBe(false)
			}
		}
	})

	test('GET /api/gameconfigs/v1/all configures RecCenter door labels only for 2026', async () => {
		for (const version of [undefined, '20230414', '20250718.01', '20260323.14', '20260323.15']) {
			const res = await exports.default.fetch(`${ORIGIN}/api/gameconfigs/v1/all`, {
				headers: version ? await bearer('42', undefined, version) : {},
			})
			expect(res.status).toBe(200)
			const entries = (await res.json()) as Array<{ Key: string; Value: string }>
			for (const key of [
				'Door.Dormroom.Query',
				'Door.Dormroom.Title',
				'LiveOps.DormExit.CustomDisplayName',
				'LiveOps.DormExit.CustomInteractionLabel',
			]) {
				const matches = entries.filter((e) => e.Key === key)
				if (version?.startsWith('20260323') || (!version && key.startsWith('LiveOps.DormExit.'))) {
					expect(matches).toHaveLength(1)
					expect(matches[0]?.Value).toBe('^RecCenter')
				} else {
					const expected =
						key === 'Door.Dormroom.Query' ? '' : key === 'Door.Dormroom.Title' ? 'EXIT' : undefined
					expect(matches[0]?.Value).toBe(expected)
				}
			}
		}
	})

	test('GET /api/gameconfigs/v1/all bootstraps only DormExit settings before login', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/gameconfigs/v1/all`)
		expect(res.status).toBe(200)
		const entries = (await res.json()) as Array<{ Key: string; Value: string }>
		const configs = Object.fromEntries(entries.map((e) => [e.Key, e.Value]))
		expect(configs['LiveOps.DormExit.DefaultToWatch']).toBe('false')
		expect(configs['LiveOps.DormExit.CustomTargetRoom']).toBe('RecCenter')
		expect(configs['LiveOps.DormExit.SettingsOptionLabel']).toBe('^RecCenter')
		expect(entries.filter((e) => e.Key.startsWith('LiveOps.DormExit.'))).toHaveLength(5)
		expect(configs[KEY_2025_ONLY]).toBeUndefined()
		expect(configs['RoomieAI.System.Enabled']).toBeUndefined()
	})

	test('GET /api/gameconfigs/v1/all enables Roomie only for a player who turned it on', async () => {
		const configsFor = async (accountId: string, version: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/gameconfigs/v1/all`, {
				headers: await bearer(accountId, undefined, version),
			})
			expect(res.status).toBe(200)
			const entries = (await res.json()) as Array<{ Key: string; Value: string }>
			expect(entries.filter((entry) => entry.Key === 'RoomieAI.System.Enabled')).toHaveLength(1)
			return Object.fromEntries(entries.map((entry) => [entry.Key, entry.Value]))
		}
		await env.RECFLARE_PLAYER_SETTINGS.put(
			'player:4301',
			JSON.stringify({ 'Recroom.OOBE': '77', 'Recflare.Roomie.Enabled': 'true' })
		)
		await env.RECFLARE_PLAYER_SETTINGS.put(
			'player:4302',
			JSON.stringify({ 'Recflare.Roomie.Enabled': 'false' })
		)
		// Any point release of the one Roomie build, and both fallback gates either way.
		for (const version of ['20260323', '20260323.01', '20260323.14']) {
			const on = await configsFor('4301', version)
			expect(on['RoomieAI.System.Enabled'], version).toBe('true')
			expect(on['RoomieAI.SupportNoAIMode']).toBe('true')
			expect(on['RoomieAI.SupportLowEnergyMode']).toBe('true')
			// Turned off, or never touched the switch (no settings at all): no Roomie.
			for (const accountId of ['4302', '4303']) {
				const off = await configsFor(accountId, version)
				expect(off['RoomieAI.System.Enabled'], version).toBe('False')
				expect(off['RoomieAI.SupportNoAIMode']).toBe('true')
				expect(off['RoomieAI.SupportLowEnergyMode']).toBe('true')
			}
		}
		// Every other build has no Roomie, whatever its player's setting.
		for (const version of ['20250718.01', '20250424.01', '20231207']) {
			expect((await configsFor('4301', version))['RoomieAI.System.Enabled'], version).toBe('False')
		}
	})

	test('GET /api/gameconfigs/v1/all serves the 2025 catalog to a newer build', async () => {
		for (const version of ['20260323.14', '20250718.01', '20250424.01', '20231207']) {
			expect(await gameConfigKeys(version), version).toContain(KEY_2025_ONLY)
		}
	})

	test('GET /api/gameconfigs/v1/all serves the 2023 catalog to the target build', async () => {
		expect(await gameConfigKeys(GAME_VERSION)).not.toContain(KEY_2025_ONLY)
		// A same-day point release of the target is the target build: compared as a build,
		// not as a string that happens to sort after `20230414`.
		expect(await gameConfigKeys(`${GAME_VERSION}.01`)).not.toContain(KEY_2025_ONLY)
	})

	test('GET /api/gameconfigs/v1/all serves the 2023 catalog to an older build', async () => {
		expect(await gameConfigKeys('20220101')).not.toContain(KEY_2025_ONLY)
	})

	test('GET /api/gameconfigs/v1/all falls back to the 2023 catalog without a token', async () => {
		// No token, and a token with no `rn.ver`: neither is evidence of a newer client, so
		// both get the body this route has always served.
		expect(await gameConfigKeys()).not.toContain(KEY_2025_ONLY)
		const res = await exports.default.fetch(`${ORIGIN}/api/gameconfigs/v1/all`, {
			headers: await bearer('42'),
		})
		expect(((await res.json()) as Array<{ Key: string }>).map((e) => e.Key)).not.toContain(
			KEY_2025_ONLY
		)
	})

	test('GET /api/versioncheck/islandedversions is empty', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/versioncheck/islandedversions`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('GET /api/relationships/v2/get returns empty array for a player with none', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/relationships/v2/get`, {
			headers: await bearer('99999'),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('GET /api/playerReputation/v1/:id echoes the id', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/playerReputation/v1/99`)
		expect(await res.json()).toMatchObject({ AccountId: 99, CheerCredit: 20 })
	})

	test('GET /api/playerReputation/v2/bulk?id= returns a reputation per id', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/playerReputation/v2/bulk?id=1380`)
		expect(res.status).toBe(200)
		// The full reputation shape the client expects, field for field.
		expect(await res.json()).toEqual([
			{
				AccountId: 1380,
				IsCheerful: true,
				Noteriety: 0,
				SelectedCheer: 0,
				CheerCredit: 20,
				CheerGeneral: 0,
				CheerHelpful: 0,
				CheerCreative: 0,
				CheerGreatHost: 0,
				CheerSportsman: 0,
				SubscriberCount: 0,
				SubscribedCount: 0,
			},
		])

		const many = await exports.default.fetch(`${ORIGIN}/api/playerReputation/v2/bulk?id=1&id=2`)
		const reps = (await many.json()) as Array<{ AccountId: number }>
		expect(reps.map((r) => r.AccountId)).toEqual([1, 2])
	})

	// Cheering: `POST /api/PlayerCheer/v1/create`. The giver comes from the token, so these
	// use ids of their own (71xx) rather than the shared 42 — a spent credit is durable
	// state, and the reputation reads above assert all-zero records.
	const cheer = async (fields: Record<string, string>, sub = '7100') =>
		exports.default.fetch(`${ORIGIN}/api/PlayerCheer/v1/create`, {
			method: 'POST',
			headers: {
				...(await bearer(sub)),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(fields),
		})

	const reputationOf = async (id: number) =>
		(await (await exports.default.fetch(`${ORIGIN}/api/playerReputation/v1/${id}`)).json()) as {
			CheerCredit: number
			CheerGeneral: number
			CheerHelpful: number
		}

	test('a cheer counts on the target and spends the giver’s credit', async () => {
		// The body the client posts, verbatim from the live request.
		const res = await cheer({
			PlayerIdTo: '7101',
			CheerCategory: '0',
			RoomId: '112',
			Anonymous: 'False',
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ Success: true, Message: null })

		// The target's counter moved and nothing else did — in particular their OWN credit is
		// untouched, since receiving a cheer doesn't pay for giving one.
		expect(await reputationOf(7101)).toMatchObject({
			CheerGeneral: 1,
			CheerHelpful: 0,
			CheerCredit: DAILY_CHEER_CREDIT,
		})
		// The giver paid, and has no counters of their own.
		expect(await reputationOf(7100)).toMatchObject({
			CheerGeneral: 0,
			CheerCredit: DAILY_CHEER_CREDIT - 1,
		})
	})

	test('each category counts into its own column', async () => {
		for (const category of [
			CheerCategory.General,
			CheerCategory.Helpful,
			CheerCategory.Sportmanship,
			CheerCategory.GreatHost,
			CheerCategory.Creative,
		]) {
			expect(
				(await cheer({ PlayerIdTo: '7102', CheerCategory: String(category) }, '7103')).status
			).toBe(200)
		}
		expect(await getReputation(env.DB, 7102)).toEqual({
			AccountId: 7102,
			IsCheerful: true,
			Noteriety: 0,
			SelectedCheer: 0,
			CheerCredit: DAILY_CHEER_CREDIT,
			CheerGeneral: 1,
			CheerHelpful: 1,
			CheerCreative: 1,
			CheerGreatHost: 1,
			CheerSportsman: 1,
			SubscriberCount: 0,
			SubscribedCount: 0,
		})
	})

	test('a cheer the server can’t count is refused before it costs anything', async () => {
		// Each refusal answers 200 with the reason — the client shows `Message` — and none of
		// them may take a credit off the caller, which is what the closing assertion checks.
		for (const [fields, Message] of [
			[{ PlayerIdTo: '7105' }, 'CheerCategory is not a cheer category'],
			// -1 is the enum's `None`: a real member, but not a counter.
			[{ PlayerIdTo: '7105', CheerCategory: '-1' }, 'CheerCategory is not a cheer category'],
			[{ PlayerIdTo: '7105', CheerCategory: '5' }, 'CheerCategory is not a cheer category'],
			[{ CheerCategory: '0' }, 'PlayerIdTo is required'],
			[{ PlayerIdTo: '7104', CheerCategory: '0' }, 'You cannot cheer yourself'],
		] as Array<[Record<string, string>, string]>) {
			const res = await cheer(fields, '7104')
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ Success: false, Message })
		}
		expect(await getCheerCredit(env.DB, 7104)).toBe(DAILY_CHEER_CREDIT)
		expect(await reputationOf(7105)).toMatchObject({ CheerGeneral: 0 })
	})

	test('the cheer frame plays in front of the whole room instance', async () => {
		// Presence is written by the `match` worker; seeded straight into the table here.
		// 7108 (the giver), 7109 (the target) and 7120 (a bystander) share instance 8800;
		// 7121 stands in a different instance and must hear nothing.
		const standIn = async (accountId: number, roomInstanceId: number | null) =>
			env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
				.bind(
					JSON.stringify({
						accountId,
						roomInstance: roomInstanceId === null ? null : { roomInstanceId, roomId: 112 },
						statusVisibility: 0,
						deviceClass: 0,
						vrMovementMode: 0,
						platform: 0,
						appVersion: GAME_VERSION,
						expiresAt: Math.floor(Date.now() / 1000) + PRESENCE_TTL_SECONDS,
					})
				)
				.run()

		// The notify DO is stubbed to record every notifyPlayer / notifyPlayersEphemeral call
		// (see vitest.config).
		const cheerHub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		const framesFor = async (anonymous: string) => {
			await cheerHub().fetch('http://do/all', { method: 'DELETE' })
			expect(
				(
					await cheer(
						{ PlayerIdTo: '7109', CheerCategory: '10', RoomId: '112', Anonymous: anonymous },
						'7108'
					)
				).status
			).toBe(200)
			return (await (await cheerHub().fetch('http://do/all')).json()) as Array<{
				playerId?: number
				playerIds?: number[]
				ephemeral?: boolean
				notificationType: string
				data: Record<string, unknown>
			}>
		}

		for (const id of [7108, 7109, 7120]) await standIn(id, 8800)
		await standIn(7121, 8801)

		// A signed cheer. Four sends: the PlayerCheer message that plays the cheer on the
		// target's client, then the ReputationUpdate for the target durably, the rest of their
		// instance ephemerally, and the giver's own credit refresh.
		const all = await framesFor('False')
		expect(all).toHaveLength(4)
		expect(all[0]).toMatchObject({
			playerId: 7109,
			notificationType: 2, // NotificationType.MessageReceived
			data: { FromPlayerId: 7108, ToPlayerId: 7109, Type: MessageType.PlayerCheer, Data: '10' },
		})
		expect(all[0]!.ephemeral).toBeFalsy()
		const signed = all.slice(1)
		expect(signed.every((f) => f.notificationType === 'ReputationUpdate')).toBe(true)

		// `AccountId` is who the frame is ABOUT, not who it goes to — the room hears about
		// 7109. The frame is 7109's RECORD: `SelectedCheer` is their pinned cheer (none), not
		// the category just given, and `IsCheerful` is the profile flag — the message above
		// is what plays the cheer.
		const played = {
			AccountId: 7109,
			IsCheerful: true,
			SelectedCheer: 0,
			CheerHelpful: 1,
		}
		expect(signed[0]).toMatchObject({ playerId: 7109, data: played })
		// The bystander and the giver see it; the target is not in the room list (they got
		// the durable copy), and 7121 is in another instance entirely.
		expect(signed[1]).toMatchObject({ playerIds: [7108, 7120], ephemeral: true, data: played })

		// The giver's second frame is about THEM: their record with the spent credit.
		expect(signed[2]).toMatchObject({
			playerId: 7108,
			data: {
				AccountId: 7108,
				IsCheerful: true,
				SelectedCheer: 0,
				CheerCredit: DAILY_CHEER_CREDIT - 1,
			},
		})

		// An anonymous cheer reaches exactly the same people and moves the same counter —
		// it just doesn't announce who gave it: the message is the anonymous type from
		// sender 0. The reputation frames are the same records as before.
		const allAnonymous = await framesFor('True')
		expect(allAnonymous).toHaveLength(4)
		expect(allAnonymous[0]).toMatchObject({
			playerId: 7109,
			notificationType: 2, // NotificationType.MessageReceived
			data: {
				FromPlayerId: 0,
				ToPlayerId: 7109,
				Type: MessageType.PlayerCheerAnonymous,
				Data: '10',
			},
		})
		const anonymous = allAnonymous.slice(1)
		expect(anonymous[0]).toMatchObject({
			playerId: 7109,
			data: { AccountId: 7109, IsCheerful: true, SelectedCheer: 0, CheerHelpful: 2 },
		})
		expect(anonymous[1]).toMatchObject({ playerIds: [7108, 7120], data: { IsCheerful: true } })

		// The frame carries only the fields the client's decoder has — no Noteriety or
		// subscriber counts, which live on the profile DTO alone.
		expect(Object.keys(anonymous[0]!.data).sort()).toEqual([
			'AccountId',
			'CheerCreative',
			'CheerCredit',
			'CheerGeneral',
			'CheerGreatHost',
			'CheerHelpful',
			'CheerSportsman',
			'IsCheerful',
			'SelectedCheer',
		])
	})

	test('a cheer with no room instance still reaches the player cheered', async () => {
		// Cheering from a profile screen: the giver has lobby presence (roomInstance null),
		// so there is no audience — but the target's own frame is not the room's to lose.
		await env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					accountId: 7130,
					roomInstance: null,
					statusVisibility: 0,
					deviceClass: 0,
					vrMovementMode: 0,
					platform: 0,
					appVersion: GAME_VERSION,
					expiresAt: Math.floor(Date.now() / 1000) + PRESENCE_TTL_SECONDS,
				})
			)
			.run()
		const cheerHub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		await cheerHub().fetch('http://do/all', { method: 'DELETE' })

		expect((await cheer({ PlayerIdTo: '7131', CheerCategory: '40' }, '7130')).status).toBe(200)

		const frames = (await (await cheerHub().fetch('http://do/all')).json()) as Array<{
			playerId?: number
			ephemeral?: boolean
			data: Record<string, unknown>
		}>
		// Three sends — the target's cheer message and reputation, then the giver's
		// reputation — all durable and all addressed: nothing was broadcast.
		expect(frames.map((f) => f.playerId)).toEqual([7131, 7131, 7130])
		expect(frames.some((f) => f.ephemeral)).toBe(false)
		expect(frames[0]!.data).toMatchObject({
			ToPlayerId: 7131,
			Type: MessageType.PlayerCheer,
			Data: '40',
		})
		expect(frames[1]!.data).toMatchObject({ AccountId: 7131, CheerCreative: 1 })
	})

	test('SetSelectedCheer pins a cheer to the profile and pushes the record', async () => {
		const pin = async (CheerCategory: string, sub: string) =>
			exports.default.fetch(`${ORIGIN}/api/PlayerCheer/v1/SetSelectedCheer`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ CheerCategory }),
			})
		const hub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		await hub().fetch('http://do/all', { method: 'DELETE' })

		// 7140 has never been cheered — pinning still works, creating their row.
		const res = await pin(String(CheerCategory.GreatHost), '7140')
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ Success: true, Message: null })
		expect(await getReputation(env.DB, 7140)).toMatchObject({
			SelectedCheer: CheerCategory.GreatHost,
			IsCheerful: true,
			CheerGreatHost: 0,
		})
		const frames = (await (await hub().fetch('http://do/all')).json()) as Array<{
			playerId?: number
			data: Record<string, unknown>
		}>
		expect(frames).toHaveLength(1)
		expect(frames[0]).toMatchObject({
			playerId: 7140,
			data: { AccountId: 7140, SelectedCheer: CheerCategory.GreatHost },
		})

		// The pin survives a cheer landing on the row, and a cheer's frame carries it.
		expect((await cheer({ PlayerIdTo: '7140', CheerCategory: '0' }, '7141')).status).toBe(200)
		expect(await reputationOf(7140)).toMatchObject({ CheerGeneral: 1 })
		expect(await getReputation(env.DB, 7140)).toMatchObject({
			SelectedCheer: CheerCategory.GreatHost,
		})

		// -1 (`None`) unpins, read back as 0; a made-up category is refused.
		expect(await (await pin('-1', '7140')).json()).toEqual({ Success: true, Message: null })
		expect(await getReputation(env.DB, 7140)).toMatchObject({ SelectedCheer: 0 })
		expect(await (await pin('7', '7140')).json()).toEqual({
			Success: false,
			Message: 'CheerCategory is not a cheer category',
		})
		expect(await pin('0', '7140').then((r) => r.status)).toBe(200)
		expect(
			(
				await exports.default.fetch(`${ORIGIN}/api/PlayerCheer/v1/SetSelectedCheer`, {
					method: 'POST',
					body: new URLSearchParams({ CheerCategory: '0' }),
				})
			).status
		).toBe(401)
	})

	test('employee badge is selectable only by a verified developer and remains a pin, not a giveable cheer', async () => {
		const pin = async (roles: string[]) =>
			exports.default.fetch(`${ORIGIN}/api/PlayerCheer/v1/SetSelectedCheer`, {
				method: 'POST',
				headers: await bearer('7145', roles),
				body: new URLSearchParams({ CheerCategory: '9000' }),
			})
		expect(await (await pin(['gameClient'])).json()).toMatchObject({ Success: false })
		expect((await getReputation(env.DB, 7145)).SelectedCheer).toBe(0)
		expect(await (await pin(['developer'])).json()).toMatchObject({ Success: true })
		expect((await getReputation(env.DB, 7145)).SelectedCheer).toBe(9000)
		expect(
			await (await cheer({ PlayerIdTo: '7146', CheerCategory: '9000' }, '7145')).json()
		).toMatchObject({ Success: false })
	})
	test('cheering needs a token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/PlayerCheer/v1/create`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ PlayerIdTo: '7101', CheerCategory: '0' }),
		})
		expect(res.status).toBe(401)
	})

	test('the daily credit runs out and refills a day after the FIRST cheer', async () => {
		// Driven through spendCheerCredit with an injected clock: burning 20 cheers over HTTP
		// says nothing more than this does, and the rollover can't be tested any other way.
		const start = new Date('2026-08-25T09:00:00.000Z')
		const at = (hours: number) => new Date(start.getTime() + hours * 60 * 60 * 1000)

		// The first spend opens the window; the credit counts down to nothing.
		for (let spent = 1; spent <= DAILY_CHEER_CREDIT; spent++) {
			// Spread across the window — spending inside it must not slide the deadline.
			expect(await spendCheerCredit(env.DB, 7110, at(spent === 1 ? 0 : 12))).toBe(
				DAILY_CHEER_CREDIT - spent
			)
		}
		expect(await spendCheerCredit(env.DB, 7110, at(12))).toBeNull()
		expect(await getCheerCredit(env.DB, 7110, at(12))).toBe(0)

		// 23 hours in, still empty: the window is measured from the first cheer, not the last.
		expect(await spendCheerCredit(env.DB, 7110, at(23))).toBeNull()

		// A day after that first cheer it refills — lazily, on the spend itself, so nothing
		// has to run on a schedule.
		expect(await getCheerCredit(env.DB, 7110, at(24.5))).toBe(DAILY_CHEER_CREDIT)
		expect(await spendCheerCredit(env.DB, 7110, at(24.5))).toBe(DAILY_CHEER_CREDIT - 1)
		expect(await getCheerCredit(env.DB, 7110, at(25))).toBe(DAILY_CHEER_CREDIT - 1)
	})

	test('a player out of credit is refused, and the target keeps their counters', async () => {
		// Empty 7106's credit directly, then try to cheer over HTTP.
		for (let i = 0; i < DAILY_CHEER_CREDIT; i++) await spendCheerCredit(env.DB, 7106)
		const res = await cheer({ PlayerIdTo: '7107', CheerCategory: '10' }, '7106')
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			Success: false,
			Message: 'You are out of cheers for today',
		})
		expect(await reputationOf(7107)).toMatchObject({ CheerHelpful: 0 })
	})

	test('GET /api/activities/charades/v1/words/Charades returns the word bank', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/activities/charades/v1/words/Charades`)
		expect(res.status).toBe(200)
		const words = (await res.json()) as Array<{ Id: number; Difficulty: number; EN_US: string }>
		expect(Array.isArray(words)).toBe(true)
		expect(words.length).toBeGreaterThan(0)
		// Which bank that is depends on the day — the April Fools list replaces the ordinary
		// one on April 1st — so compare against the same selector the route uses rather than
		// hard-coding a word here. The two banks' contents are pinned below.
		expect(words).toEqual(charadesWordsFor())
	})

	test('serves the April Fools charades words on April 1st and the ordinary list otherwise', () => {
		// A replacement, not an addition: the joke list stands alone for the day, and its ids
		// start past the end of the ordinary one rather than overlapping it.
		const april = charadesWordsFor(new Date('2026-04-01T12:00:00Z'))
		expect(april[0]).toEqual({ Id: 1258, Difficulty: 10, EN_US: 'Nothing' })

		const ordinary = charadesWordsFor(new Date('2026-04-02T12:00:00Z'))
		expect(ordinary[0]).toEqual({ Id: 1, Difficulty: 0, EN_US: 'David Bowie' })
		expect(ordinary.some((w) => w.Id === april[0].Id)).toBe(false)

		// Every other day gets the ordinary list, including the edges of April 1 UTC and the
		// first of other months.
		expect(charadesWordsFor(new Date('2026-03-31T23:59:59Z'))).toBe(ordinary)
		expect(charadesWordsFor(new Date('2026-04-02T00:00:00Z'))).toBe(ordinary)
		expect(charadesWordsFor(new Date('2026-05-01T12:00:00Z'))).toBe(ordinary)
		expect(charadesWordsFor(new Date('2026-01-01T12:00:00Z'))).toBe(ordinary)

		// The window is the whole of April 1 in UTC, not local time.
		expect(charadesWordsFor(new Date('2026-04-01T00:00:00Z'))).toBe(april)
		expect(charadesWordsFor(new Date('2026-04-01T23:59:59Z'))).toBe(april)
	})

	// A fixed list, in render order — the client shows the buttons in the order they
	// arrive, so the order is part of the contract, not just the contents.
	test('GET /api/PlayerReporting/v1/voteToKickReasons serves the reasons in order', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/voteToKickReasons`, {
			headers: await bearer(),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([
			{ Reason: 'Discriminatory language', ReportCategory: 102 },
			{ Reason: 'Discriminatory behavior', ReportCategory: 102 },
			{ Reason: 'Threats or encouraging suicide', ReportCategory: 102 },
			{ Reason: 'Toxic behavior', ReportCategory: 102 },
			{ Reason: 'Sexual behavior in public', ReportCategory: 101 },
			{ Reason: 'Sexual language in public', ReportCategory: 101 },
			{ Reason: 'Non-consensual sexual behavior', ReportCategory: 101 },
			{ Reason: 'Player in walls or floor', ReportCategory: 103 },
			{ Reason: 'Friendly fire', ReportCategory: 103 },
			{ Reason: 'Microphone spam', ReportCategory: 103 },
			{ Reason: 'Abusing bugs or exploits', ReportCategory: 103 },
			{ Reason: 'Spawn camping', ReportCategory: 103 },
			{ Reason: 'Inactive in games (AFK)', ReportCategory: 6 },
			{ Reason: 'Prefab swapping', ReportCategory: 6 },
			{ Reason: 'Not following game rules', ReportCategory: 6 },
		])
	})

	test('GET /api/PlayerReporting/v1/voteToKickReasons is auth-gated', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/voteToKickReasons`)
		expect(res.status).toBe(401)
	})

	test('POST /api/PlayerReporting/v1/referee says the caller is not one', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/referee`, {
			method: 'POST',
		})
		expect(res.status).toBe(200)
		// A bare boolean, not an envelope or a list.
		expect(await res.json()).toBe(false)
	})

	test('GET /api/referee/files has no cases', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/referee/files`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	// Unauthenticated by design — the client posts this before it has an account, so
	// there's no bearer token to check and nothing to attribute the id to.
	test('POST /api/PlayerReporting/v1/deviceId accepts an unauthenticated report', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/deviceId`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({
				oldDeviceId: '491e8b9',
				newDeviceId: '491e8b9566cb1b593367c72860e978b3d5765326',
				platform: '0',
			}),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('POST /api/playerReputation/v2/bulk returns a reputation per id', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/playerReputation/v2/bulk`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ Ids: '1,2,3' }),
		})
		expect(res.status).toBe(200)
		const reps = (await res.json()) as Array<{ AccountId: number; CheerCredit: number }>
		expect(reps.map((r) => r.AccountId)).toEqual([1, 2, 3])
		expect(reps.every((r) => r.CheerCredit === 20)).toBe(true)
	})

	test('POST /api/playerReputation/v2/bulk returns [] without ids', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/playerReputation/v2/bulk`, {
			method: 'POST',
		})
		expect(await res.json()).toEqual([])
	})

	test('GET /api/players/v2/progression/bulk?id= returns progression per id', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/players/v2/progression/bulk?id=1&id=2`)
		expect(res.status).toBe(200)
		const body = (await res.json()) as Array<{ PlayerId: number; Level: number }>
		expect(body.map((p) => p.PlayerId)).toEqual([1, 2])
		expect(body[0]).toMatchObject({ Level: 1, XP: 0 })
	})

	test('the bulk profile reads answer more ids than D1 will bind at once', async () => {
		// Both of these are asked about a whole friends list at once, which runs past D1's
		// 100-bound-parameter cap; unchunked, the statement fails and the endpoint 500s
		// rather than returning a short list.
		const ids = Array.from({ length: 250 }, (_, i) => 6000 + i)
		const query = ids.map((id) => `id=${id}`).join('&')

		const progression = await exports.default.fetch(
			`${ORIGIN}/api/players/v2/progression/bulk?${query}`
		)
		expect(progression.status).toBe(200)
		const levels = (await progression.json()) as Array<{ PlayerId: number }>
		expect(levels.map((p) => p.PlayerId)).toEqual(ids)

		const reputation = await exports.default.fetch(
			`${ORIGIN}/api/playerReputation/v2/bulk?${query}`
		)
		expect(reputation.status).toBe(200)
		const reps = (await reputation.json()) as Array<{ AccountId: number }>
		expect(reps.map((r) => r.AccountId)).toEqual(ids)
	})

	test('progression reads back the XP game rewards banked, levelled up', async () => {
		// The two workers share this table; `econ` writes it when a game reward is claimed (5 XP
		// at a time). Granted in one lump here to exercise a multi-level climb: 25 XP from level
		// 1 pays the 10 to reach 2 and the 10 to reach 3, leaving 5.
		expect(await addXp(env.DB, 4242, 25)).toEqual({
			progression: { PlayerId: 4242, Level: 3, XP: 5 },
			levelsGained: 2,
		})
		// The next 25 lands on 5: 10 to reach level 4, then 20 to reach 5, leaving nothing.
		await addXp(env.DB, 4242, 25)

		const single = await exports.default.fetch(`${ORIGIN}/api/players/v1/progression/4242`)
		expect(await single.json()).toEqual({ PlayerId: 4242, Level: 5, XP: 0 })

		// A player who has earned nothing has no row, and still gets a record — the bulk form
		// renders a card per id, so a missing one must not shorten the list.
		const bulk = await exports.default.fetch(
			`${ORIGIN}/api/players/v2/progression/bulk?id=4242&id=4243`
		)
		expect(await bulk.json()).toEqual([
			{ PlayerId: 4242, Level: 5, XP: 0 },
			{ PlayerId: 4243, Level: 1, XP: 0 },
		])
	})

	test('the level ladder the server uses is the one the client is served', async () => {
		// The client draws its bar against `LevelProgressionMaps` from this config; the server
		// levels by LEVEL_REQUIRED_XP. If they drift, the bar fills to a different mark than
		// the level-up fires at.
		const res = await exports.default.fetch(`${ORIGIN}/api/config/v2`)
		expect(res.status).toBe(200)
		const config = (await res.json()) as {
			LevelProgressionMaps: Array<{ Level: number; RequiredXp: number; GiftRarity: number }>
		}
		expect(config.LevelProgressionMaps.map((m) => m.RequiredXp)).toEqual([...LEVEL_REQUIRED_XP])
		// The config's own `GiftRarity` is deliberately NOT asserted against `LEVEL_REWARDS`:
		// it is a coarse per-band tier (flat 10 to level 14, 20 to 39, 30 to 49, 50 at the cap)
		// and we grant from the published per-level table instead, which disagrees in places —
		// level 15 is 2-Star there and 20 here. Only the XP costs have to match.
		expect(config.LevelProgressionMaps.map((m) => m.GiftRarity)).toHaveLength(LEVEL_REWARDS.length)
		// Indexed by level, so entry N is what a level-N player spends to reach N+1.
		expect(config.LevelProgressionMaps.map((m) => m.Level)).toEqual(
			LEVEL_REQUIRED_XP.map((_, level) => level)
		)
	})

	test('the config supplies the room currency award batch interval', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/config/v2`)
		expect(res.status).toBe(200)
		const config = (await res.json()) as {
			RoomCurrencyConfig: { AwardCurrencyCooldownSeconds: number }
		}
		// Missing config makes 20260323.14 fall back to 60 seconds between batches,
		// so repeated CV2 awards appear stuck even though the first award succeeds.
		expect(config.RoomCurrencyConfig).toEqual({ AwardCurrencyCooldownSeconds: 1 })
	})

	test('the config carries the room key limit', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/config/v2`)
		expect(res.status).toBe(200)
		const config = (await res.json()) as { RoomKeyConfig: { MaxKeysPerRoom: number } }
		expect(config.RoomKeyConfig).toEqual({ MaxKeysPerRoom: 50 })
	})

	test('the level rewards match the published reward table', async () => {
		// Rec Room's published level-reward table, spot-checked at the points where it turns:
		// consumables early, then clothing at a rising star rating (2★ = 10, 3★ = 20, 4★ = 30,
		// 5★ = 50). These are the levels an off-by-one in the table would move.
		expect(LEVEL_REWARDS[0]).toBe(0) // nobody reaches level 0
		expect([1, 3, 5, 6, 7, 9].map((level) => LEVEL_REWARDS[level])).toEqual([
			-1, -1, -1, -1, -1, -1,
		])
		expect([2, 4, 8, 10, 21].map((level) => LEVEL_REWARDS[level])).toEqual([10, 10, 10, 10, 10])
		expect([22, 30].map((level) => LEVEL_REWARDS[level])).toEqual([20, 20])
		expect([31, 35, 40, 49].map((level) => LEVEL_REWARDS[level])).toEqual([30, 30, 30, 30])
		expect(LEVEL_REWARDS[50]).toBe(50) // the only 5-Star in the progression
		expect(LEVEL_REWARDS).toHaveLength(51)
	})

	test('the ladder matches the published XP curve', async () => {
		// Rec Room's own level-curve chart, read at its gridlines: cumulative XP to finish each
		// level. The per-level costs are easy to edit one at a time and hard to eyeball as a
		// curve, so the milestones are what actually pin the shape.
		const cumulative = LEVEL_REQUIRED_XP.reduce<number[]>((totals, cost, level) => {
			totals[level] = level === 0 ? 0 : (totals[level - 1] ?? 0) + cost
			return totals
		}, [])
		expect(cumulative[10]).toBe(170)
		expect(cumulative[20]).toBe(620)
		expect(cumulative[30]).toBe(1770)
		expect(cumulative[40]).toBe(5370)
		expect(cumulative[50]).toBe(16170)
	})

	test('levelling stops at the top of the ladder', async () => {
		// Nothing above MAX_LEVEL to buy, so a huge grant banks XP and stays put.
		expect(applyLevelUps(MAX_LEVEL, 100_000)).toEqual({ level: MAX_LEVEL, xp: 100_000 })
		// …and a grant that doesn't cover the current level's cost just accrues.
		expect(applyLevelUps(1, 9)).toEqual({ level: 1, xp: 9 })
	})

	test('POST /api/players/v2/progression/bulk returns an array', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/players/v2/progression/bulk`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ Ids: '1,2,3' }),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('GET /api/customAvatarItems/v1/isCreationAllowedForAccount returns a success envelope', async () => {
		const res = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/isCreationAllowedForAccount`
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, value: null })
	})

	test('GET /api/customAvatarItems/v1/isCreationEnabled returns true', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/isCreationEnabled`)
		expect(res.status).toBe(200)
		expect(await res.json()).toBe(true)
	})

	test('GET /api/customAvatarItems/v1/isRenderingEnabled returns true', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/isRenderingEnabled`)
		expect(res.status).toBe(200)
		expect(await res.json()).toBe(true)
	})

	test('GET /api/customAvatarItems/v1/featured lists flagged, published items, newest first', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()
		const older = await createCustomAvatarItem(
			env.DB,
			item('Older', 1),
			new Date('2026-08-01T00:00:00Z')
		)
		const newer = await createCustomAvatarItem(
			env.DB,
			item('Newer', 1),
			new Date('2026-08-02T00:00:00Z')
		)
		const unpublished = await createCustomAvatarItem(env.DB, item('Unpublished', 0))
		const unflagged = await createCustomAvatarItem(env.DB, item('Unflagged', 1))
		// Nothing flags items yet, so flag straight in the table — the unflagged one stays.
		await env.DB.prepare(
			`UPDATE custom_avatar_item SET data = json_set(data, '$.IsFeatured', json('true'))
			 WHERE custom_avatar_item_id != ?1`
		)
			.bind(unflagged.CustomAvatarItemId)
			.run()

		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/featured`)
		expect(res.status).toBe(200)
		const got = (await res.json()) as Array<{ CustomAvatarItemId: string; Name: string }>
		expect(got.map((i) => i.CustomAvatarItemId)).toEqual([
			newer.CustomAvatarItemId,
			older.CustomAvatarItemId,
		])
		expect(got.map((i) => i.CustomAvatarItemId)).not.toContain(unpublished.CustomAvatarItemId)
		expect(got[0]).toMatchObject({ Name: 'Newer', IsFeatured: true, CurrentSaves: [] })

		function item(name: string, accessibility: number) {
			return {
				customAvatarItemId: crypto.randomUUID(),
				creatorAccountId: 205,
				name,
				description: '',
				price: 0,
				baseAvatarItemId: 1,
				baseAvatarItemColor: '#fff',
				accessibility,
				designFilename: 'design_x.bin',
				thumbnailImageFilename: 'thumb_x.png',
			}
		}
	})

	test('GET /api/CircuitChipLists/:list is empty for any name', async () => {
		// A palette on the Maker Pen's circuit board, named by the path. Nothing records which
		// chips a player has used or favourited, so every one of them is empty — including names
		// this server has never heard of, which the client will ask for as its build changes.
		// An unknown name being a 404 would render as a palette that FAILED to load rather than
		// one with nothing in it.
		for (const list of [
			'Favorites',
			'Recent',
			'All',
			'SomePaletteThisServerHasNeverHeardOf',
			// Path-segment oddities: a name that needs escaping, and a numeric one.
			encodeURIComponent('Weird Name/With Slash'),
			'42',
		]) {
			const res = await exports.default.fetch(`${ORIGIN}/api/CircuitChipLists/${list}`)
			expect(res.status, list).toBe(200)
			expect(await res.json(), list).toEqual([])
		}
	})

	test('GET /api/inventions/v1/featureddormskins returns []', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/featureddormskins`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('GET /api/customAvatarItems/v1/hot lists the published items, newest first', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()
		const empty = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/hot`)
		expect(empty.status).toBe(200)
		expect(await empty.json()).toEqual([])

		const older = await createCustomAvatarItem(
			env.DB,
			item('Older', 1),
			new Date('2026-08-01T00:00:00Z')
		)
		const newer = await createCustomAvatarItem(
			env.DB,
			item('Newer', 1),
			new Date('2026-08-02T00:00:00Z')
		)
		const unpublished = await createCustomAvatarItem(env.DB, item('Unpublished', 0))

		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/hot`)
		expect(res.status).toBe(200)
		const got = (await res.json()) as Array<{ CustomAvatarItemId: string; Name: string }>
		// Unfeatured but published: the hot feed does not care about the featured flag.
		expect(got.map((i) => i.CustomAvatarItemId)).toEqual([
			newer.CustomAvatarItemId,
			older.CustomAvatarItemId,
		])
		expect(got.map((i) => i.CustomAvatarItemId)).not.toContain(unpublished.CustomAvatarItemId)
		expect(got[0]).toMatchObject({ Name: 'Newer', IsFeatured: false, CurrentSaves: [] })

		function item(name: string, accessibility: number) {
			return {
				customAvatarItemId: crypto.randomUUID(),
				creatorAccountId: 205,
				name,
				description: '',
				price: 0,
				baseAvatarItemId: 1,
				baseAvatarItemColor: '#fff',
				accessibility,
				designFilename: 'design_x.bin',
				thumbnailImageFilename: 'thumb_x.png',
			}
		}
	})

	test('GET /api/customAvatarItems/v1/search filters, pages and excludes unpublished', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()

		const search = async (query: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/search${query}`)
			expect(res.status, query).toBe(200)
			return (await res.json()) as Array<{
				CustomAvatarItemId: string
				Name: string
				OutfitType: number
				PurchaseInfo: null
			}>
		}

		// A BARE ARRAY, not the `{ Results, TotalResults }` envelope `fromCreator` uses.
		expect(await search('')).toEqual([])

		const made: Record<string, string> = {}
		// Six published items across three outfit types, plus one unpublished and one Coach's.
		// Creation times ascend with the index so "newest first" is unambiguous.
		const spec: Array<[name: string, outfitType: number, accessibility: number, creator: number]> =
			[
				['Hat A', 0, 1, 205],
				['Shirt A', 2, 1, 205],
				['Shirt B', 2, 1, 205],
				['Trousers A', 3, 1, 205],
				['Coach Hat', 0, 1, 1],
				['Hidden', 0, 0, 205],
			]
		for (const [i, [name, outfitType, accessibility, creator]] of spec.entries()) {
			const created = await createCustomAvatarItem(
				env.DB,
				{
					customAvatarItemId: crypto.randomUUID(),
					creatorAccountId: creator,
					name,
					description: '',
					price: 0,
					baseAvatarItemId: 1,
					baseAvatarItemColor: '#fff',
					accessibility,
					designFilename: 'design_x.bin',
					thumbnailImageFilename: 'thumb_x.png',
				},
				new Date(Date.UTC(2026, 7, 1 + i))
			)
			made[name] = created.CustomAvatarItemId
			// Every created item is a custom shirt (OutfitType 105); this test wants a spread of
			// slots to filter across, so set them straight in the table.
			expect(created.OutfitType).toBe(105)
			await env.DB.prepare(
				`UPDATE custom_avatar_item SET data = json_set(data, '$.OutfitType', ?2)
				 WHERE custom_avatar_item_id = ?1`
			)
				.bind(created.CustomAvatarItemId, outfitType)
				.run()
		}

		// Newest first, and `Hidden` never appears: Accessibility 0 is unpublished, and this is
		// the shared browse surface — its creator sees it through `fromCreator`, not here.
		const all = await search('')
		expect(all.map((i) => i.Name)).toEqual([
			'Coach Hat',
			'Trousers A',
			'Shirt B',
			'Shirt A',
			'Hat A',
		])

		// `outfitTypes` repeats and acts as a whitelist — the real client sends a dozen of them.
		expect((await search('?outfitTypes=2')).map((i) => i.Name)).toEqual(['Shirt B', 'Shirt A'])
		expect((await search('?outfitTypes=0&outfitTypes=3')).map((i) => i.Name)).toEqual([
			'Coach Hat',
			'Trousers A',
			'Hat A',
		])

		// Sending NONE means no filter, not no results: the client sends every type it can render,
		// so reading an absent parameter as an empty `IN ()` would empty the store.
		expect((await search('?skip=0&take=100')).map((i) => i.Name)).toEqual(all.map((i) => i.Name))

		// A non-numeric value is dropped rather than becoming NaN, which would match nothing and
		// quietly empty a filter the caller believes they set.
		expect((await search('?outfitTypes=2&outfitTypes=nonsense')).map((i) => i.Name)).toEqual([
			'Shirt B',
			'Shirt A',
		])

		// Paging, and it is STABLE: consecutive pages must not repeat or skip a row, which the
		// id tiebreak in the ordering is what guarantees when timestamps collide.
		const page1 = await search('?skip=0&take=2')
		const page2 = await search('?skip=2&take=2')
		expect(page1.map((i) => i.Name)).toEqual(['Coach Hat', 'Trousers A'])
		expect(page2.map((i) => i.Name)).toEqual(['Shirt B', 'Shirt A'])
		expect(
			page1.some((i) => page2.some((j) => j.CustomAvatarItemId === i.CustomAvatarItemId))
		).toBe(false)
		expect(await search('?skip=99&take=10')).toEqual([])
		expect(await search('?take=0')).toEqual([])

		// `includeCoachItems` widens rather than picking a side: `True` is the players' items
		// PLUS the Coach's (same as absent), `False` the players' alone. The client capitalises
		// its booleans, so the comparison folds case.
		expect((await search('?includeCoachItems=True')).map((i) => i.Name)).toEqual(
			all.map((i) => i.Name)
		)
		expect((await search('?includeCoachItems=false')).map((i) => i.Name)).toEqual([
			'Trousers A',
			'Shirt B',
			'Shirt A',
			'Hat A',
		])
		expect((await search('?includeCoachItems=False')).map((i) => i.Name)).not.toContain('Coach Hat')
		expect((await search('?includeCoachItems=maybe')).map((i) => i.Name)).toEqual(
			all.map((i) => i.Name)
		)

		// `creatorAccountId` is one author's published items — a player's creations list. It
		// was once ignored, and every player's shelf showed the whole player-made catalog.
		const spec2: Array<[name: string, creator: number]> = [['Hat C', 206]]
		for (const [name, creator] of spec2) {
			await createCustomAvatarItem(
				env.DB,
				{
					customAvatarItemId: crypto.randomUUID(),
					creatorAccountId: creator,
					name,
					description: '',
					price: 0,
					baseAvatarItemId: 1,
					baseAvatarItemColor: '#fff',
					accessibility: 1,
					designFilename: 'design_x.bin',
					thumbnailImageFilename: 'thumb_x.png',
				},
				new Date(Date.UTC(2026, 7, 20))
			)
		}
		expect((await search('?creatorAccountId=206')).map((i) => i.Name)).toEqual(['Hat C'])
		// The query the client sends for a player's creations: theirs alone, `Hidden` still out.
		expect(
			(
				await search(
					'?creatorAccountId=205&includePurchaseInfos=True&includeCoachItems=False&skip=0' +
						'&take=1000&unityAssetTarget=0&unityAssetVersion=3'
				)
			).map((i) => i.Name)
		).toEqual(['Trousers A', 'Shirt B', 'Shirt A', 'Hat A'])
		expect(await search('?creatorAccountId=1&includeCoachItems=False')).toEqual([])
		expect(await search('?creatorAccountId=424242')).toEqual([])
		await env.DB.prepare('DELETE FROM custom_avatar_item WHERE creator_account_id = 206').run()

		// The whole storefront query the client actually sends, unchanged — the parameters that
		// aren't acted on yet must be accepted rather than 400 or throw, and `includeCoachItems=True`
		// serves the Coach's items alongside the players' in the slots asked for.
		const real = await search(
			'?outfitTypes=0&outfitTypes=2&outfitTypes=3&outfitTypes=10&outfitTypes=20&outfitTypes=100' +
				'&outfitTypes=101&outfitTypes=102&outfitTypes=103&outfitTypes=200&outfitTypes=300' +
				'&outfitTypes=301&includePurchaseInfos=True&includeCoachItems=True&ordering=0&skip=0' +
				'&take=100&unityAssetTarget=0&unityAssetVersion=3'
		)
		expect(real.map((i) => i.Name)).toEqual(all.map((i) => i.Name))
		// `includePurchaseInfos=True` notwithstanding: nothing prices a custom item here yet, so
		// the field is null on every item and the parameter changes nothing.
		expect(real.every((i) => i.PurchaseInfo === null)).toBe(true)
	})

	test('GET /api/customAvatarItems/v1/search matches name or description, and bounds price', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()

		const search = async (query: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/search${query}`)
			expect(res.status, query).toBe(200)
			return ((await res.json()) as Array<{ Name: string }>).map((i) => i.Name)
		}

		const make = async (name: string, description: string, price: number, i: number) =>
			createCustomAvatarItem(
				env.DB,
				{
					customAvatarItemId: crypto.randomUUID(),
					creatorAccountId: 205,
					name,
					description,
					price,
					baseAvatarItemId: 1,
					baseAvatarItemColor: '#fff',
					accessibility: 1,
					designFilename: 'design_x.bin',
					thumbnailImageFilename: 'thumb_x.png',
				},
				new Date(Date.UTC(2026, 7, 1 + i))
			)

		await make('Room Hat', '', 100, 0)
		// Matched on DESCRIPTION, not name — the two are searched together.
		await make('Cosy Beanie', 'Warm in any ROOM', 500, 1)
		// Matched case-insensitively and as a SUBSTRING, mid-word.
		await make('Ballroom Shoes', '', 9000, 2)
		await make('Unrelated Cap', 'nothing to do with it', 250, 3)
		// A name holding LIKE metacharacters, for the escaping below.
		await make('100% Wool', 'a_b', 50, 4)

		// Newest first throughout, so the order also proves the query didn't disturb the ordering.
		expect(await search('?searchQuery=room')).toEqual(['Ballroom Shoes', 'Cosy Beanie', 'Room Hat'])
		// Case folds both ways: SQLite's own LIKE only folds ASCII, so both sides are lowered.
		expect(await search('?searchQuery=ROOM')).toEqual(['Ballroom Shoes', 'Cosy Beanie', 'Room Hat'])
		expect(await search('?searchQuery=beanie')).toEqual(['Cosy Beanie'])
		expect(await search('?searchQuery=nothing%20to%20do')).toEqual(['Unrelated Cap'])
		expect(await search('?searchQuery=zzzz')).toEqual([])

		// Blank or absent is NO filter, not an empty result — a cleared search box must show the
		// store rather than nothing.
		expect(await search('?searchQuery=')).toHaveLength(5)
		expect(await search('?searchQuery=%20%20')).toHaveLength(5)

		// A needle of LIKE metacharacters matches them LITERALLY. Unescaped, `%` would match every
		// item and `_` any single character, so a player searching for "100%" would get the lot.
		expect(await search('?searchQuery=%25')).toEqual(['100% Wool'])
		expect(await search('?searchQuery=a_b')).toEqual(['100% Wool'])

		// Price bounds, inclusive at both ends.
		expect(await search('?minPrice=250&maxPrice=9000')).toEqual([
			'Unrelated Cap',
			'Ballroom Shoes',
			'Cosy Beanie',
		])
		expect(await search('?maxPrice=100')).toEqual(['100% Wool', 'Room Hat'])
		expect(await search('?minPrice=9000')).toEqual(['Ballroom Shoes'])
		expect(await search('?minPrice=100000')).toEqual([])

		// Combined with the text search, since the client sends both together.
		expect(await search('?searchQuery=room&maxPrice=500')).toEqual(['Cosy Beanie', 'Room Hat'])

		// The whole query the client's user-generated-content tab actually sends. `itemTypes=-1`
		// ("every item type") and the unity asset parameters are accepted and not acted on;
		// `outfitTypes=105` is the custom shirt, which is what every created item is filed under,
		// so the tab finds them. (It once found nothing: creation left `outfit_type` at 0.)
		expect(
			await search(
				'?searchQuery=room&itemTypes=-1&outfitTypes=105&minPrice=0&maxPrice=10000' +
					'&includePurchaseInfos=True&includeCoachItems=False&ordering=0&skip=0&take=1000' +
					'&unityAssetTarget=0&unityAssetVersion=3'
			)
		).toEqual(['Ballroom Shoes', 'Cosy Beanie', 'Room Hat'])
		// Same query with the outfit-type filter dropped matches the same, as it must.
		expect(
			await search(
				'?searchQuery=room&itemTypes=-1&minPrice=0&maxPrice=10000&includePurchaseInfos=True' +
					'&includeCoachItems=False&ordering=0&skip=0&take=1000&unityAssetTarget=0' +
					'&unityAssetVersion=3'
			)
		).toEqual(['Ballroom Shoes', 'Cosy Beanie', 'Room Hat'])
	})

	test('the first-party load blanks a save’s assetbundle hashes and leaves the names alone', () => {
		// The export's hashes are the PC builds'. The same stored save is served to a Quest
		// pointed at the `quest/` build, which fails the client's check against a PC hash — so
		// the load stores them blank. A null hash (no second bundle) stays null.
		const literal = customAvatarItemRowLiteral({
			CustomAvatarItemId: '83fe651f-15b3-46a7-8afc-adec32c35568',
			CreatorAccountId: 9001,
			CurrentSaves: [
				{
					BodyType: 1,
					ThumbnailFileName: 'f2y1ndzuvm5ke2hjmn4cwfwfl.png',
					UnityAsset: '3rdxsypmi0bdkxzrt1qmz1dpa.assetbundle',
					UnityAssetHash: 'b1946ac92492d2347c6235b4d2611184',
					UnityAsset2: '5vs37avnijsc98dylvs9pl58v.assetbundle',
					UnityAsset2Hash: '591785b794601e212b260e25925636fd',
				},
				{
					BodyType: 2,
					ThumbnailFileName: 'div4cdxc5b7ameui0d5h8ickl.png',
					UnityAsset: '2azq1ngn5w621qjeb4vxb64j6.assetbundle',
					UnityAssetHash: '',
					UnityAsset2: null,
					UnityAsset2Hash: null,
				},
			],
		})
		expect(JSON.parse(literal.slice(1, -1))).toEqual({
			// A record that names no currency is stored as a token item.
			PurchaseCurrencyType: 2,
			CustomAvatarItemId: '83fe651f-15b3-46a7-8afc-adec32c35568',
			CreatorAccountId: 1,
			CurrentSaves: [
				{
					BodyType: 1,
					ThumbnailFileName: 'avatar/f2y1ndzuvm5ke2hjmn4cwfwfl.png',
					UnityAsset: '3rdxsypmi0bdkxzrt1qmz1dpa.assetbundle',
					UnityAssetHash: '',
					UnityAsset2: '5vs37avnijsc98dylvs9pl58v.assetbundle',
					UnityAsset2Hash: '',
				},
				{
					BodyType: 2,
					ThumbnailFileName: 'avatar/div4cdxc5b7ameui0d5h8ickl.png',
					UnityAsset: '2azq1ngn5w621qjeb4vxb64j6.assetbundle',
					UnityAssetHash: '',
					UnityAsset2: null,
					UnityAsset2Hash: null,
				},
			],
		})
	})

	test('the load prices a ticket reward off the storefronts, and only one sold for nothing but a game currency', () => {
		const listing = (id: string, prices: Array<[number, number]>) => ({
			GiftDrop: { AvatarItemInfo: { DownloadableAvatarItemId: id } },
			Prices: prices.map(([CurrencyType, Price]) => ({ CurrencyType, Price })),
		})
		const currencies = storefrontCurrencies([
			// The Laser Tag store (`sf1.json`): tickets only.
			{ StoreItems: [listing('AAAA-ticket', [[1, 2500]]), listing('bbbb-both', [[1, 900]])] },
			// The token store also sells one of them, so that one stays an ordinary item.
			{ StoreItems: [listing('bbbb-both', [[2, 4000]]), listing('cccc-tokens', [[2, 850]])] },
			// The 2023 store's format has no `AvatarItemInfo`: nothing to match, and no error.
			{ StoreItems: [{ GiftDrop: { AvatarItemDesc: 'x,,,' }, Prices: [] }] },
		])
		expect([...currencies]).toEqual([['aaaa-ticket', { currencyType: 1, price: 2500 }]])

		// The export's price and file are left as they are; the ROW takes the listing's.
		expect(
			withStorefrontCurrency({ CustomAvatarItemId: 'AAAA-ticket', Price: 0 }, currencies)
		).toEqual({ CustomAvatarItemId: 'AAAA-ticket', Price: 2500, PurchaseCurrencyType: 1 })
		// An item the storefronts sell for tokens (or don't list) is a token item, so a stale
		// game currency is reset rather than kept.
		expect(
			withStorefrontCurrency(
				{ CustomAvatarItemId: 'bbbb-both', Price: 4000, PurchaseCurrencyType: 1 },
				currencies
			)
		).toEqual({ CustomAvatarItemId: 'bbbb-both', Price: 4000, PurchaseCurrencyType: 2 })
	})

	test('a ticket reward stays out of the token store but still resolves by id', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()
		const base = {
			Accessibility: 1,
			BaseAvatarItemColor: null,
			BaseAvatarItemId: null,
			CreatedAt: '2026-09-22T00:00:00.000Z',
			CreatorAccountId: 1,
			CurrentSaves: [],
			CustomBadgeMetadata: null,
			Description: '',
			DesignFilename: null,
			ForceCannotPublish: false,
			IsFeatured: true,
			IsRecRoomApproved: true,
			ModifiedAt: '2026-09-22T00:00:00.000Z',
			OutfitType: 200,
			PreviewOrientation: 0,
			RankingContext: null,
			Tags: [],
			ThumbnailImageFilename: null,
		}
		const ordinary = crypto.randomUUID()
		const reward = crypto.randomUUID()
		await importCustomAvatarItem(env.DB, {
			...base,
			CustomAvatarItemId: ordinary,
			RankedEntityId: ordinary,
			Name: 'Laser Tag Gloves (Gold)',
			Price: 3000,
		})
		await importCustomAvatarItem(env.DB, {
			...base,
			CustomAvatarItemId: reward,
			RankedEntityId: reward,
			Name: 'Laser Tag Gloves (Blue)',
			Price: 2500,
			PurchaseCurrencyType: 1,
		})

		const names = async (path: string) => {
			const res = await exports.default.fetch(`${ORIGIN}${path}`)
			expect(res.status, path).toBe(200)
			const body = (await res.json()) as
				Array<{ Name: string }> | { Results: Array<{ Name: string }> }
			return (Array.isArray(body) ? body : body.Results).map((i) => i.Name)
		}
		// Every token-store listing: the search (with and without the coach filter) and both feeds.
		for (const path of [
			'/api/customAvatarItems/v1/search?searchQuery=laser',
			'/api/customAvatarItems/v1/search?includeCoachItems=True&outfitTypes=200',
			'/api/customAvatarItems/v1/featured',
			'/api/customAvatarItems/v1/hot',
		]) {
			expect(await names(path), path).toEqual(['Laser Tag Gloves (Gold)'])
		}

		// By id it still resolves, so a player who earned it in its game can wear it.
		const bulk = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/bulk`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', ...(await bearer('42')) },
			body: new URLSearchParams([['customAvatarItemIds', reward]]),
		})
		expect(bulk.status).toBe(200)
		expect(((await bulk.json()) as Array<{ Name: string }>).map((i) => i.Name)).toEqual([
			'Laser Tag Gloves (Blue)',
		])
	})

	test('GET /api/customAvatarItems/v1/search serves an imported first-party item as exported', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()

		// A first-party item, as the official service exports it: the same record as a player's
		// shirt with the base-item and filename fields NULL and a built Unity assetbundle per
		// body type in `CurrentSaves`. The flat table could not hold this at all; the JSON row
		// stores it verbatim and the search serves it back as-is, saves included.
		const wings = {
			Accessibility: 1,
			BaseAvatarItemColor: null,
			BaseAvatarItemId: null,
			CreatedAt: '2024-09-26T21:32:48.523Z',
			CreatorAccountId: 1,
			CurrentSaves: [
				{
					AdditionalConfiguration:
						'{"v":1,"d":{"n":"(BB_SkellyWings_Shoulder)","o":100,"b":0,"ir":[6,184,0],"p":"3a74ca85-fa71-44c7-9c28-aabd605908db","a":"09999705-15d4-4a84-9c0a-65cfe5bde8d7"},"ls":1}',
					BodyType: 0,
					CreatedAt: '2024-10-02T22:50:38.809Z',
					CustomAvatarItemId: '83fe651f-15b3-46a7-8afc-adec32c35568',
					CustomAvatarItemSaveId: 1083,
					Description: null,
					ModifiedAt: '2024-11-27T02:34:07.523Z',
					OutfitType: 100,
					QAState: 2,
					ThumbnailFileName: 'f2y1ndzuvm5ke2hjmn4cwfwfl.png',
					UnityAsset: '3rdxsypmi0bdkxzrt1qmz1dpa.assetbundle',
					UnityAsset2: '5vs37avnijsc98dylvs9pl58v.assetbundle',
					UnityAsset2Hash: '/QYNs1vk1E+GF6qhVf3eR4YUCb0z4vFVkzPIA6mqjqY=',
					UnityAssetHash: 'hQjd30phdbC0U7lBMOX/YtpwxEjPwVvVJaQ/4UzKA0Y=',
					UnityAssetId: '7ba365a7-cf85-4029-80a3-7d0a08ab6ce6',
				},
				{
					AdditionalConfiguration:
						'{"v":1,"d":{"n":"(FB_SkellyWings_Shoulder)","o":100,"b":1,"ir":[6,186,0],"p":"09999705-15d4-4a84-9c0a-65cfe5bde8d7","a":"3a74ca85-fa71-44c7-9c28-aabd605908db"},"ls":1}',
					BodyType: 1,
					CreatedAt: '2024-10-02T22:52:04.891Z',
					CustomAvatarItemId: '83fe651f-15b3-46a7-8afc-adec32c35568',
					CustomAvatarItemSaveId: 1085,
					Description: null,
					ModifiedAt: '2024-11-27T02:34:07.523Z',
					OutfitType: 100,
					QAState: 2,
					ThumbnailFileName: 'div4cdxc5b7ameui0d5h8ickl.png',
					UnityAsset: '2azq1ngn5w621qjeb4vxb64j6.assetbundle',
					UnityAsset2: '5ppm948m3znl2chvbvy88j092.assetbundle',
					UnityAsset2Hash: 'ZtPbhPSKXkBD9bsmajTmO7A99Ew8tCQBYjE1THE+VUk=',
					UnityAssetHash: 'TCPaQ1+T74pPBWiVChCYDyC/MNHjHbWEYk7leIqVTOU=',
					UnityAssetId: '03413da3-e63c-4971-8ca9-c726bc90c0e2',
				},
			],
			CustomAvatarItemId: '83fe651f-15b3-46a7-8afc-adec32c35568',
			CustomBadgeMetadata: null,
			Description:
				'This item will have a fix on its connection point to the back on some body types in a future patch.',
			DesignFilename: null,
			ForceCannotPublish: false,
			IsFeatured: false,
			IsRecRoomApproved: true,
			ModifiedAt: '2025-02-19T05:19:28.328Z',
			Name: 'Skeletal Wings',
			OutfitType: 100,
			PreviewOrientation: 0,
			Price: 6000,
			RankedEntityId: '83fe651f-15b3-46a7-8afc-adec32c35568',
			RankingContext: null,
			Tags: [{ TagType: 0, Value: 'export' }],
			ThumbnailImageFilename: null,
		}
		await importCustomAvatarItem(env.DB, wings)
		// A player-made shirt beside it, to prove the two kinds share one table and one shape.
		const shirt = await createCustomAvatarItem(env.DB, {
			customAvatarItemId: crypto.randomUUID(),
			creatorAccountId: 205,
			name: 'Skeleton Tee',
			description: '',
			price: 0,
			baseAvatarItemId: 2184,
			baseAvatarItemColor: '#F55C1A',
			accessibility: 1,
			designFilename: 'design_x.bin',
			thumbnailImageFilename: 'thumb_x.png',
		})

		const search = async (query: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/search${query}`)
			expect(res.status, query).toBe(200)
			return (await res.json()) as Array<Record<string, unknown>>
		}

		// The storefront tab's real query finds it (Coach-authored, OutfitType 100 among the
		// dozen slots asked for) and serves the record exactly as exported, plus the store-side
		// `PurchaseInfo` the client asked for with `includePurchaseInfos` (null until priced).
		const store = await search(
			'?outfitTypes=0&outfitTypes=2&outfitTypes=3&outfitTypes=10&outfitTypes=20&outfitTypes=100' +
				'&outfitTypes=101&outfitTypes=102&outfitTypes=103&outfitTypes=200&outfitTypes=300' +
				'&outfitTypes=301&includePurchaseInfos=True&includeCoachItems=True&ordering=0&skip=0' +
				'&take=100&unityAssetTarget=0&unityAssetVersion=3'
		)
		// …and the currency it sells in, which an import names as tokens when the record doesn't.
		expect(store).toEqual([{ ...wings, PurchaseInfo: null, PurchaseCurrencyType: 2 }])

		// The same query from a Quest (`unityAssetTarget=2`, Android/Oculus) serves the same
		// record with its assetbundles pointed at the `quest/` builds, and nothing else moved.
		const questStore = await search(
			'?outfitTypes=100&includePurchaseInfos=True&includeCoachItems=True&ordering=0&skip=0' +
				'&take=100&unityAssetTarget=2&unityAssetVersion=3'
		)
		expect(questStore).toEqual([
			{
				...wings,
				PurchaseInfo: null,
				PurchaseCurrencyType: 2,
				CurrentSaves: wings.CurrentSaves.map((save) => ({
					...save,
					UnityAsset: `quest/${save.UnityAsset}`,
					UnityAsset2: `quest/${save.UnityAsset2}`,
				})),
			},
		])

		// Text search matches it by name and by description, and by its id typed whole.
		expect((await search('?searchQuery=skeletal')).map((i) => i.Name)).toEqual(['Skeletal Wings'])
		expect((await search('?searchQuery=connection%20point')).map((i) => i.Name)).toEqual([
			'Skeletal Wings',
		])
		expect(
			(await search('?searchQuery=83FE651F-15B3-46A7-8AFC-ADEC32C35568')).map((i) => i.Name)
		).toEqual(['Skeletal Wings'])
		// "skeleton" is not a substring of "skeletal": only the shirt.
		expect((await search('?searchQuery=skeleton')).map((i) => i.Name)).toEqual(['Skeleton Tee'])

		// The storefront's search box sends its first-party slots and never 105, yet must find
		// player-made shirts beside the Coach's items: with text, asking for shirts (101) finds
		// custom shirts too. "skelet" matches both. A slot list without shirts stays as asked.
		const slots = '&outfitTypes=100&outfitTypes=101&includeCoachItems=True'
		expect((await search(`?searchQuery=skelet${slots}`)).map((i) => i.Name).sort()).toEqual([
			'Skeletal Wings',
			'Skeleton Tee',
		])
		expect(
			(await search('?searchQuery=skelet&outfitTypes=100&includeCoachItems=True')).map(
				(i) => i.Name
			)
		).toEqual(['Skeletal Wings'])

		// The user-generated-content tab's query does not see it: wrong side of the catalog and
		// wrong slot both.
		expect(
			(await search('?outfitTypes=105&includeCoachItems=False')).map((i) => i.CustomAvatarItemId)
		).toEqual([shirt.CustomAvatarItemId])
		// The custom-shirt query the client sends with `includeCoachItems=True` still finds the
		// player's shirt: the flag adds the Coach's items, it does not take the players' away.
		// Read as "Coach only", this came back empty.
		expect(
			(
				await search(
					'?itemTypes=-1&outfitTypes=105&minPrice=0&maxPrice=10000&includePurchaseInfos=True' +
						'&includeCoachItems=True&ordering=0&skip=0&take=1000&unityAssetTarget=0' +
						'&unityAssetVersion=5'
				)
			).map((i) => i.CustomAvatarItemId)
		).toEqual([shirt.CustomAvatarItemId])

		// `isOwned=True` narrows to what the CALLER owns: what they bought (`inventory_custom`,
		// written by `econ` at purchase) or made. It was once ignored, and "owned" listed the
		// whole store. Account 300 bought the wings; 205 made the shirt; 301 has nothing.
		await env.DB.prepare(
			'INSERT INTO inventory_custom (account_id, custom_avatar_item_id, acquired_at) VALUES (?1, ?2, ?3)'
		)
			.bind(300, wings.CustomAvatarItemId, new Date().toISOString())
			.run()
		const owned = async (sub: string | null, query = '?isOwned=True&includeCoachItems=True') => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/customAvatarItems/v1/search${query}`,
				sub === null ? {} : { headers: await bearer(sub) }
			)
			expect(res.status, query).toBe(200)
			return ((await res.json()) as Array<{ Name: string }>).map((i) => i.Name)
		}
		expect(await owned('300')).toEqual(['Skeletal Wings'])
		expect(await owned('205')).toEqual(['Skeleton Tee'])
		expect(await owned('301')).toEqual([])
		// It ANDs with the rest: the buyer's wings are not a custom shirt.
		expect(await owned('300', '?isOwned=True&outfitTypes=105')).toEqual([])
		// No token is nobody's shelf — empty, not a 401 and not the whole catalog.
		expect(await owned(null)).toEqual([])
		// Anything but true is no filter.
		expect((await owned('301', '?isOwned=False')).sort()).toEqual([
			'Skeletal Wings',
			'Skeleton Tee',
		])
		await env.DB.prepare('DELETE FROM inventory_custom').run()

		// A player-made shirt still carries the full shape — empty saves, empty tags — so the
		// client decodes both kinds through one parser.
		const [tee] = await search('?searchQuery=skeleton')
		expect(tee).toMatchObject({
			BaseAvatarItemId: 2184,
			CurrentSaves: [],
			Tags: [],
			CustomBadgeMetadata: null,
			RankedEntityId: shirt.CustomAvatarItemId,
		})

		// Re-importing the same id REPLACES the record (a corrected export lands) rather than
		// duplicating or being ignored.
		await importCustomAvatarItem(env.DB, { ...wings, Price: 5000 })
		expect((await search('?searchQuery=skeletal')).map((i) => i.Price)).toEqual([5000])

		// The bulk lookup resolves it too, saves and all.
		const bulk = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/bulk`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', ...(await bearer('42')) },
			body: new URLSearchParams([['customAvatarItemIds', wings.CustomAvatarItemId]]),
		})
		expect(bulk.status).toBe(200)
		const [got] = (await bulk.json()) as Array<{ CurrentSaves: unknown[]; Price: number }>
		expect(got.CurrentSaves).toHaveLength(2)
		expect(got.Price).toBe(5000)

		// A caller asking for the Quest build (`unityAssetTarget` 2, Android/Oculus) is pointed at
		// the Quest builds of the same assetbundles, under `quest/` — whether the target rides on
		// the query string or in the form. Target 0 (PC) and no target get the names as stored.
		const bulkAssets = async (query: string, form: string[][] = []) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/bulk${query}`, {
				method: 'POST',
				headers: {
					'content-type': 'application/x-www-form-urlencoded',
					...(await bearer('42')),
				},
				body: new URLSearchParams([['customAvatarItemIds', wings.CustomAvatarItemId], ...form]),
			})
			expect(res.status).toBe(200)
			const [item] = (await res.json()) as Array<{
				CurrentSaves: Array<{ UnityAsset: string; UnityAsset2: string | null }>
			}>
			return item.CurrentSaves.map((save) => [save.UnityAsset, save.UnityAsset2])
		}
		const stored = wings.CurrentSaves.map((save) => [save.UnityAsset, save.UnityAsset2])
		const quest = stored.map((names) => names.map((name) => `quest/${name}`))
		expect(await bulkAssets('')).toEqual(stored)
		expect(await bulkAssets('?unityAssetTarget=0')).toEqual(stored)
		expect(await bulkAssets('?unityAssetTarget=2')).toEqual(quest)
		expect(await bulkAssets('', [['unityAssetTarget', '2']])).toEqual(quest)
	})

	test('GET /api/customAvatarItems/v2/fromCreator/:id shows unpublished items only to the creator', async () => {
		await env.DB.prepare('DELETE FROM custom_avatar_item').run()
		const base = {
			description: '',
			price: 0,
			baseAvatarItemId: 1,
			baseAvatarItemColor: '#fff',
			designFilename: 'design_x.bin',
			thumbnailImageFilename: 'thumb_x.png',
		}
		const pub = await createCustomAvatarItem(
			env.DB,
			{
				...base,
				customAvatarItemId: crypto.randomUUID(),
				creatorAccountId: 205,
				name: 'Published',
				accessibility: 1,
			},
			new Date('2026-08-01T00:00:00Z')
		)
		const draft = await createCustomAvatarItem(
			env.DB,
			{
				...base,
				customAvatarItemId: crypto.randomUUID(),
				creatorAccountId: 205,
				name: 'Draft',
				accessibility: 0,
			},
			new Date('2026-08-02T00:00:00Z')
		)
		await createCustomAvatarItem(env.DB, {
			...base,
			customAvatarItemId: crypto.randomUUID(),
			creatorAccountId: 9,
			name: 'Other',
			accessibility: 0,
		})

		type Page = { Results: Array<{ CustomAvatarItemId: string }>; TotalResults: number }
		const url = `${ORIGIN}/api/customAvatarItems/v2/fromCreator/205`

		// Anonymous, or someone else: only the published (Accessibility != 0) item.
		for (const headers of [{}, await bearer('9')]) {
			const res = await exports.default.fetch(url, { headers })
			expect(res.status).toBe(200)
			const page = (await res.json()) as Page
			expect(page.TotalResults).toBe(1)
			expect(page.Results.map((i) => i.CustomAvatarItemId)).toEqual([pub.CustomAvatarItemId])
		}

		// The creator: their unpublished item too, newest first.
		const own = (await (
			await exports.default.fetch(url, { headers: await bearer('205') })
		).json()) as Page
		expect(own.TotalResults).toBe(2)
		expect(own.Results.map((i) => i.CustomAvatarItemId)).toEqual([
			draft.CustomAvatarItemId,
			pub.CustomAvatarItemId,
		])

		const none = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v2/fromCreator/2`)
		expect(await none.json()).toEqual({ Results: [], TotalResults: 0 })
	})

	// Nothing locks avatar items here, so the array is empty and the posted ids are never
	// parsed. Unlike the custom-item bulk below, this one takes no token — the reference
	// answers outright.
	test('POST /api/avatar/v1/lockeditems/bulk returns [] without auth', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/avatar/v1/lockeditems/bulk`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(['a', 'b']),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	/** Create a custom avatar item and return it, so a bulk lookup has something to find. */
	async function createCustomItem(
		creator: string,
		metadata: Record<string, unknown>
	): Promise<{ CustomAvatarItemId: string; Name: string }> {
		const form = new FormData()
		form.set(
			'metadata',
			JSON.stringify({
				Name: 'bulk item',
				Description: '',
				Price: 0,
				BaseAvatarItemId: 2184,
				BaseAvatarItemColor: '#F55C1A',
				Accessibility: 1,
				...metadata,
			})
		)
		form.set('thumbnailImage', new File([PNG_BYTES], 'f.bin', { type: 'image/png' }))
		form.set('design', new File([PNG_BYTES], 'f.bin', { type: 'image/png' }))
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
			method: 'POST',
			headers: await bearer(creator),
			body: form,
		})
		expect(res.status).toBe(200)
		return ((await res.json()) as { Value: { CustomAvatarItemId: string; Name: string } }).Value
	}

	/** POST the bulk lookup with `ids` as repeated form fields, as the client binds them. */
	async function bulkLookup(
		ids: string[],
		as = '42'
	): Promise<Array<{ CustomAvatarItemId: string; Name: string }>> {
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/bulk`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', ...(await bearer(as)) },
			// Repeated form field, as `[FromForm] List<string>` binds it.
			body: new URLSearchParams(ids.map((id) => ['customAvatarItemIds', id])),
		})
		expect(res.status).toBe(200)
		return (await res.json()) as Array<{ CustomAvatarItemId: string; Name: string }>
	}

	// A BARE ARRAY of the items that matched — not the `{ Results, TotalResults }` page
	// the sibling custom-item reads serve — resolved out of the `custom_avatar_item` table.
	// This is what a `1.<guid>` entity in a Generic discovery row resolves through, so it
	// answering `[]` (as it did while it was a stub) renders that row's items as nothing.
	test('POST /api/customAvatarItems/v1/bulk resolves the posted ids against the table', async () => {
		const first = await createCustomItem('205', { Name: 'bulk one' })
		const second = await createCustomItem('205', { Name: 'bulk two' })

		// In REQUEST order, not creation order — the client reads the array positionally.
		const items = await bulkLookup([second.CustomAvatarItemId, first.CustomAvatarItemId])
		expect(items.map((i) => i.CustomAvatarItemId)).toEqual([
			second.CustomAvatarItemId,
			first.CustomAvatarItemId,
		])
		expect(items[0]).toMatchObject({ Name: 'bulk two', CreatorAccountId: 205, Accessibility: 1 })

		// A miss is an absent entry, not an error: the client reads the items it got back
		// rather than the ids it asked for, so an unknown id must not cost it the rest.
		const mixed = await bulkLookup([
			'00000000-0000-0000-0000-000000000000',
			first.CustomAvatarItemId,
		])
		expect(mixed.map((i) => i.CustomAvatarItemId)).toEqual([first.CustomAvatarItemId])

		// Ids also ride comma-separated inside one field, and on the query string — the
		// client's exact encoding here isn't pinned down, so all three spellings are read.
		const commas = await bulkLookup([`${first.CustomAvatarItemId},${second.CustomAvatarItemId}`])
		expect(commas).toHaveLength(2)
		const queried = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/bulk?customAvatarItemIds=${first.CustomAvatarItemId}`,
			{ method: 'POST', headers: await bearer() }
		)
		expect(((await queried.json()) as unknown[]).length).toBe(1)

		// Over 100 ids answers EMPTY without touching the table. The client has been seen posting
		// far more than a screen could draw, and empty is safe precisely because a miss here is
		// already not an error. Empty rather than the first 100: the client reads the items it got
		// back, not the ids it asked about, so it cannot tell a truncated batch from a batch of
		// misses and would cache the difference.
		const padding = Array.from({ length: 99 }, () => '00000000-0000-0000-0000-000000000000')
		expect(await bulkLookup([first.CustomAvatarItemId, ...padding])).toHaveLength(1)
		expect(
			await bulkLookup([first.CustomAvatarItemId, second.CustomAvatarItemId, ...padding])
		).toEqual([])
	})

	// Unpublished items are held back from everyone but their creator — the same rule the
	// featured/hot feeds and the creator shelf apply, so this route can't surface an item
	// the feeds hide.
	test('POST /api/customAvatarItems/v1/bulk hides unpublished items from everyone but the creator', async () => {
		const hidden = await createCustomItem('206', { Name: 'unpublished', Accessibility: 0 })

		expect(await bulkLookup([hidden.CustomAvatarItemId], '42')).toEqual([])
		const own = await bulkLookup([hidden.CustomAvatarItemId], '206')
		expect(own.map((i) => i.Name)).toEqual(['unpublished'])
	})

	// A missing body is a 200 with an empty array rather than a 400: nothing was asked for,
	// so nothing matched — the same shape as asking for ids that all miss.
	test('POST /api/customAvatarItems/v1/bulk answers an empty array for an empty body', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/bulk`, {
			method: 'POST',
			headers: await bearer(),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('POST /api/customAvatarItems/v1/bulk is auth-gated', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1/bulk`, {
			method: 'POST',
		})
		expect(res.status).toBe(401)
	})

	test('POST /api/customAvatarItems/GetCustomAvatarItemCurrentSavesForLegacyAvatarItems returns an empty map', async () => {
		const res = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/GetCustomAvatarItemCurrentSavesForLegacyAvatarItems`,
			{
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ AvatarItemIds: [1, 2, 3] }),
			}
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ customAvatarItemSavesByAvatarItemDesc: {} })
	})

	test('GET /outfits/me 401s without a token, serves the empty envelope for a new player', async () => {
		const anon = await exports.default.fetch(`${ORIGIN}/outfits/me`)
		expect(anon.status).toBe(401)
		// Account 77 never saves an outfit, so it keeps getting the new-account envelope.
		const res = await exports.default.fetch(`${ORIGIN}/outfits/me`, { headers: await bearer('77') })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			FaceFeatures: '',
			HairColor: '',
			OutfitSelections: '',
			SkinColor: '',
		})
	})

	test('PUT /outfits/me saves into slot 0; GET reads it back verbatim', async () => {
		// The client's own payload, trimmed to one selection: the point is that the heavy
		// JSON-in-a-string fields survive the round trip as strings, unparsed.
		const outfit = {
			DataVersion: 2,
			LegacyData: {
				SelectionsV1: '193a3bf9-abc0-4d78-8d63-92046908b1c5,,0',
				SelectionsV2:
					'{"selections":[{"PrefabGuid":"193a3bf9-abc0-4d78-8d63-92046908b1c5","CombinationGuid":"","BodyPart":0}]}',
				FaceFeatures: '{"ver":7,"eyeId":"Aeu0yxJXG0qCOLZW5Tcu7A","hideEars":false}',
				SkinColor: 'Dc6StLFk60u5iUTrb3_C3w',
				HairColor: 'UAT0OaWEkUG-mWDIyiX1Kg',
			},
			CustomizationSettings: '{"AvatarVersion":2,"AvatarBodyType":0}',
			Selections: [],
			Slot: 0,
			Name: null,
			Accessibility: 1,
			ThumbnailFileName: null,
		}

		const anon = await exports.default.fetch(`${ORIGIN}/outfits/me`, {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(outfit),
		})
		expect(anon.status).toBe(401)

		const res = await exports.default.fetch(`${ORIGIN}/outfits/me`, {
			method: 'PUT',
			headers: { ...(await bearer()), 'content-type': 'application/json' },
			body: JSON.stringify(outfit),
		})
		expect(res.status).toBe(200)
		// The save answers the base envelope — three keys, no `Value`, and NOT the outfit
		// just sent. Note the mixed casing: `Success`/`Error` but `error_id`.
		expect(await res.json()).toEqual({ Success: true, Error: null, error_id: null })

		// The read serves it back byte-for-byte — the JSON-in-a-string fields are still
		// strings, not re-encoded objects.
		const read = await exports.default.fetch(`${ORIGIN}/outfits/me`, { headers: await bearer() })
		expect(await read.json()).toEqual(outfit)

		// Re-saving overwrites slot 0 rather than adding a second row.
		const changed = { ...outfit, LegacyData: { ...outfit.LegacyData, SkinColor: 'changed' } }
		await exports.default.fetch(`${ORIGIN}/outfits/me`, {
			method: 'PUT',
			headers: { ...(await bearer()), 'content-type': 'application/json' },
			body: JSON.stringify(changed),
		})
		const reread = await exports.default.fetch(`${ORIGIN}/outfits/me`, { headers: await bearer() })
		expect(await reread.json()).toEqual(changed)
		const rows = await env.DB.prepare(
			'SELECT COUNT(*) AS n FROM outfit WHERE account_id = 42'
		).first<{ n: number }>()
		expect(rows?.n).toBe(1)

		// A save naming another slot does not touch what the caller is wearing.
		await exports.default.fetch(`${ORIGIN}/outfits/me`, {
			method: 'PUT',
			headers: { ...(await bearer()), 'content-type': 'application/json' },
			body: JSON.stringify({ ...changed, Slot: 3, Name: 'slot three' }),
		})
		const worn = await exports.default.fetch(`${ORIGIN}/outfits/me`, { headers: await bearer() })
		expect(((await worn.json()) as { Name: string | null }).Name).toBe(null)
	})

	test('PUT /outfits/me refuses an aura or body paint without Plus', async () => {
		const outfit = (auraId: number | null, bodyPaint: string | null, Slot: number) => ({
			DataVersion: 10,
			CustomizationSettings: JSON.stringify({
				AvatarVersion: 10,
				...(auraId !== null && { AuraData: { Id: auraId } }),
				...(bodyPaint !== null && { BodyPaint: bodyPaint }),
			}),
			Selections: [],
			Slot,
		})
		const put = async (body: unknown, headers: Record<string, string>) =>
			exports.default.fetch(`${ORIGIN}/outfits/me`, {
				method: 'PUT',
				headers: { ...headers, 'content-type': 'application/json' },
				body: JSON.stringify(body),
			})
		const paint = '44d7e2a4-ae8d-4b95-8686-63e0f7d1ef8b'

		// No Plus: an aura, body paint, or both are refused and nothing lands in the slot.
		const refused = await put(outfit(14, null, 5), await bearer('4444'))
		expect(refused.status).toBe(403)
		expect(await refused.json()).toEqual({
			Success: false,
			Error: 'Rec Room Plus is required to wear an aura',
			error_id: null,
		})
		const painted = await put(outfit(null, paint, 5), await bearer('4444'))
		expect(painted.status).toBe(403)
		expect(((await painted.json()) as { Error: string }).Error).toBe(
			'Rec Room Plus is required to wear body paint'
		)
		const both = await put(outfit(14, paint, 5), await bearer('4444'))
		expect(((await both.json()) as { Error: string }).Error).toBe(
			'Rec Room Plus is required to wear an aura or body paint'
		)
		const saved = await exports.default.fetch(`${ORIGIN}/outfits/me/saved`, {
			headers: await bearer('4444'),
		})
		expect(((await saved.json()) as { Slot: number }[]).some((o) => o.Slot === 5)).toBe(false)

		// No Plus, neither perk (absent, aura Id 0, empty or all-zero paint): saves as before.
		expect((await put(outfit(null, null, 0), await bearer('4444'))).status).toBe(200)
		expect((await put(outfit(0, '', 0), await bearer('4444'))).status).toBe(200)
		expect(
			(await put(outfit(0, '00000000-0000-0000-0000-000000000000', 0), await bearer('4444'))).status
		).toBe(200)

		// Plus: both save.
		const plus = await put(outfit(14, paint, 5), await bearer('4444', undefined, undefined, true))
		expect(plus.status).toBe(200)
		expect(await plus.json()).toEqual({ Success: true, Error: null, error_id: null })
	})

	test('GET /outfits/me/saved lists every saved slot, ordered by slot', async () => {
		const anon = await exports.default.fetch(`${ORIGIN}/outfits/me/saved`)
		expect(anon.status).toBe(401)

		// A distinct account, so this doesn't depend on what the tests above saved for 42.
		const saved = async (sub: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/outfits/me/saved`, {
				headers: await bearer(sub),
			})
			expect(res.status).toBe(200)
			return (await res.json()) as Array<Record<string, unknown>>
		}

		// A player who has never saved gets [], not the empty-outfit envelope `/outfits/me`
		// serves — an empty wardrobe is an empty list.
		expect(await saved('4242')).toEqual([])

		const outfit = (slot: number, name: string | null) => ({
			DataVersion: 2,
			LegacyData: {
				SelectionsV1: '193a3bf9-abc0-4d78-8d63-92046908b1c5,,0',
				SelectionsV2: '{"selections":[]}',
				FaceFeatures: '{"ver":7}',
				SkinColor: 'Dc6StLFk60u5iUTrb3_C3w',
				HairColor: 'UAT0OaWEkUG-mWDIyiX1Kg',
			},
			CustomizationSettings: '{"AvatarVersion":2,"AvatarBodyType":0}',
			Selections: [],
			Slot: slot,
			Name: name,
			Accessibility: 1,
			ThumbnailFileName: null,
		})

		// Saved out of order, to prove the list is ordered by slot rather than by write time.
		for (const [slot, name] of [
			[2, 'two'],
			[0, null],
		] as Array<[number, string | null]>) {
			await exports.default.fetch(`${ORIGIN}/outfits/me`, {
				method: 'PUT',
				headers: { ...(await bearer('4242')), 'content-type': 'application/json' },
				body: JSON.stringify(outfit(slot, name)),
			})
		}

		// Slot 0 is in the list: it is the outfit being worn, but it is a saved slot too, and
		// the client picks the slot it writes. Each row comes back verbatim.
		expect(await saved('4242')).toEqual([outfit(0, null), outfit(2, 'two')])

		// Another account's wardrobe is its own.
		expect(await saved('4343')).toEqual([])
	})

	test('POST /outfits/bulk serves each account’s worn outfit, keyed by id', async () => {
		const bulk = async (body: unknown, sub?: string) =>
			exports.default.fetch(`${ORIGIN}/outfits/bulk`, {
				method: 'POST',
				headers: {
					...(sub === undefined ? {} : await bearer(sub)),
					'content-type': 'application/json',
				},
				body: JSON.stringify(body),
			})

		// Two accounts with a saved outfit, and one with none.
		const outfitFor = (skin: string) => ({
			DataVersion: 2,
			LegacyData: {
				SelectionsV1: '193a3bf9-abc0-4d78-8d63-92046908b1c5,,0',
				SelectionsV2: '{"selections":[]}',
				FaceFeatures: '{"ver":7}',
				SkinColor: skin,
				HairColor: 'UAT0OaWEkUG-mWDIyiX1Kg',
			},
			CustomizationSettings: '{"AvatarVersion":2,"AvatarBodyType":0}',
			Selections: [],
			Slot: 0,
			Name: '',
			Accessibility: 1,
			ThumbnailFileName: null,
		})
		const saved = new Map([
			[187, outfitFor('skin-187')],
			[220, outfitFor('skin-220')],
		])
		for (const [accountId, outfit] of saved) {
			const res = await exports.default.fetch(`${ORIGIN}/outfits/me`, {
				method: 'PUT',
				headers: { ...(await bearer(String(accountId))), 'content-type': 'application/json' },
				body: JSON.stringify(outfit),
			})
			expect(res.status).toBe(200)
		}

		expect((await bulk({ AccountIds: [187] })).status).toBe(401)

		const res = await bulk(
			{ AccountIds: [187, 220], UnityAssetTarget: null, UnityAssetVersion: null },
			'42'
		)
		expect(res.status).toBe(200)
		// A map keyed by the account id as a STRING, each value the outfit exactly as saved —
		// the JSON-in-a-string fields are still strings.
		expect(await res.json()).toEqual({
			OutfitsByAccountId: {
				'187': saved.get(187),
				'220': saved.get(220),
			},
		})

		// An account with nothing saved is ABSENT rather than carrying a null, and a repeated
		// id collapses instead of appearing twice.
		const sparse = await bulk({ AccountIds: [187, 999888, 187] }, '42')
		expect(await sparse.json()).toEqual({ OutfitsByAccountId: { '187': saved.get(187) } })

		// No ids is an empty map, not every outfit on the server.
		expect(await (await bulk({ AccountIds: [] }, '42')).json()).toEqual({ OutfitsByAccountId: {} })

		// 99 distinct accounts is the most one request may name — one query, one round trip.
		const atCap = [...Array.from({ length: 98 }, (_, i) => 500000 + i), 220]
		expect(await (await bulk({ AccountIds: atCap }, '42')).json()).toEqual({
			OutfitsByAccountId: { '220': saved.get(220) },
		})
		// One more is refused rather than answered in part, which would read as "those
		// accounts have no outfit". Duplicates don't count against the cap.
		expect((await bulk({ AccountIds: [...atCap, 500999] }, '42')).status).toBe(400)
		expect((await bulk({ AccountIds: [...atCap, ...atCap] }, '42')).status).toBe(200)

		// An unparseable body is a 400, like the save's. (A body that parses but isn't an
		// object — a bare string, say — names no accounts and so answers an empty map.)
		const bad = await exports.default.fetch(`${ORIGIN}/outfits/bulk`, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'content-type': 'application/json' },
			body: 'not json',
		})
		expect(bad.status).toBe(400)
	})

	test('PUT /outfits/me 400s on an unparseable body', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/outfits/me`, {
			method: 'PUT',
			headers: { ...(await bearer()), 'content-type': 'application/json' },
			body: 'not json',
		})
		expect(res.status).toBe(400)
	})

	test('GET /api/players/v1/progression/xpEarnedToday is a bare 0', async () => {
		// A plain int on the client. It must not fall through to `/progression/:id`, which
		// would read the path segment as an account id and answer a progression OBJECT.
		const res = await exports.default.fetch(`${ORIGIN}/api/players/v1/progression/xpEarnedToday`)
		expect(res.status).toBe(200)
		expect(await res.json()).toBe(0)
	})

	test('GET /api/progressionEvents/active is a bare 18 (no auth)', async () => {
		// A hardcoded stub: the id of an archived event (0 would mean "no active event").
		// A 404 would stall the client's load instead.
		const res = await exports.default.fetch(`${ORIGIN}/api/progressionEvents/active`)
		expect(res.status).toBe(200)
		expect(await res.json()).toBe(18)
	})

	test('GET /api/progressionEvents/event/:id serves the archived event verbatim', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/progressionEvents/event/18`)
		expect(res.status).toBe(200)
		expect(res.headers.get('content-type')).toContain('application/json')
		expect(await res.json()).toMatchObject({
			ProgressionEventId: 18,
			Name: 'Yetis Challenge',
			Rewards: [],
			KeepsakeRoomLists: [],
			EventLeaderboardId: 18,
		})

		// A keepsake room's id is 64-bit: it has to reach the client as written, not as the
		// nearest double (…705361 parses to …705000), so the body is checked as text.
		const base = await exports.default.fetch(`${ORIGIN}/api/progressionEvents/event/8`)
		expect(await base.text()).toContain('"RoomId": 8364812036745705361')

		// The archive has gaps, and an id it doesn't hold is a 404.
		const missing = await exports.default.fetch(`${ORIGIN}/api/progressionEvents/event/4`)
		expect(missing.status).toBe(404)
	})

	test('GET /api/progressionEvents/record/:id is an empty record for the caller', async () => {
		const url = `${ORIGIN}/api/progressionEvents/record/18`
		expect((await exports.default.fetch(url)).status).toBe(401)

		const res = await exports.default.fetch(url, { headers: await bearer('2') })
		expect(res.status).toBe(200)
		expect(await res.json()).toStrictEqual({
			AccountId: 2,
			ProgressionEventId: 18,
			Xp: 0,
			GameMinutesToday: 0,
			RewardsCollected: 0,
			BonusRewardsCollected: 0,
			XpBoostLastPurchasedAt: null,
			PremiumRewardsCollected: 0,
			LimitedRewardCollectionState: 0,
		})

		// The id is echoed, whichever event is asked for.
		const other = await exports.default.fetch(`${ORIGIN}/api/progressionEvents/record/7`, {
			headers: await bearer('2'),
		})
		expect(await other.json()).toMatchObject({ ProgressionEventId: 7 })
	})

	test('GET /api/purchasableXpBoosts/activations is the empty page', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/purchasableXpBoosts/activations`)
		expect(res.status).toBe(200)
		expect(await res.json()).toStrictEqual({ Results: [], TotalResults: 0 })
	})

	test('GET /api/rooms/v1/filters returns an object with filter arrays', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/rooms/v1/filters`)
		expect(res.status).toBe(200)
		const body = (await res.json()) as { PinnedFilters: string[]; PopularFilters: string[] }
		expect(Array.isArray(body.PinnedFilters)).toBe(true)
		expect(Array.isArray(body.PopularFilters)).toBe(true)
	})

	test('GET /api/keepsakes/globalconfig returns the keepsake config', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/keepsakes/globalconfig`)
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ KeepsakeFeatureEnabled: true })
	})

	test('GET /api/keepsakes/rooms/:id returns 204; categories returns an empty result set', async () => {
		const room = await exports.default.fetch(`${ORIGIN}/api/keepsakes/rooms/1`)
		expect(room.status).toBe(204)
		// A result set, not a list: the client parses this one as an object and an array
		// fails it outright ("expected '{', actual '['").
		const cats = await exports.default.fetch(`${ORIGIN}/api/keepsakes/categories`)
		expect(cats.status).toBe(200)
		expect(await cats.json()).toEqual({ Results: [], TotalResults: 0 })
	})

	test('POST /statsigUserProperties returns the StatsigEnabled flag', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/statsigUserProperties`, { method: 'POST' })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true })
	})

	test('GET /voice/config returns an object', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/voice/config`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({})
	})

	test('GET /api/inventions/v2/mine 401s without a bearer token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`)
		expect(res.status).toBe(401)
	})

	test('GET /api/inventions/v2/mine returns [] for a player with none', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
			headers: await bearer('7777'),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual([])
	})

	test('GET /api/inventions/v2/mine serves a v3-published invention as public', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('5149')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Published the old way', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}`,
			{ headers: await bearer('5149') }
		)

		// `v3/publish` names no accessibility, so the record keeps the 0 a save mints. The
		// 2025 client has no `IsPublished` to read, only `Accessibility` — 0 is Private.
		const mine = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
			headers: await bearer('5149'),
		})
		expect((await mine.json()) as SavedInvention[]).toMatchObject([
			{ InventionId: Invention.InventionId, IsPublished: true, Accessibility: 1 },
		])

		// Published, so it would otherwise turn up in the feeds the later tests count.
		await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5149')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: Invention.InventionId }),
		})
	})

	test('POST /api/inventions/v6/save persists the invention and lists it in mine', async () => {
		const body = {
			name: '071126 13:10:50',
			description: 'No description yet',
			imageName: '2026-07-11/0ff3d5f9-e544-422d-84a0-dec46195a82b.jpg',
			instantiationCost: 103,
			lightsCost: 0,
			chipsCost: 0,
			cloudVariablesCost: 0,
			aiCost: 0,
			creationRoomId: 73,
			inventionDataFilename: '2026-07-11/cc15a7fa-2e81-4da0-b8f1-2a4dcd8ae1a3',
			referencedInventions: [],
			creatorAccountRole: 255,
		}
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('5150')), 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		})
		expect(res.status).toBe(200)
		// Save answers with the `{ Status, Invention, InventionVersion }` envelope —
		// the version sits alongside the invention, not only nested inside it.
		const result = (await res.json()) as InventionSaveResult
		expect(result.Status).toBe(0)
		const saved = result.Invention
		expect(saved.InventionId).toBeGreaterThan(0)
		expect(saved.CreatorPlayerId).toBe(5150)
		expect(saved.Name).toBe(body.name)
		expect(saved.Description).toBe(body.description)
		expect(saved.ImageName).toBe(body.imageName)
		// Costs + the data blob live on the version. The blob name always carries the
		// `.inv` extension the client expects, whether or not the client sent it.
		expect(result.InventionVersion).toMatchObject({
			InventionId: saved.InventionId,
			VersionNumber: 1,
			InstantiationCost: 103,
			LightsCost: 0,
			BlobName: `${body.inventionDataFilename}.inv`,
		})
		expect(saved.CurrentVersion.BlobName).toBe(`${body.inventionDataFilename}.inv`)

		// An extension the client already supplied isn't doubled up.
		const withExt = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('5150')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Already Suffixed', inventionDataFilename: '2026-07-12/x.inv' }),
		})
		expect(((await withExt.json()) as InventionSaveResult).InventionVersion.BlobName).toBe(
			'2026-07-12/x.inv'
		)
		expect(saved.CreationRoomId).toBe(73)
		// The creator gets Unlimited (the client's creatorAccountRole is a room role, not
		// an invention permission, so it's ignored); everyone else starts at UseOnly.
		expect(saved.CreatorPermission).toBe(100)
		expect(saved.GeneralPermission).toBe(20)
		expect(saved.AllowTrial).toBe(true)
		// Freshly saved → private/unpublished until the player publishes it.
		expect(saved.IsPublished).toBe(false)
		expect(saved.FirstPublishedAt).toBeNull()
		expect(typeof saved.CreatedAt).toBe('string')

		const mine = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
			headers: await bearer('5150'),
		})
		expect(mine.status).toBe(200)
		const list = (await mine.json()) as SavedInvention[]
		expect(list.map((i) => i.InventionId)).toContain(saved.InventionId)
		// The 2025 client decodes this list into its flat `RRInvention`, so every key of
		// that DTO is present even on a v6 record that stores none of them — and the keys
		// the older client reads are still there beside them.
		expect(list.find((i) => i.InventionId === saved.InventionId)).toMatchObject({
			UgcVersion: 1,
			LatestVersionNumber: 1,
			ForceCannotPublish: false,
			IsRecRoomApproved: false,
			DisplayMetadataJson: null,
			Accessibility: 0,
			IsPublished: false,
			CurrentVersion: { VersionNumber: 1 },
		})

		// The saved invention is fetchable by id via the v1 lookup.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${saved.InventionId}`
		)
		expect(one.status).toBe(200)
		expect((await one.json()) as SavedInvention).toMatchObject({ InventionId: saved.InventionId })
	})

	test('POST /api/inventions/v9/save answers the enveloped result the client reads', async () => {
		const body = {
			name: '082926 13:42:46',
			description: 'No description yet',
			imageName: 'invention/2026-08-29/52c1e282-76f5-4974-975f-d85060884085.jpg',
			hasBetaContent: false,
			instantiationCost: 101,
			lightsCost: 0,
			chipsCost: 0,
			cloudVariablesCost: 0,
			aiCost: 0,
			ugcVersion: 1,
			creationRoomId: 398,
			inventionDataFilename: '2026-08-29/cb608051-f38b-4ef2-aa8a-a26eb0195b2b.inv',
			referencedInventions: [],
			referencedUnityAssetIds: [],
			creatorAccountRole: 255,
			convertedFromInventionId: null,
			displayMetadataJson: '{"0":0,"99":0}',
			longDescription: '',
			tagsRequest: { AutoTags: ['small'], CustomTags: null },
		}
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5151')), 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		})
		expect(res.status).toBe(200)

		// v9 is ENVELOPED where v6 is bare. The client checks Success and then reads
		// Value.Invention.InventionId — unguarded, so a true Success with a null Value is
		// the one shape that takes it down.
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		expect(result.Error).toBeNull()
		expect(result.error_id).toBeNull()
		const value = result.Value
		if (value === null) throw new Error('Value must not be null on a successful save')
		expect(value.Status).toBe(0)
		expect(Object.keys(value).sort()).toEqual([
			'Invention',
			'InventionVersion',
			'Status',
			'TagsResponse',
		])

		const saved = value.Invention
		expect(saved.InventionId).toBeGreaterThan(0)
		expect(saved.CreatorPlayerId).toBe(5151)
		expect(saved.Name).toBe(body.name)
		expect(saved.CreationRoomId).toBe(398)
		expect(saved.DisplayMetadataJson).toBe('{"0":0,"99":0}')
		// UgcVersion is an INVENTION field here, next to the version numbers — not a
		// version one, where its twin HasBetaContent lives.
		expect(saved.UgcVersion).toBe(1)
		expect(saved.CurrentVersionNumber).toBe(1)
		expect(saved.LatestVersionNumber).toBe(1)
		// The v9 RRInvention has no nested version, no Referenced* and no IsPublished —
		// the client reads publication from FirstPublishedAt.
		expect(saved).not.toHaveProperty('CurrentVersion')
		expect(saved).not.toHaveProperty('ReferencedInventions')
		expect(saved).not.toHaveProperty('IsPublished')
		expect(saved.FirstPublishedAt).toBeNull()

		// Costs, the blob and the beta flag ride on the version beside it. No AICost: the
		// request sends one and this DTO has nowhere to put it.
		expect(value.InventionVersion).toMatchObject({
			InventionId: saved.InventionId,
			VersionNumber: 1,
			InstantiationCost: 101,
			HasBetaContent: false,
			BlobName: body.inventionDataFilename,
			UgcAccessibility: null,
			ReferencedInventions: [],
			ReferencedUnityAssetIds: [],
		})
		expect(value.InventionVersion).not.toHaveProperty('AICost')

		// The tagsRequest is applied as `v1/settags` would have applied it, and answered
		// the way settags answers: a result code and the bare tag NAMES.
		expect(value.TagsResponse).toEqual({ Result: 0, Tags: ['small'] })
		const details = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=${saved.InventionId}`
		)
		expect(await details.json()).toEqual({ Tags: [{ Tag: 'small', Type: 2 }] })

		// Stored once, read by every version: the older lookup still serves the record it
		// always did, nested CurrentVersion and all.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${saved.InventionId}`
		)
		expect((await one.json()) as SavedInvention).toMatchObject({
			InventionId: saved.InventionId,
			IsPublished: false,
			CurrentVersion: { BlobName: body.inventionDataFilename },
		})
	})

	test('POST /api/inventions/v8/addversion makes a new current version and archives the old', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5160')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Versioned',
				inventionDataFilename: '2026-12-20/first.inv',
				ugcVersion: 2,
				instantiationCost: 50,
				lightsCost: 2,
				tagsRequest: { AutoTags: ['small'], CustomTags: null },
			}),
		})
		const saved = ((await save.json()) as InventionSaveV9Result).Value!.Invention
		const id = saved.InventionId

		// The body the 20260323 client sends (AddVersionInventionRequestDTO), camelCase.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
			method: 'POST',
			headers: { ...(await bearer('5160')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				inventionId: id,
				hasBetaContent: false,
				instantiationCost: 80,
				chipsCost: 3,
				ugcVersion: 2,
				creationRoomId: 398,
				inventionDataFilename: '2026-12-20/second.inv',
				referencedInventions: [],
				referencedUnityAssetIds: [],
				tagsRequest: null,
			}),
		})
		expect(res.status).toBe(200)
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		const value = result.Value!
		expect(value.Invention.InventionId).toBe(id)
		expect(value.Invention.CurrentVersionNumber).toBe(2)
		expect(value.InventionVersion).toMatchObject({
			VersionNumber: 2,
			BlobName: '2026-12-20/second.inv',
			InstantiationCost: 80,
			ChipsCost: 3,
			// Omitted costs keep the previous version's.
			LightsCost: 2,
		})
		// No tagsRequest keeps the stored tags.
		expect(value.TagsResponse?.Tags).toEqual(['small'])

		// The current version is the new blob; the old one is still served by number.
		const current = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=${id}&version=0`
		)
		expect(((await current.json()) as { BlobName: string }).BlobName).toBe('2026-12-20/second.inv')
		const old = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=${id}&version=1`
		)
		expect(old.status).toBe(200)
		expect(((await old.json()) as { BlobName: string }).BlobName).toBe('2026-12-20/first.inv')

		const list = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/versions?inventionId=${id}`
		)
		expect(list.status).toBe(200)
		const versions = (await list.json()) as Array<{ VersionNumber: number; BlobName: string }>
		expect(versions.map((v) => [v.VersionNumber, v.BlobName])).toEqual([
			[1, '2026-12-20/first.inv'],
			[2, '2026-12-20/second.inv'],
		])

		// The legacy record follows the new version too.
		const record = await exports.default.fetch(`${ORIGIN}/api/inventions/v1?inventionId=${id}`)
		expect((await record.json()) as SavedInvention).toMatchObject({
			CurrentVersionNumber: 2,
			CurrentVersion: { BlobName: '2026-12-20/second.inv' },
		})
	})

	test('POST /api/inventions/v8/addversion refuses someone else’s invention through the envelope', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5161')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/mine.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
			method: 'POST',
			headers: { ...(await bearer('5162')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionId: id, inventionDataFilename: '2026-12-20/stolen.inv' }),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'Not your invention',
			error_id: null,
		})
		const versions = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/versions?inventionId=${id}`
		)
		expect(((await versions.json()) as unknown[]).length).toBe(1)
	})

	test('POST /api/inventions/v8/addversion answers the envelope when the data filename is empty', async () => {
		const headers = { ...(await bearer('5165')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/empty-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionId: id, inventionDataFilename: '  ' }),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'inventionDataFilename is required',
			error_id: null,
		})
		expect((await getInventionById(env.DB, id))?.CurrentVersionNumber).toBe(1)
	})

	test('POST /api/inventions/v8/addversion with a refused tagsRequest keeps the tags and makes the version', async () => {
		const headers = { ...(await bearer('5166')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				inventionDataFilename: '2026-12-20/tags-1.inv',
				tagsRequest: { AutoTags: ['small'], CustomTags: null },
			}),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
			method: 'POST',
			headers,
			body: JSON.stringify({
				inventionId: id,
				inventionDataFilename: '2026-12-20/tags-2.inv',
				tagsRequest: { AutoTags: ['small'], CustomTags: ['bad-tag'] },
			}),
		})
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		expect(result.Value!.Invention.CurrentVersionNumber).toBe(2)
		expect(result.Value!.TagsResponse).toEqual({ Result: 1, Tags: ['small'] })
		expect((await getInventionById(env.DB, id))?.Tags?.map((t) => t.Tag)).toEqual(['small'])
	})

	test('addInventionVersion refuses a stale update instead of making a second version 2', async () => {
		const headers = { ...(await bearer('5167')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/race-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		// Two updates that both read version 1: only the first may become version 2. The
		// route turns the second's refusal into the v9 envelope (200, Success false).
		const stale = (await getInventionById(env.DB, id))!
		const won = await addInventionVersion(env.DB, env.CDN_ASSETS, stale, {
			inventionDataFilename: '2026-12-20/race-2.inv',
		})
		expect('invention' in won).toBe(true)
		const lost = await addInventionVersion(env.DB, env.CDN_ASSETS, stale, {
			inventionDataFilename: '2026-12-20/race-2b.inv',
		})
		expect(lost).toEqual({ refused: 'changed' })
		const stored = (await getInventionById(env.DB, id))!
		expect(stored.CurrentVersionNumber).toBe(2)
		expect(stored.CurrentVersion.BlobName).toBe('2026-12-20/race-2.inv')
	})

	test('POST /api/inventions/v8/addversion past the cap prunes the oldest versions, keeping version 1', async () => {
		const headers = { ...(await bearer('5168')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/limit-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		// Jump the record to the cap rather than saving 100 times: versions 1..99 archived,
		// version 100 current.
		await env.DB.prepare(
			"UPDATE invention SET data = json_set(data, '$.CurrentVersionNumber', ?1, '$.CurrentVersion.VersionNumber', ?1) WHERE id = ?2"
		)
			.bind(MAX_INVENTION_VERSIONS, id)
			.run()
		for (let n = 1; n < MAX_INVENTION_VERSIONS; n++) {
			await env.DB.prepare(
				'INSERT INTO invention_version (invention_id, version_number, data, created_at) VALUES (?1, ?2, ?3, ?4)'
			)
				.bind(
					id,
					n,
					JSON.stringify({ InventionId: id, VersionNumber: n, BlobName: `limit-${n}.inv` }),
					'2026-12-20T00:00:00.000Z'
				)
				.run()
		}

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionId: id, inventionDataFilename: '2026-12-20/limit-2.inv' }),
		})
		expect(res.status).toBe(200)
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		// The number keeps counting up; only the history is trimmed.
		expect(result.Value!.Invention.CurrentVersionNumber).toBe(MAX_INVENTION_VERSIONS + 1)

		const list = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/versions?inventionId=${id}`
		)
		const numbers = ((await list.json()) as Array<{ VersionNumber: number }>).map(
			(v) => v.VersionNumber
		)
		expect(numbers.length).toBe(MAX_INVENTION_VERSIONS)
		expect(numbers[0]).toBe(1)
		expect(numbers[1]).toBe(3)
		expect(numbers.at(-1)).toBe(MAX_INVENTION_VERSIONS + 1)
		expect(numbers).toEqual([...numbers].sort((a, b) => a - b))

		const version = async (n: number) =>
			(
				await exports.default.fetch(
					`${ORIGIN}/api/inventions/v1/version?inventionId=${id}&version=${n}`
				)
			).status
		expect(await version(1)).toBe(200)
		expect(await version(2)).toBe(404)
		expect(await version(3)).toBe(200)
	})

	test('POST /api/inventions/v8/addversion refuses bad costs and oversized inputs through the envelope', async () => {
		const headers = { ...(await bearer('5174')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/bounds-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		const add = async (extra: Record<string, unknown>) =>
			(await (
				await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
					method: 'POST',
					headers,
					body: JSON.stringify({
						inventionId: id,
						inventionDataFilename: '2026-12-20/bounds-2.inv',
						...extra,
					}),
				})
			).json()) as InventionSaveV9Result

		const bad: Array<Record<string, unknown>> = [
			{ instantiationCost: -1 },
			{ lightsCost: 1.5 },
			{ chipsCost: -0.5 },
			{ cloudVariablesCost: -10 },
			{ aiCost: 2.25 },
			{ inventionDataFilename: 'a'.repeat(257) },
			{ referencedInventions: Array.from({ length: 1001 }, (_, i) => i) },
			{ referencedUnityAssetIds: Array.from({ length: 1001 }, () => 'a') },
			{ referencedUnityAssetIds: ['a'.repeat(65)] },
		]
		for (const extra of bad) {
			const result = await add(extra)
			expect(result.Success, JSON.stringify(extra).slice(0, 60)).toBe(false)
			expect(result.Value).toBeNull()
			expect(typeof result.Error).toBe('string')
		}
		expect((await getInventionById(env.DB, id))?.CurrentVersionNumber).toBe(1)

		// The edges are fine: zero costs, 256-character names, 1000 references, 64-character ids.
		const edge = await add({
			instantiationCost: 0,
			inventionDataFilename: `${'a'.repeat(252)}.inv`,
			referencedInventions: Array.from({ length: 1000 }, (_, i) => i),
			referencedUnityAssetIds: ['a'.repeat(64)],
		})
		expect(edge.Success).toBe(true)
	})

	test('addInventionVersion archives under the record’s CurrentVersionNumber, not the version’s own', async () => {
		const headers = { ...(await bearer('5175')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/legacy-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		// A legacy record whose two numbers disagree.
		await env.DB.prepare(
			"UPDATE invention SET data = json_set(data, '$.CurrentVersionNumber', 5) WHERE id = ?1"
		)
			.bind(id)
			.run()
		const stale = (await getInventionById(env.DB, id))!
		expect(stale.CurrentVersion.VersionNumber).toBe(1)

		const added = await addInventionVersion(env.DB, env.CDN_ASSETS, stale, {
			inventionDataFilename: '2026-12-20/legacy-2.inv',
		})
		expect('invention' in added).toBe(true)
		const { results } = await env.DB.prepare(
			'SELECT version_number, data FROM invention_version WHERE invention_id = ?1'
		)
			.bind(id)
			.all<{ version_number: number; data: string }>()
		expect(results.map((r) => r.version_number)).toEqual([5])
		expect((JSON.parse(results[0]!.data) as { VersionNumber: number }).VersionNumber).toBe(5)
	})

	test('backfilling a stale blob hash never reverts a version added meanwhile', async () => {
		const headers = { ...(await bearer('5176')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/hash-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		// A reader sees version 1 with no hash; the blob lands; an addversion makes version 2.
		const stale = (await getInventionById(env.DB, id))!
		expect(stale.CurrentVersion.BlobHash).toBeNull()
		const data = new Uint8Array([4, 5, 6])
		await env.CDN_ASSETS.put('invention/2026-12-20/hash-1.inv', data, {
			sha256: await crypto.subtle.digest('SHA-256', data),
		})
		const added = await addInventionVersion(env.DB, env.CDN_ASSETS, stale, {
			inventionDataFilename: '2026-12-20/hash-2.inv',
		})
		expect('invention' in added).toBe(true)

		// The reader's backfill of the object it read must not write that object back.
		await backfillInventionBlobHash(env.DB, env.CDN_ASSETS, stale)
		const stored = (await getInventionById(env.DB, id))!
		expect(stored.CurrentVersionNumber).toBe(2)
		expect(stored.CurrentVersion.BlobName).toBe('2026-12-20/hash-2.inv')
		const archived = await env.DB.prepare(
			'SELECT version_number FROM invention_version WHERE invention_id = ?1'
		)
			.bind(id)
			.all<{ version_number: number }>()
		expect(archived.results.map((r) => r.version_number)).toEqual([1])

		// On the record it read, it fills the hash — and only the hash.
		const fresh = (await getInventionById(env.DB, id))!
		await env.CDN_ASSETS.put('invention/2026-12-20/hash-2.inv', data, {
			sha256: await crypto.subtle.digest('SHA-256', data),
		})
		await backfillInventionBlobHash(env.DB, env.CDN_ASSETS, fresh)
		const filled = (await getInventionById(env.DB, id))!
		expect(filled.CurrentVersion.BlobHash).toBe(await base64Sha256(data))
		expect(filled).toEqual({
			...fresh,
			CurrentVersion: { ...fresh.CurrentVersion, BlobHash: await base64Sha256(data) },
		})
	})

	test('editInvention re-reads and re-applies its change when a version landed meanwhile', async () => {
		const headers = { ...(await bearer('5177')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/edit-1.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		let calls = 0
		const edited = await editInvention(env.DB, id, async (invention) => {
			calls += 1
			// The first attempt is interrupted by another request adding version 2.
			if (calls === 1) {
				await addInventionVersion(env.DB, env.CDN_ASSETS, invention, {
					inventionDataFilename: '2026-12-20/edit-2.inv',
				})
			}
			return { ...invention, Price: 7 }
		})
		expect(calls).toBe(2)
		expect(edited?.Price).toBe(7)
		const stored = (await getInventionById(env.DB, id))!
		expect(stored.Price).toBe(7)
		expect(stored.CurrentVersionNumber).toBe(2)
		expect(stored.CurrentVersion.BlobName).toBe('2026-12-20/edit-2.inv')
		expect(await editInvention(env.DB, 987654, (i) => i)).toBeNull()
	})

	test('a deleted invention’s id is never reused', async () => {
		const headers = { ...(await bearer('5164')), 'Content-Type': 'application/json' }
		const save = async (file: string) =>
			(
				(await (
					await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
						method: 'POST',
						headers,
						body: JSON.stringify({ inventionDataFilename: file }),
					})
				).json()) as InventionSaveV9Result
			).Value!.Invention.InventionId

		const id = await save('2026-12-20/old-1.inv')
		await exports.default.fetch(`${ORIGIN}/api/inventions/v8/addversion`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionId: id, inventionDataFilename: '2026-12-20/old-2.inv' }),
		})
		await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ InventionId: id }),
		})

		// It was the newest, and MAX(id) + 1 must still not hand its id out again.
		expect(await save('2026-12-20/new-1.inv')).toBeGreaterThan(id)

		// Nor the id of one hard-deleted before the soft delete, which left only a buyer's row.
		const orphan = id + 50
		await grantInvention(env.DB, 5165, orphan)
		expect(await save('2026-12-20/new-2.inv')).toBeGreaterThan(orphan)
	})

	test('POST /api/inventions/v2/updateprice answers the v9 envelope', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5163')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/priced.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId

		const free = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/updateprice`, {
			method: 'POST',
			headers: { ...(await bearer('5163')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: id, Price: 0 }),
		})
		const ok = (await free.json()) as InventionSaveV9Result
		expect(ok.Success).toBe(true)
		expect(ok.Value!.Invention.InventionId).toBe(id)

		const tooHigh = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/updateprice`, {
			method: 'POST',
			headers: { ...(await bearer('5163')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: id, Price: 5000 }),
		})
		expect(tooHigh.status).toBe(200)
		expect(((await tooHigh.json()) as InventionSaveV9Result).Success).toBe(false)
	})

	test('POST /api/inventions/v2/accessibility sets unlisted, and private unpublishes', async () => {
		const headers = { ...(await bearer('5170')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/access.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ InventionId: id, Accessibility: 1 }),
		})
		const set = async (body: unknown) =>
			(await (
				await exports.default.fetch(`${ORIGIN}/api/inventions/v2/accessibility`, {
					method: 'POST',
					headers,
					body: JSON.stringify(body),
				})
			).json()) as InventionSaveV9Result
		const stored = async () =>
			(await (
				await exports.default.fetch(`${ORIGIN}/api/inventions/v1?inventionId=${id}`, {
					headers: await bearer('5170'),
				})
			).json()) as SavedInvention

		// By name, as Utf8Json may send the enum.
		const unlisted = await set({ InventionId: id, VersionNumber: 1, NewAccessibility: 'Unlisted' })
		expect(unlisted.Success).toBe(true)
		expect(await stored()).toMatchObject({ Accessibility: 2, IsPublished: true })

		const priv = await set({ InventionId: id, VersionNumber: 1, NewAccessibility: 0 })
		expect(priv.Success).toBe(true)
		expect(await stored()).toMatchObject({ Accessibility: 0, IsPublished: false })

		expect((await set({ InventionId: id, NewAccessibility: 'Everyone' })).Success).toBe(false)
	})

	test('POST /api/inventions/v2/accessibility refuses inherited object keys and stores nothing', async () => {
		const headers = { ...(await bearer('5172')), 'Content-Type': 'application/json' }
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/inherit.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		const set = async (value: unknown, authHeaders = headers) =>
			(await (
				await exports.default.fetch(`${ORIGIN}/api/inventions/v2/accessibility`, {
					method: 'POST',
					headers: authHeaders,
					body: JSON.stringify({ InventionId: id, VersionNumber: 1, NewAccessibility: value }),
				})
			).json()) as InventionSaveV9Result

		for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			const result = await set(name)
			expect(result.Success, name).toBe(false)
			expect(result.Value, name).toBeNull()
			expect(result.Error, name).toBe('NewAccessibility must be Private, Public or Unlisted')
			expect((await getInventionById(env.DB, id))?.Accessibility, name).toBe(0)
		}

		// Names in any case, the number, and the number as a string all work.
		for (const [value, expected] of [
			['Public', 1],
			['Unlisted', 2],
			['public', 1],
			[2, 2],
			[1, 1],
			['2', 2],
			['1', 1],
			['0', 0],
		] as const) {
			const result = await set(value)
			expect(result.Success, String(value)).toBe(true)
			expect((await getInventionById(env.DB, id))?.Accessibility, String(value)).toBe(expected)
		}
		expect((await set('3')).Success).toBe(false)
		expect((await set('')).Success).toBe(false)

		// An unpublished draft only remembers Public for its next publish.
		await set('Public')
		expect(await getInventionById(env.DB, id)).toMatchObject({
			Accessibility: 1,
			IsPublished: false,
		})

		// Someone else's invention is refused, and nothing changes.
		const other = await set('Unlisted', {
			...(await bearer('5173')),
			'Content-Type': 'application/json',
		})
		expect(other.Success).toBe(false)
		expect(other.Error).toBe('Not your invention')
		expect((await getInventionById(env.DB, id))?.Accessibility).toBe(1)
	})

	test('parsePermissionLevel ignores inherited object keys and takes names or numbers', () => {
		for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
			expect(parsePermissionLevel(name), name).toBeUndefined()
		}
		expect(parsePermissionLevel('useonly')).toBe(20)
		expect(parsePermissionLevel('Edit_And_Save')).toBe(40)
		expect(parsePermissionLevel('20')).toBe(20)
		expect(parsePermissionLevel('0')).toBe(0)
		expect(parsePermissionLevel('nonsense')).toBeUndefined()
	})

	test('POST /api/inventions/v2/updateprice gates prices above 0 on Plus and on the creator', async () => {
		const owner = {
			...(await bearer('5178', undefined, undefined, true)),
			'Content-Type': 'application/json',
		}
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: owner,
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/gate.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		const price = async (sub: string, plus: boolean, Price: number) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/updateprice`, {
				method: 'POST',
				headers: {
					...(await bearer(sub, undefined, undefined, plus)),
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ InventionId: id, Price }),
			})
			expect(res.status).toBe(200)
			return (await res.json()) as InventionSaveV9Result
		}

		// Without Plus, selling is refused (a 200 in the envelope) and the price stands.
		const noPlus = await price('5178', false, 500)
		expect(noPlus).toEqual({
			Value: null,
			Success: false,
			Error: 'Rec Room Plus is required to sell an invention',
			error_id: null,
		})
		expect((await getInventionById(env.DB, id))?.Price).toBe(0)
		// Taking it off sale needs no Plus.
		expect((await price('5178', false, 0)).Success).toBe(true)
		// A fractional price is refused whatever the caller has.
		expect((await price('5178', true, 1.5)).Success).toBe(false)
		expect((await getInventionById(env.DB, id))?.Price).toBe(0)

		expect((await price('5178', true, 500)).Success).toBe(true)
		expect((await getInventionById(env.DB, id))?.Price).toBe(500)

		// A non-creator, Plus or not, is refused and the price stands.
		const other = await price('5179', true, 10)
		expect(other.Success).toBe(false)
		expect(other.Error).toBe('Not your invention')
		expect((await getInventionById(env.DB, id))?.Price).toBe(500)
	})

	test('POST /api/inventions/v1/updateprice refuses a fractional price', async () => {
		const headers = {
			...(await bearer('5180', undefined, undefined, true)),
			'Content-Type': 'application/json',
		}
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ name: 'Fractional', inventionDataFilename: 'frac.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/updateprice`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ InventionId: Invention.InventionId, Price: 1.5 }),
		})
		expect(res.status).toBe(400)
		expect(((await res.json()) as { error: string }).error).toBe('Price must be a whole number')
		expect((await getInventionById(env.DB, Invention.InventionId))?.Price).toBe(0)
	})

	test('GET /api/inventions/v1/versions lists one entry for an invention never updated', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5181')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/once.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		const res = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/versions?inventionId=${id}`
		)
		expect(res.status).toBe(200)
		const versions = (await res.json()) as Array<{ VersionNumber: number; BlobName: string }>
		expect(versions.map((v) => [v.VersionNumber, v.BlobName])).toEqual([[1, '2026-12-20/once.inv']])
	})

	test('/api/inventions/v1/dormskinsfromids matches the dormskin tag in any case', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5182')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionDataFilename: '2026-12-20/dorm-case.inv' }),
		})
		const id = ((await save.json()) as InventionSaveV9Result).Value!.Invention.InventionId
		// Written straight onto the record: saved tags are lowercased, so only a stored
		// mixed-case tag exercises the comparison.
		await env.DB.prepare(
			"UPDATE invention SET data = json_set(data, '$.Tags', json(?1)) WHERE id = ?2"
		)
			.bind(JSON.stringify([{ Tag: 'DormSkin', Type: 0 }]), id)
			.run()
		const res = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/dormskinsfromids?ids=${id}`
		)
		expect(await res.json()).toEqual([id])
	})

	test('GET /api/inventions/v1/specialTags answers both lists', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/specialTags`)
		expect(await res.json()).toEqual({ AutoTags: [], AGOnlyTags: [] })
	})

	test('/api/inventions/v1/dormskinsfromids keeps only the ids tagged dormskin', async () => {
		const save = async (tags: string[]) =>
			(
				(await (
					await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
						method: 'POST',
						headers: { ...(await bearer('5171')), 'Content-Type': 'application/json' },
						body: JSON.stringify({
							inventionDataFilename: '2026-12-20/dorm.inv',
							tagsRequest: { AutoTags: tags, CustomTags: null },
						}),
					})
				).json()) as InventionSaveV9Result
			).Value!.Invention.InventionId
		const skin = await save(['dormskin'])
		const plain = await save(['small'])

		const get = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/dormskinsfromids?ids=${plain},${skin}&ids=999999`
		)
		expect(await get.json()).toEqual([skin])

		const post = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/dormskinsfromids`, {
			method: 'POST',
			body: new URLSearchParams([
				['ids', String(skin)],
				['ids', String(plain)],
			]),
		})
		expect(await post.json()).toEqual([skin])
	})

	test('POST /api/inventions/v9/save leaves the v9-only keys off the stored record', async () => {
		// The same body a v6 client sends, posted at v9: nothing is back-filled, so the
		// record is the one v6 has always stored. The response still carries the full v9
		// projection — those fields have defaults there, not absences.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5152')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Bare Save', inventionDataFilename: 'bare.inv' }),
		})
		expect(res.status).toBe(200)
		const value = ((await res.json()) as InventionSaveV9Result).Value
		if (value === null) throw new Error('Value must not be null on a successful save')
		expect(value.Invention.UgcVersion).toBe(1)
		expect(value.Invention.DisplayMetadataJson).toBeNull()
		// A save always mints a version; the key is nullable only because econ's
		// `v3/buyInvention` answers in this same envelope and a buy mints none.
		expect(value.InventionVersion).not.toBeNull()
		expect(value.InventionVersion?.HasBetaContent).toBe(false)
		expect(value.TagsResponse).toEqual({ Result: 0, Tags: [] })

		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${value.Invention.InventionId}`
		)
		const stored = (await one.json()) as SavedInvention
		expect(stored).not.toHaveProperty('Tags')
		expect(stored).not.toHaveProperty('UgcVersion')
		expect(stored).not.toHaveProperty('ReferencedUnityAssetIds')
		expect(stored.CurrentVersion).not.toHaveProperty('HasBetaContent')
	})

	test('POST /api/inventions/v9/save refuses through the envelope, never a bare error', async () => {
		// A refusal the client can show is Success:false with a null Value — the branch
		// that reads Error and nothing else. A bare `{ error }` body would deserialize to
		// a null envelope and take the client down instead of failing the save.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5153')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'No Blob' }),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'inventionDataFilename is required',
			error_id: null,
		})

		// Even the 401 answers the envelope: an empty body is a null envelope to the
		// client, which is the crash, not a refusal.
		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Anon', inventionDataFilename: 'anon.inv' }),
		})
		expect(anon.status).toBe(401)
		expect((await anon.json()) as InventionSaveV9Result).toMatchObject({
			Value: null,
			Success: false,
		})
	})

	test('POST /api/inventions/v9/save keeps the save when a tag breaks the tag rule', async () => {
		// The reply carries a tag result of its own, so the two outcomes are separate: a
		// hyphen in a tag must not cost the player the build they just saved.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5154')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Tagged Badly',
				inventionDataFilename: 'tagged-badly.inv',
				tagsRequest: { AutoTags: ['small'], CustomTags: ['bad-tag'] },
			}),
		})
		expect(res.status).toBe(200)
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		const value = result.Value
		if (value === null) throw new Error('a refused tag must not refuse the save')
		expect(value.Invention.InventionId).toBeGreaterThan(0)

		// Non-zero result, and the whole list dropped rather than the offending tag alone —
		// the creator re-submits it through `v1/settags` and sees what took.
		expect(value.TagsResponse).toEqual({ Result: 1, Tags: [] })
		const details = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=${value.Invention.InventionId}`
		)
		expect(await details.json()).toEqual({ Tags: [] })

		// The invention is on the creator's shelf regardless.
		const mine = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
			headers: await bearer('5154'),
		})
		expect(((await mine.json()) as SavedInvention[]).map((i) => i.InventionId)).toEqual([
			value.Invention.InventionId,
		])
	})

	test('PUT /api/inventions/v2/metadata edits only the fields that aren’t null', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5160')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Before Edit',
				description: 'the original description',
				imageName: 'invention/before.jpg',
				inventionDataFilename: 'before-edit.inv',
				longDescription: 'the original blurb',
				tagsRequest: { AutoTags: ['small'], CustomTags: null },
			}),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId
		expect(inventionId).toBeGreaterThan(0)

		// The client sends the whole shape every time and marks what it isn't touching as
		// null — so a null Name must not blank the name.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { ...(await bearer('5160')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				InventionId: inventionId,
				Name: null,
				Description: 'devin test No description yet',
				LongDescription: null,
				ImageName: null,
				TagsRequest: null,
			}),
		})
		expect(res.status).toBe(200)
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		const value = result.Value
		if (value === null) throw new Error('Value must not be null on a successful edit')

		// The edit answers the UPDATED invention — the client re-renders the detail page
		// from it — in the same envelope the save answers.
		expect(value.Invention.Description).toBe('devin test No description yet')
		expect(value.Invention.Name).toBe('Before Edit')
		expect(value.Invention.ImageName).toBe('invention/before.jpg')
		expect(value.Invention.InventionId).toBe(inventionId)
		// A null TagsRequest leaves the stored tags alone, and they are still reported: the
		// list is what the invention HAS, not what this call changed.
		expect(value.TagsResponse).toEqual({ Result: 0, Tags: ['small'] })

		// And it stuck — including the long description, which the v9 Invention DTO has no
		// key for but the record keeps.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect((await one.json()) as SavedInvention).toMatchObject({
			Name: 'Before Edit',
			Description: 'devin test No description yet',
			LongDescription: 'the original blurb',
			Tags: [{ Tag: 'small', Type: 2 }],
		})
	})

	test('PUT /api/inventions/v2/metadata treats an empty string as a clear, not a null', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5161')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Clear Me',
				description: 'to be cleared',
				imageName: 'invention/clear-me.jpg',
				inventionDataFilename: 'clear-me.inv',
				longDescription: 'blurb to be cleared',
			}),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { ...(await bearer('5161')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				InventionId: inventionId,
				Name: null,
				Description: '',
				LongDescription: '',
				ImageName: '',
				TagsRequest: { AutoTags: ['large'], CustomTags: ['puzzle'] },
			}),
		})
		const value = ((await res.json()) as InventionSaveV9Result).Value
		if (value === null) throw new Error('Value must not be null on a successful edit')
		expect(value.Invention.Description).toBe('')
		expect(value.Invention.ImageName).toBe('')
		// TagsRequest replaces both lists wholesale, auto first, then custom.
		expect(value.TagsResponse).toEqual({ Result: 0, Tags: ['large', 'puzzle'] })

		// An empty name is not how a name is cleared — nothing can draw a nameless
		// invention, so it fails the same rule a save holds it to and nothing is written.
		const named = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { ...(await bearer('5161')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Name: '' }),
		})
		expect(named.status).toBe(200)
		expect((await named.json()) as InventionSaveV9Result).toMatchObject({
			Value: null,
			Success: false,
		})
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect(((await one.json()) as SavedInvention).Name).toBe('Clear Me')
	})

	// The permission picker's own call. `Permission` is the `GeneralPermission` ladder
	// number — 40 is EditAndSave — and it decides what OTHER players may do with the
	// invention, up to editing, re-publishing and charging for it.
	test('POST /api/inventions/v2/update sets the permission from the body', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5170')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Permission Me', inventionDataFilename: 'perm.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId
		expect(inventionId).toBeGreaterThan(0)

		// The body verbatim as the client posts it.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
			method: 'POST',
			headers: { ...(await bearer('5170')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 40 }),
		})
		expect(res.status).toBe(200)
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		// The UPDATED invention comes back in the envelope: the client re-renders the detail
		// sheet from `Value.Invention`, so a reply that omitted it would leave the old
		// permission on screen.
		expect(result.Value?.Invention.GeneralPermission).toBe(40)

		// And it stuck.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect(((await one.json()) as SavedInvention).GeneralPermission).toBe(40)
	})

	// THE gate. `GeneralPermission` is what lets another player edit, re-publish or charge
	// for someone's build, so a write that took the caller's word for the id would let
	// anyone hand themselves rights over any invention in the game. Refused in-band, the
	// way `v2/metadata` refuses — this client cannot parse a bare error body — and, the
	// part that matters, the stored permission must not move.
	test('POST /api/inventions/v2/update is gated to the invention’s creator', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5171')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Not Yours Either', inventionDataFilename: 'nye.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId
		const permissionNow = async () => {
			const one = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
			)
			return ((await one.json()) as SavedInvention).GeneralPermission
		}
		const before = await permissionNow()

		// Another player, granting themselves Unlimited (100) over someone else's build.
		const theirs = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
			method: 'POST',
			headers: { ...(await bearer('5172')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 100 }),
		})
		expect(theirs.status).toBe(200)
		expect(await theirs.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'Not your invention',
			error_id: null,
		})
		expect(await permissionNow()).toBe(before)

		// An unknown invention is the same kind of answer.
		const missing = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
			method: 'POST',
			headers: { ...(await bearer('5171')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: 987655, Permission: 40 }),
		})
		expect(missing.status).toBe(200)
		expect((await missing.json()) as InventionSaveV9Result).toMatchObject({
			Value: null,
			Error: 'No such invention',
		})

		// A missing token is the one refusal that stays a transport failure — but it still
		// answers the envelope, because an unparseable body crashes the client.
		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 100 }),
		})
		expect(anon.status).toBe(401)
		expect((await anon.json()) as InventionSaveV9Result).toMatchObject({
			Value: null,
			Success: false,
		})
		expect(await permissionNow()).toBe(before)
	})

	// A patch, not a replace — and specifically NOT `v4/publish`'s reading of a null
	// permission, which is UseOnly. Publishing something without naming a permission is a
	// decision; editing it without naming one is not, and defaulting here would silently
	// demote an invention every time the creator renamed it.
	test('POST /api/inventions/v2/update leaves a null permission alone', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5173')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Keep My Rights', inventionDataFilename: 'keep.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		// Set it to Publish (60) first, so a fallback to UseOnly (20) would be visible.
		await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
			method: 'POST',
			headers: { ...(await bearer('5173')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 60 }),
		})

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
			method: 'POST',
			headers: { ...(await bearer('5173')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: null, Name: 'Renamed' }),
		})
		expect(res.status).toBe(200)
		const value = ((await res.json()) as InventionSaveV9Result).Value
		expect(value?.Invention.GeneralPermission).toBe(60)
		expect(value?.Invention.Name).toBe('Renamed')
	})

	// The same parser `v1/update`'s query param goes through, so a build that sends the
	// ladder by NAME lands on the same level as one sending the number.
	test('POST /api/inventions/v2/update accepts a permission named as a string', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5174')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Named Ladder', inventionDataFilename: 'named.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		for (const [sent, expected] of [
			['EditAndSave', 40],
			['edit_and_save', 40],
			['60', 60],
		] as const) {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/update`, {
				method: 'POST',
				headers: { ...(await bearer('5174')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ InventionId: inventionId, Permission: sent }),
			})
			expect(res.status).toBe(200)
			expect(((await res.json()) as InventionSaveV9Result).Value?.Invention.GeneralPermission).toBe(
				expected
			)
		}
	})

	test('PUT /api/inventions/v2/metadata refuses another creator’s invention in-band', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5162')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Not Yours', inventionDataFilename: 'not-yours.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		// Someone else's invention and an unknown one are domain answers, not transport
		// ones — the client's own status enum has NotCreator and DoesNotExist members — so
		// they come back 200 in the envelope, where the message reaches a human.
		const theirs = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { ...(await bearer('5163')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Description: 'hijacked' }),
		})
		expect(theirs.status).toBe(200)
		expect(await theirs.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'Not your invention',
			error_id: null,
		})

		const missing = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { ...(await bearer('5162')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: 987654, Description: 'nobody' }),
		})
		expect(missing.status).toBe(200)
		expect((await missing.json()) as InventionSaveV9Result).toMatchObject({
			Value: null,
			Error: 'No such invention',
		})

		// A missing token is the one refusal that stays a transport failure — but it still
		// answers the envelope, because an unparseable body crashes the client.
		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Description: 'anon' }),
		})
		expect(anon.status).toBe(401)
		expect((await anon.json()) as InventionSaveV9Result).toMatchObject({
			Value: null,
			Success: false,
		})

		// Untouched throughout.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect(((await one.json()) as SavedInvention).Description).toBe('No description yet')
	})

	test('PUT /api/inventions/v2/metadata keeps the edit when a tag breaks the tag rule', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5164')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Tag Trouble',
				inventionDataFilename: 'tag-trouble.inv',
				tagsRequest: { AutoTags: ['small'], CustomTags: null },
			}),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/metadata`, {
			method: 'PUT',
			headers: { ...(await bearer('5164')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				InventionId: inventionId,
				Description: 'edited anyway',
				TagsRequest: { AutoTags: ['small'], CustomTags: ['bad-tag'] },
			}),
		})
		const value = ((await res.json()) as InventionSaveV9Result).Value
		if (value === null) throw new Error('a refused tag must not refuse the edit')
		// The metadata edit lands; the tags are what didn't.
		expect(value.Invention.Description).toBe('edited anyway')
		expect(value.TagsResponse).toEqual({ Result: 1, Tags: [] })
		const details = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=${inventionId}`
		)
		expect(await details.json()).toEqual({ Tags: [] })
	})

	test('POST /api/inventions/v4/publish publishes with the permission and accessibility sent', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5170')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Publish Me', inventionDataFilename: 'publish-me.inv' }),
		})
		const saved = ((await save.json()) as InventionSaveV9Result).Value?.Invention
		expect(saved?.FirstPublishedAt).toBeNull()

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: { ...(await bearer('5170')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				InventionId: saved?.InventionId,
				Permission: 20,
				Accessibility: 1,
				Price: null,
			}),
		})
		expect(res.status).toBe(200)
		const result = (await res.json()) as InventionSaveV9Result
		expect(result.Success).toBe(true)
		const value = result.Value
		if (value === null) throw new Error('Value must not be null on a successful publish')

		// Publishing narrows what everyone else gets down to what the sheet sent, and dates
		// the invention — the client reads publication from FirstPublishedAt, not a flag.
		expect(value.Invention.GeneralPermission).toBe(20)
		expect(value.Invention.Accessibility).toBe(1)
		expect(typeof value.Invention.FirstPublishedAt).toBe('string')
		expect(value.Invention.Price).toBe(0)

		// And it's findable now: the record the older reads serve says published, and it
		// turns up in search.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${value.Invention.InventionId}`
		)
		expect((await one.json()) as SavedInvention).toMatchObject({ IsPublished: true })
		const found = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/search?value=Publish Me`)
		expect(((await found.json()) as SavedInvention[]).map((i) => i.InventionId)).toContain(
			value.Invention.InventionId
		)

		// Taken back out: the browse tests below assert the exact published catalogue, and
		// a test that publishes something publicly is a test that changes it.
		await env.DB.prepare('DELETE FROM invention WHERE id = ?1')
			.bind(value.Invention.InventionId)
			.run()
	})

	test('POST /api/inventions/v4/publish keeps an unlisted invention out of the store, and v2/unpublish undoes it', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5171')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Quietly Published',
				inventionDataFilename: 'quietly-published.inv',
				creationRoomId: 4171,
			}),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: { ...(await bearer('5171')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 20, Accessibility: 2 }),
		})
		const value = ((await res.json()) as InventionSaveV9Result).Value
		expect(value?.Invention.Accessibility).toBe(2)

		// Unlisted is published — on the creator's portfolio and reachable by id — but it is
		// not in the store: search and the feeds leave it out.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect((await one.json()) as SavedInvention).toMatchObject({
			InventionId: inventionId,
			IsPublished: true,
		})
		const found = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v2/search?value=Quietly Published`
		)
		expect(await found.json()).toEqual([])
		const room = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/room?id=4171`)
		expect(await room.json()).toEqual([])
		const portfolio = async (): Promise<number[]> =>
			(
				(await (
					await exports.default.fetch(`${ORIGIN}/api/inventions/v1/fromcreators?id=5171`)
				).json()) as SavedInvention[]
			).map((i) => i.InventionId)
		expect(await portfolio()).toEqual([inventionId])

		// Unpublishing is creator only, and puts back what a save mints: not published,
		// Accessibility 0 — off the portfolio, still on the creator's own shelf.
		const unpublish = async (who: string): Promise<InventionSaveV9Result> =>
			(await (
				await exports.default.fetch(`${ORIGIN}/api/inventions/v2/unpublish`, {
					method: 'POST',
					headers: { ...(await bearer(who)), 'Content-Type': 'application/json' },
					body: JSON.stringify({ InventionId: inventionId }),
				})
			).json()) as InventionSaveV9Result
		expect((await unpublish('5199')).Success).toBe(false)
		expect(await portfolio()).toEqual([inventionId])

		const undone = await unpublish('5171')
		expect(undone.Success).toBe(true)
		expect(undone.Value?.Invention.Accessibility).toBe(0)
		expect(await portfolio()).toEqual([])
		const stored = (await (
			await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
				headers: await bearer('5171'),
			})
		).json()) as SavedInvention[]
		const shelved = stored.find((i) => i.InventionId === inventionId)
		expect(shelved).toMatchObject({ IsPublished: false, Accessibility: 0 })
		expect(shelved?.FirstPublishedAt).not.toBeNull()
	})

	test('POST /api/inventions/v4/publish leaves a price and a first-publish date alone', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5172')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'For Sale', inventionDataFilename: 'for-sale.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		const publish = async (body: Record<string, unknown>) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
				method: 'POST',
				headers: {
					...(await bearer('5172', undefined, undefined, true)),
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ InventionId: inventionId, ...body }),
			})
			const value = ((await res.json()) as InventionSaveV9Result).Value
			if (value === null) throw new Error('Value must not be null on a successful publish')
			return value.Invention
		}

		// A price is a Rec Room Plus perk: without `rn.plus` the publish is refused in-band and
		// nothing is published.
		const unpaid = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: { ...(await bearer('5172')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				InventionId: inventionId,
				Permission: 80,
				Accessibility: 1,
				Price: 250,
			}),
		})
		expect(unpaid.status).toBe(200)
		expect(await unpaid.json()).toMatchObject({
			Success: false,
			Value: null,
			Error: 'Rec Room Plus is required to sell an invention',
		})

		const first = await publish({ Permission: 80, Accessibility: 1, Price: 250 })
		expect(first.Price).toBe(250)

		// A republish that says nothing about money must not give away something that was
		// for sale, and must not re-date the first publish.
		const again = await publish({ Permission: 20, Accessibility: 1, Price: null })
		expect(again.Price).toBe(250)
		expect(again.GeneralPermission).toBe(20)
		expect(again.FirstPublishedAt).toBe(first.FirstPublishedAt)

		// A negative price is dropped rather than stored.
		expect((await publish({ Price: -5 })).Price).toBe(250)

		// One over the cap refuses the publish in-band, and the price stands.
		const over = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: {
				...(await bearer('5172', undefined, undefined, true)),
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ InventionId: inventionId, Price: 1001 }),
		})
		expect(over.status).toBe(200)
		expect(await over.json()).toMatchObject({
			Success: false,
			Value: null,
			Error: 'Price must be <= 1000',
		})
		expect((await publish({ Price: 1000 })).Price).toBe(1000)

		// A republish without Plus that leaves the price alone (null) is not a sale being set.
		const keep = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: { ...(await bearer('5172')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 20, Price: null }),
		})
		expect(((await keep.json()) as InventionSaveV9Result).Success).toBe(true)

		// Out of the published catalogue again — see the note in the publish test above.
		await env.DB.prepare('DELETE FROM invention WHERE id = ?1').bind(inventionId).run()
	})

	test('POST /api/inventions/v4/publish refuses another creator’s invention in-band', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5173')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Theirs Alone', inventionDataFilename: 'theirs-alone.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		const theirs = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: { ...(await bearer('5174')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 20, Accessibility: 1 }),
		})
		expect(theirs.status).toBe(200)
		expect(await theirs.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'Not your invention',
			error_id: null,
		})

		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v4/publish`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Permission: 20, Accessibility: 1 }),
		})
		expect(anon.status).toBe(401)
		expect((await anon.json()) as InventionSaveV9Result).toMatchObject({ Value: null })

		// Still unpublished throughout.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect((await one.json()) as SavedInvention).toMatchObject({
			IsPublished: false,
			FirstPublishedAt: null,
		})
	})

	test('POST /api/inventions/v2/delete removes the creator’s invention', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5180')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Delete Me',
				inventionDataFilename: 'delete-me.inv',
				tagsRequest: { AutoTags: ['small'], CustomTags: null },
			}),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId
		expect(inventionId).toBeGreaterThan(0)

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5180')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId }),
		})
		expect(res.status).toBe(200)
		// `Value` is null even on success — there is no invention left to redraw from.
		expect(await res.json()).toEqual({ Value: null, Success: true, Error: null, error_id: null })

		// Gone from the read and from the creator's shelf.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect(one.status).toBe(404)
		const mine = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
			headers: await bearer('5180'),
		})
		expect(((await mine.json()) as SavedInvention[]).map((i) => i.InventionId)).not.toContain(
			inventionId
		)

		// The row stays, marked gone for everyone since nobody had bought it.
		const row = await env.DB.prepare('SELECT deleted FROM invention WHERE id = ?1')
			.bind(inventionId)
			.first<{ deleted: number }>()
		expect(row?.deleted).toBe(2)

		// Deleting it twice is a refusal, not a second success: the id resolves to nothing.
		const again = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5180')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId }),
		})
		expect(await again.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'No such invention',
			error_id: null,
		})
	})

	test('POST /api/inventions/v2/delete refuses a player with no claim to it, in-band', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5181')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Not Yours To Bin', inventionDataFilename: 'not-yours.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		// 5182 neither made it nor bought it.
		const theirs = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5182')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId }),
		})
		expect(theirs.status).toBe(200)
		expect(await theirs.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'Not your invention',
			error_id: null,
		})

		const missing = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5181')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: 987_655 }),
		})
		expect(missing.status).toBe(200)
		expect(await missing.json()).toEqual({
			Value: null,
			Success: false,
			Error: 'No such invention',
			error_id: null,
		})

		// A missing token is the one refusal that stays a transport failure — and it still
		// answers the envelope rather than a bare error body.
		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId }),
		})
		expect(anon.status).toBe(401)
		expect(await anon.json()).toMatchObject({ Value: null, Success: false })

		// Still there throughout.
		const one = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect(one.status).toBe(200)
	})

	test('POST /api/inventions/v2/delete by a buyer only drops it from their inventory', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5185')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Bought By Many', inventionDataFilename: 'many.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention
			.InventionId as number
		for (const id of [5186, 5187, 5188]) await grantInvention(env.DB, id, inventionId)

		const remove = async (auth: Record<string, string>) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
				method: 'POST',
				headers: { ...auth, 'Content-Type': 'application/json' },
				body: JSON.stringify({ InventionId: inventionId }),
			})
			return (await res.json()) as { Success: boolean; Error: string | null }
		}
		const shelf = async (id: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
				headers: await bearer(id),
			})
			return ((await res.json()) as SavedInvention[]).map((i) => i.InventionId)
		}

		expect(await remove(await bearer('5186'))).toEqual({
			Value: null,
			Success: true,
			Error: null,
			error_id: null,
		})
		expect(await shelf('5186')).not.toContain(inventionId)
		// The creator and the other buyers still have it, and the count follows the rows.
		expect(await shelf('5187')).toContain(inventionId)
		expect(await shelf('5185')).toContain(inventionId)
		const read = async () =>
			exports.default.fetch(`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`)
		expect(((await (await read()).json()) as SavedInvention).NumDownloads).toBe(2)
		// Nothing left of theirs to remove.
		expect(await remove(await bearer('5186'))).toMatchObject({
			Success: false,
			Error: 'Not your invention',
		})

		// Staff in the game drop their own copy; on the website (platform 4) it is a takedown,
		// even for staff who own one.
		expect(
			await remove(await bearer('5187', ['moderator'], undefined, undefined, 0))
		).toMatchObject({ Success: true })
		expect(await shelf('5187')).not.toContain(inventionId)
		expect((await read()).status).toBe(200)
		expect(
			await remove(await bearer('5188', ['moderator'], undefined, undefined, 4))
		).toMatchObject({ Success: true })
		expect((await read()).status).toBe(404)
		// The takedown reaches 5188's shelf too, though the row is kept.
		expect(await shelf('5188')).not.toContain(inventionId)
	})

	test('POST /api/inventions/v2/delete lets staff take down anyone’s invention, audited', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('5191')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Staff Bins This', inventionDataFilename: 'staff-bin.inv' }),
		})
		const inventionId = ((await save.json()) as InventionSaveV9Result).Value?.Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5192', ['moderator'])), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId }),
		})
		expect(await res.json()).toEqual({ Value: null, Success: true, Error: null, error_id: null })
		const gone = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${inventionId}`
		)
		expect(gone.status).toBe(404)

		const audit = await env.DB.prepare(
			"SELECT player_id, data FROM audit_log WHERE action = 'delete_invention' ORDER BY audit_log_id DESC"
		).first<{ player_id: number; data: string }>()
		expect(audit?.player_id).toBe(5192)
		expect(JSON.parse(audit!.data)).toEqual({
			inventionId,
			name: 'Staff Bins This',
			creatorPlayerId: 5191,
		})
	})

	test('POST /api/inventions/v2/delete by the creator leaves it with its buyers', async () => {
		const post = async (path: string, auth: Record<string, string>, body: unknown) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/${path}`, {
				method: 'POST',
				headers: { ...auth, 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})
			return (await res.json()) as InventionSaveV9Result
		}
		const get = async (path: string, auth: Record<string, string>) =>
			exports.default.fetch(`${ORIGIN}/api/inventions/${path}`, { headers: auth })
		const ids = async (path: string, sub: string) =>
			((await (await get(path, await bearer(sub))).json()) as SavedInvention[]).map(
				(i) => i.InventionId
			)
		const creator = await bearer('5183')
		const saved = await post('v9/save', creator, {
			name: 'Sold Then Binned',
			inventionDataFilename: 'sold.inv',
		})
		const id = saved.Value!.Invention.InventionId
		await post('v4/publish', creator, { InventionId: id, Accessibility: 1 })
		await grantInvention(env.DB, 5184, id)
		await grantInvention(env.DB, 5189, id)

		expect(await post('v2/delete', creator, { InventionId: id })).toMatchObject({ Success: true })

		// Gone for the creator, who can neither edit it, put it back on sale nor delete it again.
		expect(await ids('v2/mine', '5183')).not.toContain(id)
		for (const path of ['v4/publish', 'v2/unpublish', 'v2/delete']) {
			expect(await post(path, creator, { InventionId: id, Accessibility: 1 })).toMatchObject({
				Success: false,
				Error: 'No such invention',
			})
		}
		expect(await editInvention(env.DB, id, (i) => ({ ...i, IsPublished: true }))).toBeNull()

		// Out of the store and the creator's portfolio, and not visible to a stranger.
		expect(await ids('v2/search?value=Sold+Then+Binned', '5190')).not.toContain(id)
		expect(await ids('v1/fromcreators?id=5183', '5190')).not.toContain(id)
		expect(await ids(`v2/batch?id=${id}`, '5190')).toEqual([])

		// The buyer still has it, and can load and build with it.
		const buyer = await bearer('5184')
		expect(await ids('v2/mine', '5184')).toContain(id)
		expect(await ids(`v2/batch?id=${id}`, '5184')).toEqual([id])
		expect((await get(`v1/version?inventionId=${id}&version=1`, buyer)).status).toBe(200)
		expect(await (await get(`v1/fulllineageowner?id=${id}`, buyer)).json()).toBe(true)

		// They can still drop their own copy, without touching the other buyer's.
		expect(await post('v2/delete', buyer, { InventionId: id })).toMatchObject({ Success: true })
		expect(await ids('v2/mine', '5184')).not.toContain(id)
		expect(await ids('v2/mine', '5189')).toContain(id)

		// Staff can still take it down after that, from everyone.
		const staff = await bearer('5192', ['moderator'])
		expect(await post('v2/delete', staff, { InventionId: id })).toMatchObject({ Success: true })
		expect(await ids('v2/mine', '5189')).not.toContain(id)
		expect((await get(`v1?inventionId=${id}`, staff)).status).toBe(404)
	})

	test('GET /api/inventions/v2/mine lists bought inventions alongside the caller’s own', async () => {
		// Account 6100 creates one; 6101 buys it (the econ worker's buyInvention writes
		// exactly this row) and also creates one of their own.
		const save = async (sub: string, name: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, inventionDataFilename: `${name}.inv` }),
			})
			expect(res.status).toBe(200)
			return ((await res.json()) as InventionSaveResult).Invention
		}
		const mine = async (sub: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/mine`, {
				headers: await bearer(sub),
			})
			expect(res.status).toBe(200)
			return (await res.json()) as SavedInvention[]
		}

		const bought = await save('6100', 'bought-invention')
		const own = await save('6101', 'own-invention')
		await grantInvention(env.DB, 6101, bought.InventionId)

		// Newest first, whichever set it came from: 6101 saved theirs after buying.
		const list = await mine('6101')
		expect(list.map((i) => i.InventionId)).toEqual([own.InventionId, bought.InventionId])
		// A bought invention is still the creator's — it is listed, not re-attributed.
		expect(list.find((i) => i.InventionId === bought.InventionId)?.CreatorPlayerId).toBe(6100)
		// It is unpublished (a fresh save is), and stays on the buyer's shelf regardless.
		expect(list.find((i) => i.InventionId === bought.InventionId)?.IsPublished).toBe(false)

		// The seller's own list is unaffected by the sale.
		expect((await mine('6100')).map((i) => i.InventionId)).toEqual([bought.InventionId])

		// An ownership row pointing at an invention that no longer exists just drops out.
		await grantInvention(env.DB, 6101, 999_888)
		expect((await mine('6101')).map((i) => i.InventionId)).toEqual([
			own.InventionId,
			bought.InventionId,
		])
	})

	test('POST /api/customAvatarItems/v1/:id/report files a report against the item’s creator', async () => {
		// 205 makes an item; 42 reports it. The creator is derived FROM the item — the client
		// sends `ReportedPlayerId: null` because it does not know who made it.
		const item = await createCustomItem('205', { Name: 'Reportable Hat' })

		const res = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/${item.CustomAvatarItemId}/report`,
			{
				method: 'POST',
				headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
				body: JSON.stringify({
					ReportCategory: 2,
					Details: 'tesfsfsdf',
					ReportedPlayerId: null,
				}),
			}
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// One row in the shared report table, marked as an item report by `custom_avatar_item_id`.
		// `room_id` stays null — an item isn't tied to one room the way an event is — and the
		// other two id columns stay null, which is what tells the kinds apart.
		const row = await env.DB.prepare('SELECT * FROM report WHERE custom_avatar_item_id = ?1')
			.bind(item.CustomAvatarItemId)
			.first<Record<string, unknown>>()
		expect(row).toMatchObject({
			reporter_player_id: 42,
			reported_player_id: 205, // the item's creator
			report_category: 2,
			details: 'tesfsfsdf',
			custom_avatar_item_id: item.CustomAvatarItemId,
			invention_id: null,
			event_id: null,
			room_id: null,
			banned: 0, // filed unbanned, like any report
		})

		// A body naming SOMEONE ELSE is ignored: the reported player is read off the item either
		// way. Letting a client name who a report is against would let it point one at anybody.
		await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/${item.CustomAvatarItemId}/report`,
			{
				method: 'POST',
				headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ ReportCategory: 1, ReportedPlayerId: 999 }),
			}
		)
		const reported = await env.DB.prepare(
			'SELECT reported_player_id FROM report WHERE custom_avatar_item_id = ?1'
		)
			.bind(item.CustomAvatarItemId)
			.all<{ reported_player_id: number }>()
		// Nothing dedupes: two reports of the same item are two rows, both against the creator.
		expect(reported.results.map((r) => r.reported_player_id)).toEqual([205, 205])

		// An item that does not exist is refused rather than filed against nobody — the row's
		// reported player has to be someone.
		const unknown = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/00000000-0000-0000-0000-000000000000/report`,
			{
				method: 'POST',
				headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ ReportCategory: 0 }),
			}
		)
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({ success: false, error: 'No such item' })

		// Auth-gated: the reporter comes from the token, so there is no filing one signed out.
		const anon = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/${item.CustomAvatarItemId}/report`,
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ReportCategory: 0 }),
			}
		)
		expect(anon.status).toBe(401)
	})

	test('POST /api/inventions/v1/report files a report row against the invention', async () => {
		// 5150 saves an invention; 42 reports it. The creator is derived from the invention,
		// so the reporter never gets to name who the report is against.
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('5150')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Reportable', inventionDataFilename: 'blob' }),
		})
		const inventionId = ((await save.json()) as InventionSaveResult).Invention.InventionId

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/report`, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: inventionId, Details: 'test', ReportCategory: 0 }),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// One row in the shared report table, marked as an invention report by `invention_id`,
		// with the reported player filled in FROM the invention. `room_id` stays null: an
		// invention isn't tied to one room the way an event is, so there is nothing to read.
		const row = await env.DB.prepare('SELECT * FROM report WHERE invention_id = ?1')
			.bind(inventionId)
			.first<Record<string, unknown>>()
		expect(row).toMatchObject({
			reporter_player_id: 42,
			reported_player_id: 5150, // the invention's creator
			report_category: 0,
			details: 'test',
			invention_id: inventionId,
			event_id: null, // the two id columns are mutually exclusive
			room_id: null,
			banned: 0, // filed unbanned, like any report
		})

		// A body with no usable invention id, and one naming an invention that doesn't exist —
		// both answer the same envelope shape as the success branch.
		const noId = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/report`, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ Details: 'x' }),
		})
		expect(noId.status).toBe(400)
		expect(await noId.json()).toEqual({ success: false, error: 'InventionId is required' })

		const unknown = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/report`, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: 999999 }),
		})
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({ success: false, error: 'No such invention' })

		// Auth-gated: the reporter comes from the token, so there's no filing one signed out.
		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/report`, {
			method: 'POST',
			body: JSON.stringify({ InventionId: inventionId }),
		})
		expect(anon.status).toBe(401)
	})

	test('POST /api/chatreport/createChatReport files a report row against the message sender', async () => {
		const url = `${ORIGIN}/api/chatreport/createChatReport`
		const post = async (sub: string, fields: Record<string, string>) =>
			exports.default.fetch(url, {
				method: 'POST',
				headers: await bearer(sub),
				body: new URLSearchParams(fields),
			})

		// 5150 says something in a DM with 42; 42 reports it. The body names no player — the
		// reported one is the message's sender.
		const threadId = await createThread(env.DB, [42, 5150])
		const message = await postMessage(env.DB, {
			chatThreadId: threadId,
			senderPlayerId: 5150,
			contents: '{"Type":0,"Version":1,"Data":"something awful"}',
		})
		const id = String(message.chatMessageId)

		// The body exactly as the client posts it: the category is a NAME, not a number.
		const res = await post('42', {
			ChatThreadId: String(threadId),
			ChatMessageId: id,
			ReportCategory: 'Discriminatory',
			ReportDescription: 'details',
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		const row = await env.DB.prepare('SELECT * FROM report WHERE chat_message_id = ?1')
			.bind(message.chatMessageId)
			.first<Record<string, unknown>>()
		expect(row).toMatchObject({
			reporter_player_id: 42,
			reported_player_id: 5150, // the message's sender
			report_category: 102, // `Discriminatory` → CoCDiscrimination
			details: 'details',
			chat_message_id: message.chatMessageId,
			event_id: null, // the id columns are mutually exclusive
			invention_id: null,
			custom_avatar_item_id: null,
			room_id: null,
			banned: 0, // filed unbanned, like any report
		})

		// The thread in the body is not what vouches for the message: a wrong one changes
		// nothing, and a category the server can't place is filed as 0 with its name kept.
		const odd = await post('42', {
			ChatThreadId: '999999',
			ChatMessageId: id,
			ReportCategory: 'SomethingNew',
			ReportDescription: 'why',
		})
		expect(odd.status).toBe(200)
		const oddRow = await env.DB.prepare(
			'SELECT report_category, details FROM report WHERE chat_message_id = ?1 ORDER BY id DESC'
		)
			.bind(message.chatMessageId)
			.first()
		expect(oddRow).toEqual({ report_category: 0, details: '[SomethingNew] why' })

		// Someone outside the thread can't report a message they can't read — and is told
		// exactly what they'd be told about a message that doesn't exist.
		const outsider = await post('777', { ChatMessageId: id, ReportCategory: 'Discriminatory' })
		expect(outsider.status).toBe(404)
		expect(await outsider.json()).toEqual({ success: false, error: 'No such message' })
		const unknown = await post('42', { ChatMessageId: '999999' })
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({ success: false, error: 'No such message' })

		// A system notice has no sender to file a report against.
		const notice = await postMessage(env.DB, {
			chatThreadId: threadId,
			senderPlayerId: SYSTEM_SENDER_ID,
			contents: '{"Type":1,"Version":1,"Data":"5150"}',
		})
		const system = await post('42', { ChatMessageId: String(notice.chatMessageId) })
		expect(system.status).toBe(400)

		const noId = await post('42', { ReportDescription: 'x' })
		expect(noId.status).toBe(400)
		expect(await noId.json()).toEqual({ success: false, error: 'ChatMessageId is required' })

		// Auth-gated: the reporter comes from the token, so there's no filing one signed out.
		const anon = await exports.default.fetch(url, {
			method: 'POST',
			body: new URLSearchParams({ ChatMessageId: id }),
		})
		expect(anon.status).toBe(401)

		// Only the two accepted reports were filed.
		const count = await env.DB.prepare(
			'SELECT COUNT(*) AS n FROM report WHERE chat_message_id IS NOT NULL'
		).first<{ n: number }>()
		expect(count?.n).toBe(2)
	})

	test('POST /api/inventions/v6/save 401s without a bearer token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'x', inventionDataFilename: 'a.inv' }),
		})
		expect(res.status).toBe(401)
	})

	test('POST /api/inventions/v6/save 400s without the invention data blob', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer()), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'no blob' }),
		})
		expect(res.status).toBe(400)
	})

	test('POST /api/inventions/v6/save defaults a missing name and description', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('6161')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionDataFilename: 'a.inv', name: '  ' }),
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as InventionSaveResult).Invention).toMatchObject({
			Name: 'Untitled',
			Description: 'No description yet',
		})
	})

	test('POST /api/inventions/v6/save enforces the name and description rules', async () => {
		const save = async (fields: Record<string, unknown>): Promise<Response> =>
			exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer('6262')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ inventionDataFilename: 'a.inv', ...fields }),
			})

		// A name is 3–40 characters of letters, digits, spaces, dashes and colons.
		expect((await save({ name: 'ab' })).status).toBe(400)
		expect((await save({ name: 'a'.repeat(41) })).status).toBe(400)
		expect((await save({ name: 'Rocket!' })).status).toBe(400)
		expect((await save({ name: 'Café Lamp' })).status).toBe(400)
		const ok = await save({ name: 'Rocket Sofa-Bed 2' })
		expect(ok.status).toBe(200)
		expect(((await ok.json()) as InventionSaveResult).Invention.Name).toBe('Rocket Sofa-Bed 2')

		// The rejection carries the player-facing sentence, not a code.
		const short = await save({ name: 'ab' })
		expect((await short.json()) as { error: string }).toEqual({
			error: 'Invention names must be at least 3 characters.',
		})

		// A description is prose: any characters, at most 512 of them.
		expect((await save({ name: 'Long Winded', description: 'x'.repeat(513) })).status).toBe(400)
		expect((await save({ name: 'Long Winded', description: 'x'.repeat(512) })).status).toBe(200)
		expect((await save({ name: 'Punctuated', description: 'Yes! It’s 100% good.' })).status).toBe(
			200
		)
	})

	test('POST /api/inventions/v6/save accepts the client’s auto-generated timestamp name', async () => {
		// The real client names an unnamed invention after the moment it was saved
		// (`071126 13:10:50`, captured from a live save), so the colon is in the allowed name
		// charset on purpose. Dropping it from the pattern would 400 every unnamed save the
		// game makes — this test is what would catch that.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('6363')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ inventionDataFilename: 'a.inv', name: '071126 13:10:50' }),
		})
		expect(res.status).toBe(200)
		expect(((await res.json()) as InventionSaveResult).Invention.Name).toBe('071126 13:10:50')
	})

	test('GET /api/inventions/v1 404s for an unknown invention', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1?inventionId=999999`)
		expect(res.status).toBe(404)
	})

	test('GET /api/inventions/v1/details returns the tag list; 404s on an unknown id', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('6060')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Tagless Sofabed', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult

		// A freshly saved invention is untagged until settags writes to it.
		const res = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=${Invention.InventionId}`
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ Tags: [] })

		// Tags stored on the record are echoed back under `Tags`.
		const tagged = { ...Invention, InventionId: 5150, Tags: [{ Tag: 'medium', Type: 1 }] }
		await env.DB.prepare('INSERT INTO invention (data) VALUES (?1)')
			.bind(JSON.stringify(tagged))
			.run()
		const withTags = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=5150`
		)
		expect(await withTags.json()).toEqual({ Tags: [{ Tag: 'medium', Type: 1 }] })

		const unknown = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=999999`
		)
		expect(unknown.status).toBe(404)
	})

	test('POST /api/inventions/v1/settags tags the invention; details serves them back', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('4242')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Sofabed', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const settags = async (body: unknown, sub = '4242'): Promise<Response> =>
			exports.default.fetch(`${ORIGIN}/api/inventions/v1/settags`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})

		// Custom tags are Type 0, auto tags Type 2.
		const res = await settags({
			InventionId: Invention.InventionId,
			AutoTags: ['lowink'],
			CustomTags: ['blah'],
		})
		expect(res.status).toBe(200)
		// settags answers the flat list of tag *names*, auto first, then custom.
		expect(await res.json()).toEqual({ Result: 0, Tags: ['lowink', 'blah'] })

		// details serves the typed objects: custom is Type 0, auto is Type 2.
		const details = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=${Invention.InventionId}`
		)
		expect(await details.json()).toEqual({
			Tags: [
				{ Tag: 'lowink', Type: 2 },
				{ Tag: 'blah', Type: 0 },
			],
		})

		// Both lists are replaced wholesale, and tags are normalized + de-duplicated.
		const replaced = await settags({
			InventionId: Invention.InventionId,
			AutoTags: [],
			CustomTags: ['Modern', ' modern ', 'Bed'],
		})
		expect(await replaced.json()).toEqual({ Result: 0, Tags: ['modern', 'bed'] })

		// A tag is at most 15 letters once lowercased. One bad tag in either list fails the
		// whole call — nothing is dropped silently — and leaves the stored tags alone.
		const punctuated = await settags({
			InventionId: Invention.InventionId,
			CustomTags: ['racing', 'Cool Stuff!'],
		})
		expect(punctuated.status).toBe(400)
		expect((await punctuated.json()) as { error: string }).toEqual({
			error: 'Invention tags can only contain letters. (“cool stuff!”)',
		})
		expect(
			(await settags({ InventionId: Invention.InventionId, AutoTags: ['a'.repeat(16)] })).status
		).toBe(400)
		expect(
			(await settags({ InventionId: Invention.InventionId, CustomTags: ['tag2'] })).status
		).toBe(400)
		const stillThere = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/details?inventionId=${Invention.InventionId}`
		)
		expect(await stillThere.json()).toEqual({
			Tags: [
				{ Tag: 'modern', Type: 0 },
				{ Tag: 'bed', Type: 0 },
			],
		})

		// Blank entries are skipped rather than rejected: the store already drops them.
		const padded = await settags({
			InventionId: Invention.InventionId,
			CustomTags: ['modern', '', '  '],
		})
		expect(await padded.json()).toEqual({ Result: 0, Tags: ['modern'] })

		// Only the creator may retag; unknown inventions 404; no token → 401.
		const notMine = await settags({ InventionId: Invention.InventionId, CustomTags: ['x'] }, '9999')
		expect(notMine.status).toBe(403)

		const unknown = await settags({ InventionId: 999999, CustomTags: ['x'] })
		expect(unknown.status).toBe(404)

		const anon = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/settags`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: Invention.InventionId, CustomTags: ['x'] }),
		})
		expect(anon.status).toBe(401)
	})

	test('GET /api/inventions/v2/search returns published inventions, filtered by value', async () => {
		// Only published inventions are searchable, and nothing published exists via
		// the save path (a fresh save is private), so seed the rows directly.
		const published = (id: number, name: string, description: string): SavedInvention =>
			({
				InventionId: id,
				ReplicationId: crypto.randomUUID(),
				CreatorPlayerId: 8080,
				Name: name,
				Description: description,
				ImageName: '',
				CurrentVersionNumber: 1,
				CurrentVersion: { InventionId: id, VersionNumber: 1, BlobName: '' },
				IsPublished: true,
				HideFromPlayer: false,
				CreatedAt: `2026-07-0${id}T00:00:00Z`,
			}) as unknown as SavedInvention

		for (const inv of [
			published(101, 'Modern Sofabed', 'Stylistic modern bed'),
			published(102, 'Racing Game', 'A retro inspired TV gaming set'),
			// Unpublished + hidden rows must stay out of the results.
			{ ...published(103, 'Secret Sofabed', ''), IsPublished: false },
			{ ...published(104, 'Hidden Sofabed', ''), HideFromPlayer: true },
		]) {
			await env.DB.prepare('INSERT INTO invention (data) VALUES (?1)')
				.bind(JSON.stringify(inv))
				.run()
		}

		// No `value` → browse everything published, newest first.
		const all = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/search?skip=0&take=100`)
		expect(all.status).toBe(200)
		expect(((await all.json()) as SavedInvention[]).map((i) => i.InventionId)).toEqual([102, 101])

		// `value` matches name or description, case-insensitively.
		const hit = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v2/search?value=${encodeURIComponent('modern sofabed')}`
		)
		expect(((await hit.json()) as SavedInvention[]).map((i) => i.InventionId)).toEqual([101])

		// skip/take paginate the published set.
		const page = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/search?skip=1&take=1`)
		expect(((await page.json()) as SavedInvention[]).map((i) => i.InventionId)).toEqual([101])

		const miss = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/search?value=nomatch`)
		expect(await miss.json()).toEqual([])
	})

	test('GET /api/inventions/v2/search with `@username` lists that player’s published inventions', async () => {
		await env.DB.prepare('INSERT OR IGNORE INTO account (data) VALUES (?1)')
			.bind(JSON.stringify({ accountId: 8082, username: 'DJDevin' }))
			.run()
		const invention = (id: number, creator: number, name: string): SavedInvention =>
			({
				InventionId: id,
				ReplicationId: crypto.randomUUID(),
				CreatorPlayerId: creator,
				Name: name,
				Description: '',
				ImageName: '',
				CurrentVersionNumber: 1,
				CurrentVersion: { InventionId: id, VersionNumber: 1, BlobName: '' },
				IsPublished: true,
				HideFromPlayer: false,
				CreatedAt: `2026-07-${String(id - 100).padStart(2, '0')}T00:00:00Z`,
			}) as unknown as SavedInvention
		for (const inv of [
			invention(111, 8082, 'Devin Sofa'),
			invention(112, 8082, 'Devin Lamp'),
			// Another creator mentioning the name is NOT this player's invention.
			{ ...invention(113, 8083, 'Tribute to @djdevin'), Description: 'by @djdevin' },
			// Unpublished and hidden ones stay private, even to a search for the creator.
			{ ...invention(114, 8082, 'Devin Draft'), IsPublished: false },
			{ ...invention(115, 8082, 'Devin Hidden'), HideFromPlayer: true },
		]) {
			await env.DB.prepare('INSERT INTO invention (data) VALUES (?1)')
				.bind(JSON.stringify(inv))
				.run()
		}
		const ids = async (value: string): Promise<number[]> => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v2/search?value=${encodeURIComponent(value)}&skip=0&take=100`
			)
			expect(res.status).toBe(200)
			return ((await res.json()) as SavedInvention[]).map((i) => i.InventionId)
		}

		// The player's published inventions, newest first; the username is case-insensitive.
		expect(await ids('@djdevin')).toEqual([112, 111])
		expect(await ids('@DJDevin')).toEqual([112, 111])
		// Further terms narrow within that player's inventions.
		expect(await ids('@djdevin lamp')).toEqual([112])
		// An unknown player is nothing — not a text search for the literal "@nobody".
		expect(await ids('@nobody')).toEqual([])
		expect(await ids('@')).toEqual([])
	})

	test('GET /api/inventions/v2/search filters and pages in SQL, and does not search tags', async () => {
		const published = (id: number, name: string, description: string, tags: string[]) =>
			({
				InventionId: id,
				ReplicationId: crypto.randomUUID(),
				CreatorPlayerId: 8081,
				Name: name,
				Description: description,
				ImageName: '',
				CurrentVersionNumber: 1,
				CurrentVersion: { InventionId: id, VersionNumber: 1, BlobName: '' },
				IsPublished: true,
				HideFromPlayer: false,
				CreatedAt: `2026-09-0${id - 200}T00:00:00Z`,
				Tags: tags.map((Tag) => ({ Tag, Type: 2 })),
			}) as unknown as SavedInvention

		for (const inv of [
			published(201, 'Devin Cube', 'i dont even know lol', ['small']),
			published(202, 'Devin Cube 2', 'No description yet', ['small', 'dormanchor']),
			published(203, 'Recflarian Flag', 'idk..... lol', ['medium']),
			published(204, 'Smallest Table', 'a small table', ['medium']),
			// Name holds LIKE metacharacters, for the escaping below.
			published(205, '100% Cube_Thing', '', []),
		]) {
			await env.DB.prepare('INSERT INTO invention (data) VALUES (?1)')
				.bind(JSON.stringify(inv))
				.run()
		}

		const ids = async (query: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/search?${query}`)
			expect(res.status, query).toBe(200)
			return ((await res.json()) as SavedInvention[])
				.map((i) => i.InventionId)
				.filter((id) => id >= 201)
		}

		// Newest first, matched against name OR description, case-insensitively.
		expect(await ids('value=cube&skip=0&take=100')).toEqual([205, 202, 201])
		expect(await ids('value=CUBE&skip=0&take=100')).toEqual([205, 202, 201])
		expect(await ids('value=small&skip=0&take=100')).toEqual([204])
		expect(await ids('value=lol&skip=0&take=100')).toEqual([203, 201])

		// Terms are ANDed, so more words narrow rather than widen.
		expect(await ids(`value=${encodeURIComponent('devin cube')}&skip=0&take=100`)).toEqual([
			202, 201,
		])
		expect(await ids(`value=${encodeURIComponent('devin flag')}&skip=0&take=100`)).toEqual([])

		// LIKE metacharacters are escaped: unescaped, `%` would match everything and `_` any
		// single character, so searching for "100%" would return the whole catalogue.
		expect(await ids('value=%25&skip=0&take=100')).toEqual([205])
		expect(await ids('value=cube_thing&skip=0&take=100')).toEqual([205])

		// TAGS ARE NOT SEARCHED. The browse screen's chips send `#small`, and no name or
		// description contains it, so the term matches nothing — the tag is on 201 and 202, and a
		// tag search would have returned them. Deliberate for now: matching tags needs them out of
		// the JSON blob and into something indexable, and doing it in memory would mean reading
		// every row to answer one page.
		expect(await ids(`value=${encodeURIComponent('#small')}&skip=0&take=100`)).toEqual([])

		// Paged in SQL: consecutive pages neither repeat nor skip a row. The `id` tiebreak in the
		// ordering is what guarantees that when two inventions share a `CreatedAt`.
		const page1 = await ids('value=cube&skip=0&take=2')
		const page2 = await ids('value=cube&skip=2&take=2')
		expect(page1).toEqual([205, 202])
		expect(page2).toEqual([201])
		expect(page1.some((id) => page2.includes(id))).toBe(false)
		expect(await ids('value=cube&skip=99&take=10')).toEqual([])

		// Cleaned up: the feeds and the tag-filter chips are derived from EVERY published
		// invention, so rows left behind here would change what those tests see.
		await env.DB.prepare('DELETE FROM invention WHERE id >= 201 AND id <= 205').run()
	})

	test('GET /api/inventions/v1/tagfilters ranks the tags in use', async () => {
		// Two published inventions tagged `furniture`, one `bed` — plus a tagged draft,
		// whose tags must not leak into the public filter chips.
		const make = async (name: string, tags: string[], publish: boolean): Promise<void> => {
			const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer('9090')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, inventionDataFilename: 'a.inv' }),
			})
			const { Invention } = (await save.json()) as InventionSaveResult
			await exports.default.fetch(`${ORIGIN}/api/inventions/v1/settags`, {
				method: 'POST',
				headers: { ...(await bearer('9090')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ InventionId: Invention.InventionId, CustomTags: tags }),
			})
			if (publish) {
				await exports.default.fetch(
					`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}`,
					{ headers: await bearer('9090') }
				)
			}
		}
		await make('Filter Sofa', ['furniture', 'bed'], true)
		await make('Filter Chair', ['furniture'], true)
		await make('Filter Draft', ['secrettag'], false)

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/tagfilters`)
		expect(res.status).toBe(200)
		const filters = (await res.json()) as {
			PinnedFilters: string[]
			PopularFilters: string[]
			TrendingFilters: null
		}
		// Most-used tag first, and the draft's tag is nowhere to be seen.
		expect(filters.PopularFilters.slice(0, 2)).toEqual(['furniture', 'bed'])
		expect(filters.PopularFilters).not.toContain('secrettag')
		expect(filters.PinnedFilters).toEqual(filters.PopularFilters.slice(0, 5))
		expect(filters.TrendingFilters).toBeNull()
	})

	test('GET /api/inventions/v2/batch returns the requested inventions', async () => {
		const save = async (name: string): Promise<SavedInvention> => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer('5566')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, inventionDataFilename: 'a.inv' }),
			})
			return ((await res.json()) as InventionSaveResult).Invention
		}
		const batch = async (query: string, sub?: string): Promise<SavedInvention[]> => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/batch?${query}`, {
				headers: sub === undefined ? {} : await bearer(sub),
			})
			expect(res.status).toBe(200)
			return (await res.json()) as SavedInvention[]
		}

		const first = await save('Batch One')
		const draft = await save('Batch Draft')
		await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${first.InventionId}`,
			{
				headers: await bearer('5566'),
			}
		)

		// Repeated ids and comma-separated ids both work, and order is preserved.
		const ids = await batch(`id=${first.InventionId}&id=${first.InventionId}`)
		expect(ids.map((i) => i.InventionId)).toEqual([first.InventionId, first.InventionId])
		const commaSeparated = await batch(`id=${first.InventionId},999999`)
		expect(commaSeparated.map((i) => i.InventionId)).toEqual([first.InventionId])

		// The draft is hidden from ordinary visitors; its creator can still read it.
		expect((await batch(`id=${draft.InventionId}`)).map((i) => i.InventionId)).toEqual([])
		expect((await batch(`id=${draft.InventionId}`, '9999')).map((i) => i.InventionId)).toEqual([])
		expect((await batch(`id=${draft.InventionId}`, '5566')).map((i) => i.InventionId)).toEqual([
			draft.InventionId,
		])

		// No ids at all → an empty list, not an error.
		expect(await batch('')).toEqual([])
	})

	test('invention batches let staff inspect unpublished inventions for moderation', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('5568')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Reported Invention', inventionDataFilename: 'reported.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const id = Invention.InventionId
		await exports.default.fetch(`${ORIGIN}/api/inventions/v3/publish?inventionId=${id}`, {
			headers: await bearer('5568'),
		})
		const report = await createReport(env.DB, {
			reporterPlayerId: 5569,
			reportedPlayerId: 5568,
			inventionId: id,
		})
		const unpublished = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/unpublish`, {
			method: 'POST',
			headers: { ...(await bearer('5568')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: id }),
		})
		expect(await unpublished.json()).toMatchObject({ Success: true })

		// Both batch transports apply the same verified permission, including inherited roles.
		for (const method of ['GET', 'POST'] as const) {
			for (const role of [null, 'gameClient', 'artteam', 'moderator', 'developer', 'admin']) {
				const headers = role === null ? {} : await bearer('5569', [role])
				const res = await exports.default.fetch(
					`${ORIGIN}/api/inventions/v2/batch${method === 'GET' ? `?id=${id}&id=999999` : ''}`,
					{
						method,
						headers,
						...(method === 'POST' && { body: new URLSearchParams({ id: `${id},999999` }) }),
					}
				)
				expect(res.status).toBe(200)
				const found = (await res.json()) as SavedInvention[]
				const staff = ['moderator', 'developer', 'admin'].includes(role ?? '')
				expect(found.map((i) => i.InventionId)).toEqual(staff ? [id] : [])
				if (staff) expect(found[0]?.IsPublished).toBe(false)
			}
			// An unverified staff claim grants no visibility.
			const forged = await bearer('5569', ['admin'])
			forged.Authorization += 'invalid'
			const denied = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v2/batch${method === 'GET' ? `?id=${id}` : ''}`,
				{
					method,
					headers: forged,
					...(method === 'POST' && { body: new URLSearchParams({ id: String(id) }) }),
				}
			)
			expect(await denied.json()).toEqual([])
		}

		// Viewing it leads to the existing audited takedown even after unpublication.
		const deleted = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5569', ['moderator'])), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: id }),
		})
		expect(await deleted.json()).toMatchObject({ Success: true })
		const gone = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/batch?id=${id}`, {
			headers: await bearer('5569', ['moderator']),
		})
		expect(await gone.json()).toEqual([])
		expect((await getReportById(env.DB, report.id))?.invention_id).toBe(id)
		const audit = await env.DB.prepare(
			"SELECT player_id, data FROM audit_log WHERE action = 'delete_invention' ORDER BY audit_log_id DESC"
		).first<{ player_id: number; data: string }>()
		expect(audit?.player_id).toBe(5569)
		expect(JSON.parse(audit!.data)).toMatchObject({ inventionId: id, creatorPlayerId: 5568 })
	})

	test('POST /api/inventions/v2/batch reads the ids from a form body', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('5567')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Batch Form', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}`,
			{ headers: await bearer('5567') }
		)

		// Official-game 64-bit ids have no local invention and are dropped.
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/batch`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: `id=4984136863891873049&id=${Invention.InventionId}&id=9181913027670897186`,
		})
		expect(res.status).toBe(200)
		// The 2025 client's flat `RRInvention` keys, laid over the stored record.
		expect(await res.json()).toMatchObject([
			{
				InventionId: Invention.InventionId,
				UgcVersion: 1,
				LatestVersionNumber: Invention.CurrentVersionNumber,
				Accessibility: 1,
				ForceCannotPublish: false,
				IsRecRoomApproved: false,
				DisplayMetadataJson: null,
			},
		])

		const empty = await exports.default.fetch(`${ORIGIN}/api/inventions/v2/batch`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: '',
		})
		expect(await empty.json()).toEqual([])

		await exports.default.fetch(`${ORIGIN}/api/inventions/v2/delete`, {
			method: 'POST',
			headers: { ...(await bearer('5567')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: Invention.InventionId }),
		})
	})

	test('GET /api/inventions/v1/fulllineageowner answers for the whole set of ids', async () => {
		const save = async (sub: string, name: string): Promise<SavedInvention> => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, inventionDataFilename: 'a.inv' }),
			})
			expect(res.status).toBe(200)
			return ((await res.json()) as InventionSaveResult).Invention
		}
		const owns = async (query: string, sub: string): Promise<unknown> => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v1/fulllineageowner?${query}`,
				{ headers: await bearer(sub) }
			)
			expect(res.status).toBe(200)
			return await res.json()
		}

		// 7301 makes two; 7302 makes one and buys one of 7301's.
		const own = await save('7301', 'Lineage Root')
		const nested = await save('7301', 'Lineage Nested')
		const others = await save('7302', 'Someone Elses')
		await grantInvention(env.DB, 7302, nested.InventionId)

		// The creator owns their own lineage; one invention that isn't theirs sinks it.
		expect(await owns(`id=${own.InventionId}&id=${nested.InventionId}`, '7301')).toBe(true)
		expect(
			await owns(`id=${own.InventionId}&id=${nested.InventionId}&id=${others.InventionId}`, '7301')
		).toBe(false)

		// Bought counts as owned, and comma-separated ids parse like the batch endpoint.
		expect(await owns(`id=${nested.InventionId},${others.InventionId}`, '7302')).toBe(true)
		expect(await owns(`id=${own.InventionId}`, '7302')).toBe(false)

		// An id with no invention behind it is not owned, whoever asks.
		expect(await owns(`id=${own.InventionId}&id=999999`, '7301')).toBe(false)
		// No ids at all: nothing in an empty lineage is unowned.
		expect(await owns('', '7301')).toBe(true)
	})

	test('GET /api/inventions/v1/fulllineageowner 401s without a bearer token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/fulllineageowner?id=1`)
		expect(res.status).toBe(401)
	})

	test('GET /api/inventions/v1/room lists a room’s published inventions', async () => {
		// Two inventions created in room 76, one of them still a draft.
		const create = async (name: string, room: number): Promise<SavedInvention> => {
			const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer('8484')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, creationRoomId: room, inventionDataFilename: 'a.inv' }),
			})
			return ((await res.json()) as InventionSaveResult).Invention
		}
		const publish = async (id: number): Promise<void> => {
			await exports.default.fetch(`${ORIGIN}/api/inventions/v3/publish?inventionId=${id}`, {
				headers: await bearer('8484'),
			})
		}

		const inRoom = await create('Room Lamp', 76)
		const draft = await create('Draft Lamp In Room', 76)
		const otherRoom = await create('Other Room Lamp', 77)
		await publish(inRoom.InventionId)
		await publish(otherRoom.InventionId)

		const res = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/room?id=76`)
		expect(res.status).toBe(200)
		const ids = ((await res.json()) as SavedInvention[]).map((i) => i.InventionId)
		expect(ids).toEqual([inRoom.InventionId])
		// The unpublished one and the other room's are both excluded.
		expect(ids).not.toContain(draft.InventionId)
		expect(ids).not.toContain(otherRoom.InventionId)

		// A room with no inventions is an empty list, not a 404.
		const empty = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/room?id=999`)
		expect(await empty.json()).toEqual([])

		const noId = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/room`)
		expect(noId.status).toBe(400)
	})

	test('POST /api/inventions/v2/cheer is v1/cheer in the newer client’s envelope', async () => {
		const saved = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('8210')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Cheerable Sofa', inventionDataFilename: 'cheerable2.inv' }),
		})
		const { InventionId } = ((await saved.json()) as InventionSaveResult).Invention
		const cheer = async (body: unknown, sub?: string) =>
			exports.default.fetch(`${ORIGIN}/api/inventions/v2/cheer`, {
				method: 'POST',
				headers: { ...(sub ? await bearer(sub) : {}), 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})
		const stored = async (): Promise<number> =>
			(
				(await (
					await exports.default.fetch(`${ORIGIN}/api/inventions/v1?inventionId=${InventionId}`)
				).json()) as SavedInvention
			).CheerCount
		const ok = { Value: null, Success: true, Error: null, error_id: null }

		const anonymous = await cheer({ InventionId, Cheer: true })
		expect(anonymous.status).toBe(401)
		expect(await anonymous.json()).toMatchObject({ Value: null, Success: false })

		expect(await (await cheer({ InventionId, Cheer: true }, '44')).json()).toEqual(ok)
		expect(await (await cheer({ InventionId, Cheer: true }, '44')).json()).toEqual(ok)
		expect(await stored()).toBe(1)
		const personal = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/personaldetails/${InventionId}`,
			{ headers: await bearer('44') }
		)
		expect(await personal.json()).toEqual({ IsCheering: true })

		expect(await (await cheer({ InventionId, Cheer: false }, '44')).json()).toEqual(ok)
		expect(await stored()).toBe(0)

		// Refusals stay in the envelope, at 200.
		const unknown = await cheer({ InventionId: 999999, Cheer: true }, '44')
		expect(unknown.status).toBe(200)
		expect(await unknown.json()).toMatchObject({ Success: false, Error: 'No such invention' })
		expect(await (await cheer({ InventionId }, '44')).json()).toMatchObject({ Success: false })
	})

	test('POST /api/inventions/v1/cheer persists and personaldetails reflects it', async () => {
		const saved = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('8200')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Cheerable Lamp', inventionDataFilename: 'cheerable.inv' }),
		})
		const invention = ((await saved.json()) as InventionSaveResult).Invention
		const path = `${ORIGIN}/api/inventions/v1/cheer`
		const cheer = async (value: boolean, sub = '42') =>
			exports.default.fetch(path, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify({ InventionId: invention.InventionId, Cheer: value }),
			})
		const personal = async (sub?: string) =>
			exports.default.fetch(
				`${ORIGIN}/api/inventions/v1/personaldetails/${invention.InventionId}`,
				sub ? { headers: await bearer(sub) } : undefined
			)
		const storedCount = async (): Promise<number> => {
			const row = await env.DB.prepare('SELECT data FROM invention WHERE id = ?1')
				.bind(invention.InventionId)
				.first<{ data: string }>()
			return (JSON.parse(row!.data) as SavedInvention).CheerCount
		}

		// The write requires a player; the read remains useful to signed-out callers.
		expect(
			(
				await exports.default.fetch(path, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ InventionId: invention.InventionId, Cheer: true }),
				})
			).status
		).toBe(401)
		expect(await (await personal()).json()).toEqual({ IsCheering: false })

		expect((await cheer(true)).status).toBe(200)
		expect(await (await personal('42')).json()).toEqual({ IsCheering: true })
		expect(await storedCount()).toBe(1)

		// Repeating a state is idempotent, and a second player counts separately.
		await cheer(true)
		expect(await storedCount()).toBe(1)
		await cheer(true, '43')
		expect(await storedCount()).toBe(2)

		await cheer(false)
		expect(await (await personal('42')).json()).toEqual({ IsCheering: false })
		expect(await (await personal('43')).json()).toEqual({ IsCheering: true })
		expect(await storedCount()).toBe(1)

		const unknown = await exports.default.fetch(path, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: 999999, Cheer: true }),
		})
		expect(unknown.status).toBe(404)
		const malformed = await exports.default.fetch(path, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ InventionId: invention.InventionId, Cheer: 'yes' }),
		})
		expect(malformed.status).toBe(400)
	})

	test('invention version loads Studio dependencies without revisiting the source room', async () => {
		const assetId = '55555555-3333-4444-8555-666666666666'
		const response = await exports.default.fetch(`${ORIGIN}/api/inventions/v9/save`, {
			method: 'POST',
			headers: { ...(await bearer('7373')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Studio Dependency',
				inventionDataFilename: 'studio-dependency.inv',
				referencedUnityAssetIds: [assetId],
				referencedInventions: [39],
			}),
		})
		const saved = (await response.json()) as {
			Value: { Invention: { InventionId: number } }
		}
		const id = saved.Value.Invention.InventionId
		// A fresh request has no cached save response or source-room context.
		for (const version of [0, 1]) {
			const result = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v1/version?inventionId=${id}&version=${version}`
			)
			expect(result.status).toBe(200)
			expect(await result.json()).toMatchObject({
				InventionId: id,
				ReferencedUnityAssetIds: [assetId],
				ReferencedInventions: [39],
			})
		}
	})

	test('GET /api/inventions/v1/version serves the version; unknown versions 404', async () => {
		// The data file is uploaded (via the storage worker) before the metadata save,
		// so the version carries its hash from the start. No sha256 recorded on this
		// object — the api worker digests the blob itself in that case.
		const data = new Uint8Array([1, 2, 3, 4])
		await env.CDN_ASSETS.put('invention/2026-07-12/lamp.inv', data)

		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('7373')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Versioned Lamp',
				instantiationCost: 42,
				inventionDataFilename: '2026-07-12/lamp.inv',
			}),
		})
		const { Invention } = (await save.json()) as InventionSaveResult

		// The bare RRInventionVersion — the blob name is what the client downloads,
		// BlobHash the base64 SHA-256 of what it will download.
		const res = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=${Invention.InventionId}&version=1`
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({
			InventionId: Invention.InventionId,
			VersionNumber: 1,
			BlobName: '2026-07-12/lamp.inv',
			BlobHash: await base64Sha256(data),
			InstantiationCost: 42,
		})

		// `version=0` means "whichever is current" rather than a number to match, and gets the
		// same version 1 back. Nothing has a version 0 — a fresh save is version 1 — so a caller
		// sending it does not know which version it wants, and matching it literally would 404 an
		// invention that exists.
		const v0 = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=${Invention.InventionId}&version=0`
		)
		expect(v0.status).toBe(200)
		expect(await v0.json()).toMatchObject({
			InventionId: Invention.InventionId,
			VersionNumber: 1,
			BlobName: '2026-07-12/lamp.inv',
		})

		// The 0 shortcut does NOT make up an invention: an unknown id still 404s at 0.
		const zeroUnknown = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=999999&version=0`
		)
		expect(zeroUnknown.status).toBe(404)

		// This invention was never updated, so any other NUMBER 404s, as does an unknown id.
		const v2 = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=${Invention.InventionId}&version=2`
		)
		expect(v2.status).toBe(404)
		const unknown = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=999999&version=1`
		)
		expect(unknown.status).toBe(404)

		// Both params are required.
		const noVersion = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/version?inventionId=${Invention.InventionId}`
		)
		expect(noVersion.status).toBe(400)
		const noId = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/version?version=1`)
		expect(noId.status).toBe(400)
	})

	test('BlobHash is null until the blob exists, then backfilled onto the invention', async () => {
		// Saved before the upload landed: nothing to hash, so the field stays null
		// rather than carrying a hash of something the client can't download.
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('7474')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Late Lamp', inventionDataFilename: '2026-07-12/late.inv' }),
		})
		const { Invention, InventionVersion } = (await save.json()) as InventionSaveResult
		expect(InventionVersion.BlobHash).toBeNull()

		const version = async (): Promise<Record<string, unknown>> => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v1/version?inventionId=${Invention.InventionId}&version=1`
			)
			return (await res.json()) as Record<string, unknown>
		}
		expect((await version()).BlobHash).toBeNull()

		// Once the blob is there the hash resolves — here from the checksum recorded at
		// upload time (what the storage worker puts), not by digesting the body.
		const data = new Uint8Array([9, 8, 7])
		await env.CDN_ASSETS.put('invention/2026-07-12/late.inv', data, {
			sha256: await crypto.subtle.digest('SHA-256', data),
		})
		const hash = await base64Sha256(data)
		expect((await version()).BlobHash).toBe(hash)

		// And it's kept, so the other invention endpoints serve it too — without the
		// read counting as an edit (ModifiedAt is untouched).
		const details = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1?inventionId=${Invention.InventionId}`
		)
		const stored = (await details.json()) as SavedInvention
		expect(stored.CurrentVersion.BlobHash).toBe(hash)
		expect(stored.ModifiedAt).toBe(Invention.ModifiedAt)
	})

	test('GET /api/inventions/v1/update edits metadata + permission, creator only', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('3131')), 'Content-Type': 'application/json' },
			body: JSON.stringify({
				name: 'Draft Lamp',
				description: 'No description yet',
				inventionDataFilename: 'a.inv',
			}),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const update = async (query: string, sub = '3131'): Promise<Response> =>
			exports.default.fetch(
				`${ORIGIN}/api/inventions/v1/update?inventionId=${Invention.InventionId}&${query}`,
				{ headers: await bearer(sub) }
			)

		// Update answers the save envelope. Only the params present change — the name
		// is left alone here.
		const res = await update(`description=${encodeURIComponent('my description')}`)
		expect(res.status).toBe(200)
		const edited = (await res.json()) as InventionSaveResult
		expect(edited.Status).toBe(0)
		expect(edited.InventionVersion.InventionId).toBe(Invention.InventionId)
		expect(edited.Invention).toMatchObject({
			InventionId: Invention.InventionId,
			Description: 'my description',
			Name: 'Draft Lamp',
			IsPublished: false,
		})

		// `permission` takes a name or the raw number, and lands on GeneralPermission.
		const byName = (await (await update('permission=edit_and_save')).json()) as InventionSaveResult
		expect(byName.Invention.GeneralPermission).toBe(40)
		const byNumber = (await (await update('permission=80')).json()) as InventionSaveResult
		expect(byNumber.Invention.GeneralPermission).toBe(80)

		// An empty description clears it; an empty name does *not* blank the invention.
		const cleared = (await (await update('description=&name=')).json()) as InventionSaveResult
		expect(cleared.Invention).toMatchObject({ Description: '', Name: 'Draft Lamp' })

		// A supplied name/description is held to the same rules as the save path, and a
		// rejected edit changes nothing.
		expect((await update('name=xy')).status).toBe(400)
		expect((await update(`name=${encodeURIComponent('Lamp?')}`)).status).toBe(400)
		expect((await update(`description=${'x'.repeat(513)}`)).status).toBe(400)
		const unchanged = (await (await update('permission=20')).json()) as InventionSaveResult
		expect(unchanged.Invention).toMatchObject({ Name: 'Draft Lamp', Description: '' })
		const renamed = (await (await update('name=Draft-Lamp%20Two')).json()) as InventionSaveResult
		expect(renamed.Invention.Name).toBe('Draft-Lamp Two')

		// allowTrial takes true/1.
		const trial = (await (await update('allowTrial=true')).json()) as InventionSaveResult
		expect(trial.Invention.AllowTrial).toBe(true)

		// Update does not publish or price — those are v3/publish and v1/updateprice.
		expect(trial.Invention.IsPublished).toBe(false)

		// Only the creator may edit; unknown inventions 404; no token → 401.
		expect((await update('description=nope', '9999')).status).toBe(403)
		const unknown = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/update?inventionId=999999&description=x`,
			{ headers: await bearer('3131') }
		)
		expect(unknown.status).toBe(404)
		const anon = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/update?inventionId=${Invention.InventionId}&description=x`
		)
		expect(anon.status).toBe(401)
	})

	test('POST /api/inventions/v1/update takes the permission picker’s query params', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('3232')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Posted Lamp', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const post = async (query: string, sub = '3232'): Promise<Response> =>
			exports.default.fetch(
				`${ORIGIN}/api/inventions/v1/update?inventionId=${Invention.InventionId}&${query}`,
				{ method: 'POST', headers: await bearer(sub) }
			)

		// The picker posts the permission by CamelCase name, with no body at all.
		const permission = async (name: string): Promise<number> => {
			const res = await post(`permission=${name}`)
			expect(res.status).toBe(200)
			return ((await res.json()) as InventionSaveResult).Invention.GeneralPermission
		}
		expect(await permission('UseOnly')).toBe(20)
		expect(await permission('EditAndSave')).toBe(40)
		expect(await permission('Publish')).toBe(60)

		// Setting the permission is not publishing — that stays v3/publish's job.
		const still = await post('permission=Publish')
		expect(((await still.json()) as InventionSaveResult).Invention.IsPublished).toBe(false)

		// Same gate as the GET: creator only, and a token is required.
		expect((await post('permission=UseOnly', '9999')).status).toBe(403)
		const anonPost = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/update?inventionId=${Invention.InventionId}&permission=Publish`,
			{ method: 'POST' }
		)
		expect(anonPost.status).toBe(401)
	})

	test('GET /api/inventions/v3/publish publishes + prices; search then lists it', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('2121')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Publishable Lamp', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const search = async (): Promise<number[]> => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/inventions/v2/search?value=${encodeURIComponent('Publishable Lamp')}`
			)
			return ((await res.json()) as SavedInvention[]).map((i) => i.InventionId)
		}

		// A saved draft is invisible until it's published.
		expect(await search()).toEqual([])

		// Pricing is a Rec Room Plus perk: without `rn.plus` the publish is refused, unpublished.
		const unpaid = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}&permissionLevel=charge&price=250`,
			{ headers: await bearer('2121') }
		)
		expect(unpaid.status).toBe(403)
		expect(await unpaid.json()).toEqual({ error: 'Rec Room Plus is required to sell an invention' })
		expect(await search()).toEqual([])

		const res = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}&permissionLevel=charge&price=250`,
			{ headers: await bearer('2121', undefined, undefined, true) }
		)
		expect(res.status).toBe(200)
		const published = (await res.json()) as InventionSaveResult
		expect(published.Status).toBe(0)
		expect(published.Invention).toMatchObject({
			IsPublished: true,
			GeneralPermission: 80, // charge
			Price: 250,
		})
		expect(typeof published.Invention.FirstPublishedAt).toBe('string')

		expect(await search()).toEqual([Invention.InventionId])

		// A price over the cap refuses the whole publish, leaving the invention as it was.
		const over = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}&price=1001`,
			{ headers: await bearer('2121', undefined, undefined, true) }
		)
		expect(over.status).toBe(400)
		expect(await over.json()).toEqual({ error: 'Price must be <= 1000' })
		expect(
			(await env.DB.prepare(
				`SELECT json_extract(data, '$.Price') AS price FROM invention WHERE id = ?1`
			)
				.bind(Invention.InventionId)
				.first<{ price: number }>())!.price
		).toBe(250)

		// Publishing with no permissionLevel defaults to UseOnly, and price to 0.
		const other = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('2121')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Plain Lamp', inventionDataFilename: 'a.inv' }),
		})
		const plain = ((await other.json()) as InventionSaveResult).Invention
		const defaulted = (await (
			await exports.default.fetch(
				`${ORIGIN}/api/inventions/v3/publish?inventionId=${plain.InventionId}`,
				{ headers: await bearer('2121') }
			)
		).json()) as InventionSaveResult
		expect(defaulted.Invention).toMatchObject({
			IsPublished: true,
			GeneralPermission: 20, // useonly
			Price: 0,
		})

		// Creator-gated like the other writes.
		const notMine = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v3/publish?inventionId=${Invention.InventionId}`,
			{ headers: await bearer('9999') }
		)
		expect(notMine.status).toBe(403)
	})

	test('POST /api/inventions/v1/updateprice sets the price, creator only', async () => {
		const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
			method: 'POST',
			headers: { ...(await bearer('1212')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ name: 'Priced Lamp', inventionDataFilename: 'a.inv' }),
		})
		const { Invention } = (await save.json()) as InventionSaveResult
		const updateprice = async (body: unknown, sub = '1212', plus = true): Promise<Response> =>
			exports.default.fetch(`${ORIGIN}/api/inventions/v1/updateprice`, {
				method: 'POST',
				headers: {
					...(await bearer(sub, undefined, undefined, plus)),
					'Content-Type': 'application/json',
				},
				body: JSON.stringify(body),
			})

		// A price above 0 is a Rec Room Plus perk; making it free is not.
		const unpaid = await updateprice(
			{ InventionId: Invention.InventionId, Price: 500 },
			'1212',
			false
		)
		expect(unpaid.status).toBe(403)
		expect(await unpaid.json()).toEqual({ error: 'Rec Room Plus is required to sell an invention' })
		expect(
			(await updateprice({ InventionId: Invention.InventionId, Price: 0 }, '1212', false)).status
		).toBe(200)

		const res = await updateprice({ InventionId: Invention.InventionId, Price: 500 })
		expect(res.status).toBe(200)
		const priced = (await res.json()) as InventionSaveResult
		expect(priced.Status).toBe(0)
		expect(priced.Invention.Price).toBe(500)

		// A negative price is rejected; other players can't reprice someone's invention.
		expect((await updateprice({ InventionId: Invention.InventionId, Price: -1 })).status).toBe(400)
		expect(
			(await updateprice({ InventionId: Invention.InventionId, Price: 10 }, '9999')).status
		).toBe(403)

		// Capped at MAX_INVENTION_PRICE, inclusive: one over is refused and the price stands.
		expect(MAX_INVENTION_PRICE).toBe(1000)
		const over = await updateprice({ InventionId: Invention.InventionId, Price: 1001 })
		expect(over.status).toBe(400)
		expect(await over.json()).toEqual({ error: 'Price must be <= 1000' })
		const atCap = await updateprice({ InventionId: Invention.InventionId, Price: 1000 })
		expect(atCap.status).toBe(200)
		expect(((await atCap.json()) as InventionSaveResult).Invention.Price).toBe(1000)
	})

	// The cap arrived after creators had priced inventions. Migration 0033 lowers every row
	// over it to exactly the cap, published or not, and leaves the rest alone. Tests build the
	// schema from SCHEMA_DDL rather than the migrations, so the file's UPDATE is run by hand.
	test('migration 0033 lowers existing invention prices to the cap', async () => {
		const make = async (name: string, price: number): Promise<number> => {
			const save = await exports.default.fetch(`${ORIGIN}/api/inventions/v6/save`, {
				method: 'POST',
				headers: { ...(await bearer('1213')), 'Content-Type': 'application/json' },
				body: JSON.stringify({ name, inventionDataFilename: 'a.inv' }),
			})
			const id = ((await save.json()) as InventionSaveResult).Invention.InventionId
			// Written straight into the row: no endpoint will store this any more.
			await env.DB.prepare(
				`UPDATE invention SET data = json_set(data, '$.Price', ?2) WHERE id = ?1`
			)
				.bind(id, price)
				.run()
			return id
		}
		const dear = await make('Dear Lamp', 25000)
		const fair = await make('Fair Lamp', 1000)
		const cheap = await make('Cheap Lamp', 50)

		const statements = inventionPriceCapSql
			.split('\n')
			.filter((line) => !line.startsWith('--'))
			.join('\n')
			.split(';')
			.map((sql) => sql.trim())
			.filter(Boolean)
		expect(statements).toHaveLength(1)
		await env.DB.prepare(statements[0]!).run()

		const price = async (id: number): Promise<number> =>
			(await env.DB.prepare(
				`SELECT json_extract(data, '$.Price') AS price FROM invention WHERE id = ?1`
			)
				.bind(id)
				.first<{ price: number }>())!.price
		expect(await price(dear)).toBe(1000)
		expect(await price(fair)).toBe(1000)
		expect(await price(cheap)).toBe(50)
	})

	test('GET /api/inventions/v1/fromcreators lists a creator’s public inventions', async () => {
		const json = async (creator: string, path: string, body: unknown): Promise<Response> =>
			exports.default.fetch(`${ORIGIN}${path}`, {
				method: 'POST',
				headers: { ...(await bearer(creator)), 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})
		const save = async (creator: string, name: string): Promise<number> => {
			const res = await json(creator, '/api/inventions/v9/save', {
				name,
				inventionDataFilename: 'portfolio.inv',
				ugcVersion: 1,
			})
			const id = ((await res.json()) as InventionSaveV9Result).Value?.Invention.InventionId
			if (id === undefined) throw new Error('save failed')
			return id
		}
		const publish = (creator: string, id: number, accessibility: number): Promise<Response> =>
			json(creator, '/api/inventions/v4/publish', {
				InventionId: id,
				Permission: 20,
				Accessibility: accessibility,
			})

		const draft = await save('5301', 'Portfolio Draft')
		const listed = await save('5301', 'Portfolio Public')
		const unlisted = await save('5301', 'Portfolio Unlisted')
		const legacy = await save('5301', 'Portfolio Legacy')
		const other = await save('5302', 'Other Creator')
		await publish('5301', listed, 1)
		await publish('5301', unlisted, 2)
		await publish('5302', other, 1)
		// `v3/publish` names no accessibility, so the record keeps the 0 a save mints.
		await exports.default.fetch(`${ORIGIN}/api/inventions/v3/publish?inventionId=${legacy}`, {
			headers: await bearer('5301'),
		})

		const shelf = async (query: string): Promise<SavedInvention[]> =>
			(await (
				await exports.default.fetch(`${ORIGIN}/api/inventions/v1/fromcreators?${query}`)
			).json()) as SavedInvention[]

		// Published is what lists an invention here, whatever its accessibility: the draft
		// is not on the shelf, the Unlisted one is — and the `v3/publish` one, which stores
		// the 0 a save mints, is served as Public.
		const mine = await shelf('id=5301&skip=0&take=100')
		expect(mine.map((i) => i.InventionId)).toEqual([legacy, unlisted, listed])
		expect(mine.map((i) => i.Accessibility)).toEqual([1, 2, 1])

		// The creator gets the same shelf as anyone: their drafts are `v2/mine`'s alone.
		const own = (await (
			await exports.default.fetch(`${ORIGIN}/api/inventions/v1/fromcreators?id=5301`, {
				headers: await bearer('5301'),
			})
		).json()) as SavedInvention[]
		expect(own.map((i) => i.InventionId)).not.toContain(draft)

		// `id` repeats, newest first across creators, and skip/take page it.
		expect((await shelf('id=5301&id=5302')).map((i) => i.InventionId)).toEqual([
			other,
			legacy,
			unlisted,
			listed,
		])
		expect((await shelf('id=5301&id=5302&skip=1&take=1')).map((i) => i.InventionId)).toEqual([
			legacy,
		])

		// No creator, or one with nothing public, is an empty shelf rather than a 404.
		expect(await shelf('')).toEqual([])
		expect(await shelf('id=999999')).toEqual([])

		// Published, so they would otherwise turn up in the feeds the later tests count.
		for (const [creator, id] of [
			['5301', listed],
			['5301', unlisted],
			['5301', legacy],
			['5302', other],
		] as const) {
			await json(creator, '/api/inventions/v2/delete', { InventionId: id })
		}
	})

	test('GET /api/inventions/v1/toptoday + v1/featured serve the invention feeds', async () => {
		const ids = async (res: Response): Promise<number[]> =>
			((await res.json()) as SavedInvention[]).map((i) => i.InventionId)

		// Both feeds start EMPTY, for different reasons: nothing is flagged IsFeatured, and
		// the only inventions acquired so far in this file are an unpublished one and an id
		// with no invention row — neither of which a public feed may show.
		expect(await ids(await exports.default.fetch(`${ORIGIN}/api/inventions/v1/toptoday`))).toEqual(
			[]
		)
		expect(await ids(await exports.default.fetch(`${ORIGIN}/api/inventions/v1/featured`))).toEqual(
			[]
		)

		const feedInvention = (
			id: number,
			downloads: number,
			extra: Partial<SavedInvention> = {}
		): SavedInvention =>
			({
				InventionId: id,
				CreatorPlayerId: 8080,
				Name: `Feed ${id}`,
				Description: '',
				ImageName: '',
				CurrentVersionNumber: 1,
				CurrentVersion: { InventionId: id, VersionNumber: 1, BlobName: '' },
				IsPublished: true,
				IsFeatured: false,
				HideFromPlayer: false,
				NumDownloads: downloads,
				CheerCount: 0,
				NumPlayersHaveUsedInRoom: 0,
				CreatedAt: '2026-07-01T00:00:00Z',
				...extra,
			}) as unknown as SavedInvention

		for (const inv of [
			feedInvention(201, 500),
			feedInvention(202, 9000, { IsFeatured: true, CreatedAt: '2026-07-02T00:00:00Z' }),
			feedInvention(203, 3000, { IsFeatured: true, CreatedAt: '2026-07-03T00:00:00Z' }),
			// Unpublished/hidden inventions stay out of both feeds, featured or not.
			feedInvention(204, 99999, { IsPublished: false, IsFeatured: true }),
			feedInvention(205, 99999, { HideFromPlayer: true, IsFeatured: true }),
		]) {
			await env.DB.prepare('INSERT INTO invention (data) VALUES (?1)')
				.bind(JSON.stringify(inv))
				.run()
		}

		// Recent acquisitions, which is what "top today" now counts: 201 picked up by three
		// players, 203 by one. 204/205 are acquired too — an unpublished and a hidden
		// invention can still be owned — and must not surface in a public feed.
		for (const accountId of [7001, 7002, 7003]) await grantInvention(env.DB, accountId, 201)
		await grantInvention(env.DB, 7001, 203)
		await grantInvention(env.DB, 7001, 204)
		await grantInvention(env.DB, 7002, 205)
		// 202 was acquired 25 hours ago, just past the trailing 24-hour window, so it is out —
		// the feed really does forget, rather than accumulating every acquisition ever.
		await env.DB.prepare(
			'INSERT INTO inventory_invention (account_id, invention_id, acquired_at) VALUES (?1, ?2, ?3)'
		)
			.bind(7004, 202, new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString())
			.run()

		// Top: most acquisitions in the window first. Download counts no longer rank anything —
		// 202 has the biggest of them and is absent entirely.
		const top = await ids(await exports.default.fetch(`${ORIGIN}/api/inventions/v1/toptoday`))
		expect(top).toEqual([201, 203])

		// Featured: only the flagged, visible inventions — newest first. 201 is published but
		// unflagged, so it stays out however popular it is.
		const featured = await ids(await exports.default.fetch(`${ORIGIN}/api/inventions/v1/featured`))
		expect(featured).toEqual([203, 202])

		// skip/take paginate both feeds.
		const page = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/toptoday?skip=1&take=1`)
		expect(await ids(page)).toEqual([203])
		// Pagination happens after the visibility filter, so the hidden/unpublished
		// acquisitions don't leave holes in a page.
		const firstPage = await exports.default.fetch(`${ORIGIN}/api/inventions/v1/toptoday?take=1`)
		expect(await ids(firstPage)).toEqual([201])
		const featuredPage = await exports.default.fetch(
			`${ORIGIN}/api/inventions/v1/featured?skip=1&take=1`
		)
		expect(await ids(featuredPage)).toEqual([202])
	})

	describe('POST /api/sanitize/v1', () => {
		const sanitize = async (body: Record<string, unknown>) =>
			exports.default.fetch(`${ORIGIN}/api/sanitize/v1`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})

		test('masks a swear one character at a time, keeping the rest of the text', async () => {
			// The body verbatim from the client, unread fields included — `ruleset` is
			// lowercase among PascalCase keys, which is what the reader has to tolerate.
			const res = await sanitize({
				Value: 'fuck',
				ReplacementChar: '*',
				Context: 'RoomChat',
				Intent: 1,
				ruleset: 0,
				PreRemoveBlockedCharacters: false,
			})
			expect(res.status).toBe(200)
			expect(await res.json()).toBe('****')

			// The shape of the message survives: only the swear is masked, and it comes back
			// the length it went in.
			expect(await (await sanitize({ Value: 'what the fuck man' })).json()).toBe(
				'what the **** man'
			)
		})

		test('leaves clean text alone', async () => {
			expect(await (await sanitize({ Value: 'Grape Escape' })).json()).toBe('Grape Escape')
			expect(await (await sanitize({ Value: '' })).json()).toBe('')
			expect(await (await sanitize({})).json()).toBe('')
		})

		test('honours ReplacementChar, defaulting to *', async () => {
			expect(await (await sanitize({ Value: 'fuck', ReplacementChar: '#' })).json()).toBe('####')
			// No ReplacementChar, and an empty one, both fall back rather than deleting the word.
			expect(await (await sanitize({ Value: 'fuck' })).json()).toBe('****')
			expect(await (await sanitize({ Value: 'fuck', ReplacementChar: '' })).json()).toBe('****')
		})

		test('masks the whole word a swear is part of', async () => {
			expect(await (await sanitize({ Value: 'a$$hole' })).json()).toBe('*******')
			expect(await (await sanitize({ Value: 'this is fucking cool' })).json()).toBe(
				'this is ******* cool'
			)
		})

		test('masks a swear spaced out letter by letter', async () => {
			expect(await (await sanitize({ Value: 'f u c k off' })).json()).toBe('******* off')
		})

		test('PreRemoveBlockedCharacters strips the characters used to break a word up', async () => {
			// A zero-width space inside the word: left alone it is text the filter reads as
			// two harmless halves, so the client asks for it to go first.
			const value = 'fu\u200Bck'
			expect(await (await sanitize({ Value: value })).json()).toBe(value)
			expect(
				await (await sanitize({ Value: value, PreRemoveBlockedCharacters: true })).json()
			).toBe('****')
		})
	})

	describe('POST /api/sanitize/v2/isAllowed/bulk', () => {
		const bulk = async (body: URLSearchParams | FormData, authed = true) =>
			exports.default.fetch(`${ORIGIN}/api/sanitize/v2/isAllowed/bulk`, {
				method: 'POST',
				headers: authed ? await bearer('42') : {},
				body,
			})

		test('401s without a token', async () => {
			expect((await bulk(new URLSearchParams('Values=hello'), false)).status).toBe(401)
		})

		test('preserves repeated values, order, empty text and duplicates in the Studio envelope', async () => {
			const body = new URLSearchParams()
			for (const text of ['MakerRoom', 'fuck this', '', 'Scunthorpe', 'MakerRoom', 'sh1t'])
				body.append('Values', text)
			const res = await bulk(body)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({
				Success: true,
				Error: null,
				Value: { ArePure: [true, false, true, true, true, false] },
			})
		})

		test('accepts a single multipart value and an empty batch', async () => {
			const body = new FormData()
			body.append('Values', 'a$$hole')
			expect(await (await bulk(body)).json()).toEqual({
				Success: true,
				Error: null,
				Value: { ArePure: [false] },
			})
			expect(await (await bulk(new URLSearchParams())).json()).toEqual({
				Success: true,
				Error: null,
				Value: { ArePure: [] },
			})
		})

		test('rejects file values rather than marking them clean', async () => {
			const body = new FormData()
			body.append('Values', new Blob(['hello']), 'text.txt')
			const res = await bulk(body)
			expect(res.status).toBe(400)
			expect(await res.json()).toEqual({
				Success: false,
				Error: 'Values must be strings.',
				Value: null,
			})
		})
	})

	describe('POST /api/sanitize/v1/isPure', () => {
		const isPure = async (Value?: string, authed = true) =>
			exports.default.fetch(`${ORIGIN}/api/sanitize/v1/isPure`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					...(authed ? await bearer('42') : {}),
				},
				body: Value === undefined ? undefined : JSON.stringify({ Value }),
			})

		test('401s without a token', async () => {
			expect((await isPure('hello', false)).status).toBe(401)
		})

		test.each([
			'hello world',
			'My Cool Room',
			// The words a substring filter gets wrong. Rejecting these is worse than
			// missing a swear: the player is told the name is unacceptable and can't
			// see why.
			'Grape Escape',
			'Title Screen',
			'assassin',
			'Bass Pro Shop',
			'analysis of the class',
			'Scunthorpe United',
			'shiitake mushrooms',
			// Nothing to object to in an empty box — the client checks as you type.
			'',
		])('%j is pure', async (value) => {
			const res = await isPure(value)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ IsPure: true })
		})

		test.each([
			'fuck this',
			// Leetspeak and symbol substitution are folded back to letters.
			'sh1t',
			'a$$hole',
			'n1gger',
			// A swear anywhere in the string, not just on its own.
			'my totally fucking cool room',
			// Ours, on top of the dataset — see EXTRA_PATTERNS.
			'kys',
		])('%j is not pure', async (value) => {
			const res = await isPure(value)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ IsPure: false })
		})

		test('a body with no Value is pure rather than a bad request', async () => {
			const res = await isPure()
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual({ IsPure: true })
		})
	})
})

describe('account', () => {
	test.each(['email', 'phone', 'anything'])(
		'GET /iam/me/channels/%s is an empty list',
		async (type) => {
			const res = await exports.default.fetch(`${ORIGIN}/iam/me/channels/${type}`)
			expect(res.status).toBe(200)
			expect(await res.json()).toEqual([])
		}
	)
})

describe('auth-gated endpoints', () => {
	// The quest podium's gift is granted by `econ`: this worker checks the token and forwards the
	// request untouched (the ECON binding is a stub that echoes what it got).
	test('POST /api/avatar/v2/gifts/generate is forwarded to econ, bearer and body intact', async () => {
		const anon = await exports.default.fetch(`${ORIGIN}/api/avatar/v2/gifts/generate`, {
			method: 'POST',
		})
		expect(anon.status).toBe(401)
		const auth = await bearer('42')
		const res = await exports.default.fetch(`${ORIGIN}/api/avatar/v2/gifts/generate`, {
			method: 'POST',
			headers: { ...auth, 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'GiftContext=4003&Message=S%20Rank',
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			forwardedTo: 'econ',
			method: 'POST',
			path: '/api/avatar/v2/gifts/generate',
			authorization: auth.Authorization,
			body: 'GiftContext=4003&Message=S%20Rank',
		})
	})

	test('401 without a bearer token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/consumables/v2/getUnlocked`)
		expect(res.status).toBe(401)
	})

	test('401 with a garbage token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/consumables/v2/getUnlocked`, {
			headers: { Authorization: 'Bearer not-a-real-token' },
		})
		expect(res.status).toBe(401)
	})
})

describe('custom avatar items', () => {
	test('minPriceForPublicItem is a bare 100', async () => {
		const res = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/minPriceForPublicItem`
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toBe(100)
	})

	test('POST creates an item from the multipart form and returns it', async () => {
		const form = new FormData()
		form.set(
			'metadata',
			JSON.stringify({
				Name: 'custom shirt 1',
				Description: 'custom shirt 2',
				Price: 0,
				BaseAvatarItemId: 2184,
				BaseAvatarItemColor: '#F55C1A',
				Accessibility: 0,
			})
		)
		form.set('thumbnailImage', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		form.set('design', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
			method: 'POST',
			headers: await bearer('205'),
			body: form,
		})
		expect(res.status).toBe(200)
		const body = (await res.json()) as {
			Value: Record<string, unknown>
			Success: boolean
			Error: null
			error_id: null
		}
		expect(body.Success).toBe(true)
		expect(body.Error).toBeNull()
		expect(body.error_id).toBeNull()
		expect(body.Value).toMatchObject({
			CreatorAccountId: 205,
			Name: 'custom shirt 1',
			Description: 'custom shirt 2',
			Price: 0,
			Accessibility: 0,
			ForceCannotPublish: false,
			IsFeatured: false,
			IsRecRoomApproved: false,
			BaseAvatarItemId: 2184,
			BaseAvatarItemColor: '#F55C1A',
			PreviewOrientation: 0,
			RankingContext: null,
			// Filed as a custom shirt, the slot the store's user-generated-content tab searches.
			OutfitType: 105,
			// The full shape a first-party item carries, empty: no built saves, no tags.
			CurrentSaves: [],
			Tags: [],
			CustomBadgeMetadata: null,
			PurchaseInfo: null,
		})
		const itemId = body.Value.CustomAvatarItemId as string
		expect(body.Value.RankedEntityId).toBe(itemId)
		expect(itemId).toMatch(/^[0-9a-f-]{36}$/)
		const date = (body.Value.CreatedAt as string).slice(0, 10)
		expect(body.Value.ThumbnailImageFilename).toBe(`avatar-item/${date}/${itemId}-thumb.png`)
		expect(body.Value.DesignFilename).toBe(`avatar-item/${date}/${itemId}-design.png`)
		expect(body.Value.CreatedAt).toBe(body.Value.ModifiedAt)

		// Both uploads landed in the image bucket under those keys.
		const thumb = await env.IMAGES.get(body.Value.ThumbnailImageFilename as string)
		expect(new Uint8Array((await thumb!.arrayBuffer()) as ArrayBuffer)).toEqual(PNG_BYTES)
		expect(thumb!.httpMetadata?.contentType).toBe('image/png')
		const design = await env.IMAGES.get(body.Value.DesignFilename as string)
		expect(new Uint8Array((await design!.arrayBuffer()) as ArrayBuffer)).toEqual(PNG_BYTES)

		// The row is the record as JSON, with the queried fields generated off it.
		const row = await env.DB.prepare(
			`SELECT json_extract(data, '$.Name') AS name, creator_account_id
			 FROM custom_avatar_item WHERE custom_avatar_item_id = ?1`
		)
			.bind(body.Value.CustomAvatarItemId)
			.first()
		expect(row).toEqual({ name: 'custom shirt 1', creator_account_id: 205 })
	})

	test('PUT edits the creator’s item, leaving nulled fields alone', async () => {
		const item = await createCustomAvatarItem(
			env.DB,
			{
				customAvatarItemId: crypto.randomUUID(),
				creatorAccountId: 205,
				name: 'Visor',
				description: 'shiny',
				price: 0,
				baseAvatarItemId: 1,
				baseAvatarItemColor: '#fff',
				accessibility: 0,
				designFilename: 'd',
				thumbnailImageFilename: 't',
			},
			new Date('2026-08-01T00:00:00Z')
		)
		const url = `${ORIGIN}/api/customAvatarItems/v1/${item.CustomAvatarItemId}`
		// Pricing is a Rec Room Plus perk: without `rn.plus` the edit is refused, unchanged.
		const unpaid = await exports.default.fetch(url, {
			method: 'PUT',
			headers: { ...(await bearer('205')), 'content-type': 'application/json' },
			body: JSON.stringify({ Name: null, Description: null, Price: 100, Accessibility: 1 }),
		})
		expect(unpaid.status).toBe(403)
		expect(await unpaid.json()).toMatchObject({
			Success: false,
			Value: null,
			Error: 'Rec Room Plus is required to sell a custom avatar item',
		})
		expect((await getCustomAvatarItem(env.DB, item.CustomAvatarItemId))!.Price).toBe(0)

		const res = await exports.default.fetch(url, {
			method: 'PUT',
			headers: {
				...(await bearer('205', undefined, undefined, true)),
				'content-type': 'application/json',
			},
			body: JSON.stringify({ Name: null, Description: null, Price: 100, Accessibility: 1 }),
		})
		expect(res.status).toBe(200)
		const body = (await res.json()) as {
			Value: Record<string, unknown>
			Success: boolean
			Error: null
		}
		expect(body.Success).toBe(true)
		expect(body.Value).toMatchObject({
			CustomAvatarItemId: item.CustomAvatarItemId,
			Name: 'Visor',
			Description: 'shiny',
			Price: 100,
			Accessibility: 1,
			CreatedAt: '2026-08-01T00:00:00.000Z',
		})
		expect(body.Value.ModifiedAt).not.toBe(item.ModifiedAt)

		// Someone else can't edit it; an unknown id 404s; a bad type 400s.
		const other = await exports.default.fetch(url, {
			method: 'PUT',
			headers: { ...(await bearer('9')), 'content-type': 'application/json' },
			body: JSON.stringify({ Price: 5 }),
		})
		expect(other.status).toBe(403)
		const missing = await exports.default.fetch(
			`${ORIGIN}/api/customAvatarItems/v1/${crypto.randomUUID()}`,
			{
				method: 'PUT',
				headers: { ...(await bearer('205')), 'content-type': 'application/json' },
				body: JSON.stringify({ Price: 5 }),
			}
		)
		expect(missing.status).toBe(404)
		const bad = await exports.default.fetch(url, {
			method: 'PUT',
			headers: { ...(await bearer('205')), 'content-type': 'application/json' },
			body: JSON.stringify({ Price: 'lots' }),
		})
		expect(bad.status).toBe(400)
		expect(await bad.json()).toMatchObject({ Success: false, Value: null })
		expect(await (await exports.default.fetch(url, { method: 'PUT' })).status).toBe(401)
	})

	// A player-made item may not sell for more than MAX_PLAYER_ITEM_PRICE (1000) tokens. The
	// client has no ceiling of its own (`minPriceForPublicItem` is a floor), so both writes a
	// player has enforce it — refusing, not clamping, so the creator sees what was set.
	test('the price is capped at 1000 tokens on create and edit', async () => {
		expect(MAX_PLAYER_ITEM_PRICE).toBe(1000)
		const create = async (Price: unknown, plus = true) => {
			const form = new FormData()
			form.set(
				'metadata',
				JSON.stringify({ Name: 'Pricey', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff', Price })
			)
			form.set('thumbnailImage', new File([PNG_BYTES], 't.png', { type: 'image/png' }))
			form.set('design', new File([PNG_BYTES], 'd.png', { type: 'image/png' }))
			return exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
				method: 'POST',
				headers: await bearer('205', undefined, undefined, plus),
				body: form,
			})
		}
		// A price above 0 is a Rec Room Plus perk; without `rn.plus` the create is refused.
		const unpaid = await create(100, false)
		expect(unpaid.status).toBe(403)
		expect(await unpaid.json()).toMatchObject({
			Success: false,
			Value: null,
			Error: 'Rec Room Plus is required to sell a custom avatar item',
		})
		const over = await create(1001)
		expect(over.status).toBe(400)
		expect(await over.json()).toMatchObject({
			Success: false,
			Value: null,
			Error: 'Price must be <= 1000',
		})
		expect((await create(-1)).status).toBe(400)
		expect((await create(10.5)).status).toBe(400)
		// Below the `minPriceForPublicItem` floor: a price is 0 or at least 100, Plus or not.
		const cheap = await create(1)
		expect(cheap.status).toBe(400)
		expect(await cheap.json()).toMatchObject({ Error: 'Price must be 0 or >= 100' })
		expect((await create(99)).status).toBe(400)
		// Nothing was written for the refused ones.
		expect(
			await env.DB.prepare(
				`SELECT count(*) AS n FROM custom_avatar_item WHERE name_lower = 'pricey'`
			)
				.first<{ n: number }>()
				.then((r) => r!.n)
		).toBe(0)

		// The cap itself is allowed, inclusive; a missing price is still 0.
		const atCap = await create(1000)
		expect(atCap.status).toBe(200)
		const { Value } = (await atCap.json()) as {
			Value: { CustomAvatarItemId: string; Price: number }
		}
		expect(Value.Price).toBe(1000)
		expect(
			((await (await create(undefined)).json()) as { Value: { Price: number } }).Value.Price
		).toBe(0)

		// The edit is bound the same way, and a refused edit leaves the row as it was.
		const url = `${ORIGIN}/api/customAvatarItems/v1/${Value.CustomAvatarItemId}`
		const edit = async (Price: number, plus = true) =>
			exports.default.fetch(url, {
				method: 'PUT',
				headers: {
					...(await bearer('205', undefined, undefined, plus)),
					'content-type': 'application/json',
				},
				body: JSON.stringify({ Name: null, Description: null, Price, Accessibility: null }),
			})
		const tooMuch = await edit(1001)
		expect(tooMuch.status).toBe(400)
		expect(await tooMuch.json()).toMatchObject({ Success: false, Error: 'Price must be <= 1000' })
		expect((await edit(-1)).status).toBe(400)
		expect((await edit(1)).status).toBe(400)
		expect((await edit(99)).status).toBe(400)
		expect((await getCustomAvatarItem(env.DB, Value.CustomAvatarItemId))!.Price).toBe(1000)
		const lowered = await edit(999)
		expect(lowered.status).toBe(200)
		expect(((await lowered.json()) as { Value: { Price: number } }).Value.Price).toBe(999)

		// Without Plus a price can't be set, but the item can still be made free.
		expect((await edit(500, false)).status).toBe(403)
		const freed = await edit(0, false)
		expect(freed.status).toBe(200)
		expect(((await freed.json()) as { Value: { Price: number } }).Value.Price).toBe(0)
		// And a free item can be created without Plus.
		expect((await create(0, false)).status).toBe(200)
		// The floor itself is allowed.
		expect((await create(100)).status).toBe(200)
	})

	// The cap arrived after players had already priced shirts. Migration 0032 lowers every
	// PLAYER-MADE row over it to exactly the cap and leaves first-party items — priced from the
	// storefront dump, several above 1000 — alone; the two are told apart by `BaseAvatarItemId`.
	// Tests build the schema from SCHEMA_DDL rather than the migrations, so the file's UPDATE
	// is run here by hand.
	test('migration 0032 lowers existing player-made prices to the cap', async () => {
		const shirt = (name: string, price: number) =>
			createCustomAvatarItem(
				env.DB,
				{
					customAvatarItemId: crypto.randomUUID(),
					creatorAccountId: 205,
					name,
					description: '',
					price,
					baseAvatarItemId: 1,
					baseAvatarItemColor: '#fff',
					accessibility: 1,
					designFilename: 'd',
					thumbnailImageFilename: 't',
				},
				new Date('2026-08-01T00:00:00Z')
			)
		const dear = await shirt('Dear', 5000)
		const fair = await shirt('Fair', 1000)
		const cheap = await shirt('Cheap', 50)
		// A first-party item over the cap: no base item, Coach-authored.
		const firstPartyId = crypto.randomUUID()
		await importCustomAvatarItem(env.DB, {
			CustomAvatarItemId: firstPartyId,
			RankedEntityId: firstPartyId,
			CreatorAccountId: 1,
			Name: 'Studio Wings',
			Description: '',
			Price: 6000,
			Accessibility: 1,
			OutfitType: 100,
			BaseAvatarItemId: null,
			BaseAvatarItemColor: null,
			DesignFilename: null,
			ThumbnailImageFilename: null,
			ForceCannotPublish: false,
			IsFeatured: false,
			IsRecRoomApproved: true,
			PreviewOrientation: 0,
			RankingContext: null,
			CreatedAt: '2024-09-26T21:32:48.523Z',
			ModifiedAt: '2025-02-19T05:19:28.328Z',
			CurrentSaves: [],
			Tags: [],
			CustomBadgeMetadata: null,
		})

		const statements = priceCapSql
			.split('\n')
			.filter((line) => !line.startsWith('--'))
			.join('\n')
			.split(';')
			.map((sql) => sql.trim())
			.filter(Boolean)
		expect(statements).toHaveLength(1)
		await env.DB.prepare(statements[0]!).run()

		const price = async (id: string) => (await getCustomAvatarItem(env.DB, id))!
		expect((await price(dear.CustomAvatarItemId)).Price).toBe(1000)
		// The lowered row is marked modified, as an edit would mark it; the untouched ones aren't.
		expect((await price(dear.CustomAvatarItemId)).ModifiedAt).not.toBe(dear.ModifiedAt)
		expect(await price(fair.CustomAvatarItemId)).toMatchObject({
			Price: 1000,
			ModifiedAt: fair.ModifiedAt,
		})
		expect(await price(cheap.CustomAvatarItemId)).toMatchObject({
			Price: 50,
			ModifiedAt: cheap.ModifiedAt,
		})
		expect((await price(firstPartyId)).Price).toBe(6000)
	})

	test('DELETE removes the creator’s item and its bucket objects', async () => {
		// Create through the endpoint so the objects really exist in the bucket.
		const form = new FormData()
		form.set(
			'metadata',
			JSON.stringify({ Name: 'Gone', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff' })
		)
		form.set('thumbnailImage', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		form.set('design', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		const created = (await (
			await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
				method: 'POST',
				headers: await bearer('205'),
				body: form,
			})
		).json()) as {
			Value: { CustomAvatarItemId: string; ThumbnailImageFilename: string; DesignFilename: string }
		}
		const { CustomAvatarItemId, ThumbnailImageFilename, DesignFilename } = created.Value
		expect(await env.IMAGES.get(ThumbnailImageFilename)).not.toBeNull()
		const url = `${ORIGIN}/api/customAvatarItems/v1/${CustomAvatarItemId}`

		// Not the creator → 403 and nothing changes.
		const other = await exports.default.fetch(url, { method: 'DELETE', headers: await bearer('9') })
		expect(other.status).toBe(403)
		expect(await env.IMAGES.get(ThumbnailImageFilename)).not.toBeNull()

		const res = await exports.default.fetch(url, { method: 'DELETE', headers: await bearer('205') })
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({
			Success: true,
			Error: null,
			Value: { CustomAvatarItemId, Name: 'Gone' },
		})
		expect(await env.IMAGES.get(ThumbnailImageFilename)).toBeNull()
		expect(await env.IMAGES.get(DesignFilename)).toBeNull()
		expect(
			await env.DB.prepare('SELECT 1 FROM custom_avatar_item WHERE custom_avatar_item_id = ?1')
				.bind(CustomAvatarItemId)
				.first()
		).toBeNull()

		// Gone now → 404; no token → 401.
		const again = await exports.default.fetch(url, {
			method: 'DELETE',
			headers: await bearer('205'),
		})
		expect(again.status).toBe(404)
		expect((await exports.default.fetch(url, { method: 'DELETE' })).status).toBe(401)
	})

	test('DELETE lets staff take down someone else’s item, audited', async () => {
		const form = new FormData()
		form.set(
			'metadata',
			JSON.stringify({ Name: 'Staff Takes This', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff' })
		)
		form.set('thumbnailImage', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		form.set('design', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		const created = (await (
			await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
				method: 'POST',
				headers: await bearer('205'),
				body: form,
			})
		).json()) as { Value: { CustomAvatarItemId: string; ThumbnailImageFilename: string } }
		const { CustomAvatarItemId, ThumbnailImageFilename } = created.Value
		const url = `${ORIGIN}/api/customAvatarItems/v1/${CustomAvatarItemId}`

		const res = await exports.default.fetch(url, {
			method: 'DELETE',
			headers: await bearer('9', ['moderator']),
		})
		expect(res.status).toBe(200)
		expect(await res.json()).toMatchObject({ Success: true, Value: { CustomAvatarItemId } })
		expect(await env.IMAGES.get(ThumbnailImageFilename)).toBeNull()

		const audit = await env.DB.prepare(
			"SELECT player_id, data FROM audit_log WHERE action = 'delete_custom_avatar_item' ORDER BY audit_log_id DESC"
		).first<{ player_id: number; data: string }>()
		expect(audit?.player_id).toBe(9)
		expect(JSON.parse(audit!.data)).toEqual({
			customAvatarItemId: CustomAvatarItemId,
			name: 'Staff Takes This',
			creatorAccountId: 205,
		})
	})

	test('DELETE refuses a first-party (Coach) item to everyone, staff and the Coach included', async () => {
		const form = new FormData()
		form.set(
			'metadata',
			JSON.stringify({ Name: 'Stock Hat', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff' })
		)
		form.set('thumbnailImage', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		form.set('design', new File([PNG_BYTES], 'file.bin', { type: 'image/png' }))
		const created = (await (
			await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
				method: 'POST',
				headers: await bearer('1'),
				body: form,
			})
		).json()) as { Value: { CustomAvatarItemId: string; CreatorAccountId: number } }
		const { CustomAvatarItemId, CreatorAccountId } = created.Value
		expect(CreatorAccountId).toBe(1)
		const url = `${ORIGIN}/api/customAvatarItems/v1/${CustomAvatarItemId}`

		for (const headers of [await bearer('9', ['developer']), await bearer('1')]) {
			const res = await exports.default.fetch(url, { method: 'DELETE', headers })
			expect(res.status).toBe(403)
			expect(await res.json()).toMatchObject({
				Success: false,
				Error: 'First-party items cannot be deleted',
			})
		}
		// The query refuses it too, for any caller that skips the route.
		expect(await deleteCustomAvatarItem(env.DB, CustomAvatarItemId)).toBeNull()
		expect(
			await env.DB.prepare('SELECT 1 FROM custom_avatar_item WHERE custom_avatar_item_id = ?1')
				.bind(CustomAvatarItemId)
				.first()
		).not.toBeNull()
	})

	test('POST 400s without the files', async () => {
		const form = new FormData()
		form.set(
			'metadata',
			JSON.stringify({ Name: 'x', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff' })
		)
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
			method: 'POST',
			headers: await bearer(),
			body: form,
		})
		expect(res.status).toBe(400)
		expect(await res.json()).toMatchObject({ Success: false, Value: null })
	})

	test('POST rejects either oversized file before writing anything to R2', async () => {
		const previous = env.MAX_API_UPLOAD_BYTES
		env.MAX_API_UPLOAD_BYTES = '3'
		try {
			const objectsBefore = (await env.IMAGES.list({ prefix: 'avatar-item/' })).objects.length
			const upload = async (thumbnail: Uint8Array, design: Uint8Array) => {
				const form = new FormData()
				form.set(
					'metadata',
					JSON.stringify({ Name: 'bounded', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff' })
				)
				form.set('thumbnailImage', new File([thumbnail], 'thumb.png', { type: 'image/png' }))
				form.set('design', new File([design], 'design.png', { type: 'image/png' }))
				return exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
					method: 'POST',
					headers: await bearer('205'),
					body: form,
				})
			}

			const oversizedThumbnail = await upload(new Uint8Array(4), new Uint8Array(3))
			expect(oversizedThumbnail.status).toBe(413)
			expect(await oversizedThumbnail.json()).toMatchObject({
				Success: false,
				Error: 'thumbnailImage exceeds the 3-byte upload limit',
			})

			const oversizedDesign = await upload(new Uint8Array(3), new Uint8Array(4))
			expect(oversizedDesign.status).toBe(413)
			expect(await oversizedDesign.json()).toMatchObject({
				Success: false,
				Error: 'design exceeds the 3-byte upload limit',
			})

			// Neither rejected request may create metadata or leave one of its two objects behind.
			const row = await env.DB.prepare(
				"SELECT COUNT(*) AS n FROM custom_avatar_item WHERE json_extract(data, '$.Name') = 'bounded'"
			).first<{ n: number }>()
			expect(row?.n).toBe(0)
			expect((await env.IMAGES.list({ prefix: 'avatar-item/' })).objects).toHaveLength(
				objectsBefore
			)
		} finally {
			env.MAX_API_UPLOAD_BYTES = previous
		}
	})

	// Both files are identified by their bytes — the client posts them as `.bin` under
	// `image/png` — and the `img` worker serves each under its stored type, so a non-image
	// is refused before either file or the row is written.
	test('POST refuses a file whose bytes are not an image, writing nothing', async () => {
		const objectsBefore = (await env.IMAGES.list({ prefix: 'avatar-item/' })).objects.length
		const upload = async (thumbnail: string | Uint8Array, design: string | Uint8Array) => {
			const form = new FormData()
			form.set(
				'metadata',
				JSON.stringify({ Name: 'not-image', BaseAvatarItemId: 1, BaseAvatarItemColor: '#fff' })
			)
			form.set('thumbnailImage', new File([thumbnail], 'f.bin', { type: 'image/png' }))
			form.set('design', new File([design], 'f.bin', { type: 'image/png' }))
			return exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
				method: 'POST',
				headers: await bearer('205'),
				body: form,
			})
		}
		const html = '<script>alert(1)</script>'

		const badThumbnail = await upload(html, PNG_BYTES)
		expect(badThumbnail.status).toBe(400)
		expect(await badThumbnail.json()).toMatchObject({
			Success: false,
			Error: 'thumbnailImage is not a PNG or JPEG image',
		})

		const badDesign = await upload(PNG_BYTES, html)
		expect(badDesign.status).toBe(400)
		expect(await badDesign.json()).toMatchObject({
			Success: false,
			Error: 'design is not a PNG or JPEG image',
		})

		const row = await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM custom_avatar_item WHERE json_extract(data, '$.Name') = 'not-image'"
		).first<{ n: number }>()
		expect(row?.n).toBe(0)
		expect((await env.IMAGES.list({ prefix: 'avatar-item/' })).objects).toHaveLength(objectsBefore)
	})

	test('POST 401s without a token', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/customAvatarItems/v1`, {
			method: 'POST',
		})
		expect(res.status).toBe(401)
	})
})

describe('instant kick', () => {
	// The game session the kick names, and one belonging to the same room that must be
	// left out of it.
	const SESSION = 1013781
	const OTHER_SESSION = 1013782

	const hub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')

	// Room instances are written by the `match` worker; seeded straight into the table
	// here, the way the presence rows below are.
	const seedInstance = async (roomInstanceId: number, maxCapacity = 0, isFull = false) =>
		env.DB.prepare('INSERT OR REPLACE INTO room_instance (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					roomInstanceId,
					ownerAccountId: 42,
					roomId: 4,
					subRoomId: 4,
					location: '',
					dataBlob: '',
					eventId: 0,
					photonRegionId: 'us',
					photonRoomId: `photon-${roomInstanceId}`,
					name: '',
					maxCapacity,
					isFull,
					isPrivate: false,
					isInProgress: false,
					roomCode: '',
					roomInstanceType: 0,
					clubId: 0,
					EncryptVoiceChat: false,
					matchmakingPolicy: 0,
					allowNewUsers: true,
					joinDisabled: false,
					gameVersion: GAME_VERSION,
					createdAt: new Date().toISOString(),
				})
			)
			.run()

	const standIn = async (accountId: number, roomInstanceId: number) =>
		env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					accountId,
					roomInstance: { roomInstanceId, roomId: 4 },
					statusVisibility: 0,
					deviceClass: 0,
					vrMovementMode: 0,
					platform: 0,
					appVersion: GAME_VERSION,
					expiresAt: Math.floor(Date.now() / 1000) + PRESENCE_TTL_SECONDS,
				})
			)
			.run()

	const isPresent = async (accountId: number) =>
		(await env.DB.prepare('SELECT COUNT(*) AS n FROM presence WHERE account_id = ?1')
			.bind(accountId)
			.first<{ n: number }>())!.n === 1

	// A kick no longer deletes presence — it moves the player into their own dorm — so
	// "kicked" is "no longer standing in that session", not "gone".
	const inSession = async (accountId: number, roomInstanceId: number) =>
		(await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM presence
				 WHERE account_id = ?1 AND json_extract(data, '$.roomInstance.roomInstanceId') = ?2`
		)
			.bind(accountId, roomInstanceId)
			.first<{ n: number }>())!.n === 1

	/** The instance a player's presence says they are standing in. */
	const presenceInstance = async (accountId: number) =>
		JSON.parse(
			(await env.DB.prepare('SELECT data FROM presence WHERE account_id = ?1')
				.bind(accountId)
				.first<{ data: string }>())!.data
		).roomInstance as { roomInstanceId: number; roomInstanceType: number; isPrivate: boolean }

	const isFull = async (roomInstanceId: number) =>
		(await env.DB.prepare('SELECT is_full AS full FROM room_instance WHERE id = ?1')
			.bind(roomInstanceId)
			.first<{ full: number }>())!.full === 1

	const kick = async (body: unknown, sub = '42') =>
		exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/instantKick`, {
			method: 'POST',
			headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
			body: JSON.stringify(body),
		})

	const frames = async () =>
		(await (await hub().fetch('http://do/all')).json()) as Array<{
			playerIds?: number[]
			ephemeral?: boolean
			notificationType: number
			data: Record<string, unknown>
		}>

	test('the room’s creator kicks a player out of the session they name', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		// A full two-player instance: 205 is kicked, 206 stays.
		await seedInstance(SESSION, 2, true)
		await standIn(205, SESSION)
		await standIn(206, SESSION)

		const res = await kick({ GameSessionId: SESSION, PlayerIds: [205] })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// Out of the session — and into their own DORM, rather than having their presence
		// deleted: with nothing to read the client lands not knowing where it is and loads the
		// dorm a second time. 206 is untouched.
		expect(await inSession(205, SESSION)).toBe(false)
		expect(await isPresent(205)).toBe(true)
		const dorm = await presenceInstance(205)
		// The OFFLINE dorm: the sentinel instance id, not a `room_instance` row. A kicked player
		// is not joining a session, and minting one per kick would put live dorm sessions on the
		// books that nothing ever joins.
		expect(dorm.roomInstanceId).toBe(-2)
		expect(dorm.roomInstanceType).toBe(2) // RoomInstanceType.Dormroom
		expect(dorm.isPrivate).toBe(true)
		expect(await inSession(206, SESSION)).toBe(true)
		// The instance lost a player, so it is no longer full.
		expect(await isFull(SESSION)).toBe(false)

		// One EPHEMERAL ModerationKick, addressed to the kicked player only. `IsBan` is
		// false — this ejects them from the session and nothing more.
		expect(await frames()).toEqual([
			{
				playerIds: [205],
				ephemeral: true,
				notificationType: 22, // NotificationType.ModerationKick
				data: {
					ReportCategory: -1, // KickReportCategory.Moderator
					Duration: 0,
					GameSessionId: SESSION,
					IsHostKick: true,
					Message: 'You have been kicked from KickRoom.',
					PlayerIdReporter: 42,
					IsBan: false,
					IsVoiceModAutoban: false,
					IsWarning: false,
					VoteKickReason: '',
					TimeoutStartedAt: null,
				},
			},
		])
	})

	// The gate that stops a creator kicking a stranger out of somebody else's session by
	// naming their account id.
	test('a player who is not in that session is skipped in silence', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await seedInstance(SESSION)
		await seedInstance(OTHER_SESSION)
		await standIn(207, OTHER_SESSION)

		// 207 stands in another instance; 208 is offline entirely.
		const res = await kick({ GameSessionId: SESSION, PlayerIds: [207, 208] })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })
		expect(await isPresent(207)).toBe(true)
		expect(await frames()).toEqual([])
	})

	test('a room moderator may kick; a host, a stranger and no token may not', async () => {
		await seedInstance(SESSION)
		await standIn(209, SESSION)

		// 43 holds Moderator (20) on the room.
		expect((await kick({ GameSessionId: SESSION, PlayerIds: [209] }, '43')).status).toBe(200)
		expect(await inSession(209, SESSION)).toBe(false)

		await standIn(209, SESSION)
		// 44 is only a Host (10), and 99 holds nothing at all.
		for (const sub of ['44', '99']) {
			const res = await kick({ GameSessionId: SESSION, PlayerIds: [209] }, sub)
			expect(res.status, sub).toBe(403)
			expect(await res.json()).toEqual({ success: false, error: 'Forbidden' })
		}
		expect(await inSession(209, SESSION)).toBe(true)

		const anon = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/instantKick`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ GameSessionId: SESSION, PlayerIds: [209] }),
		})
		expect(anon.status).toBe(401)
	})

	// Otherwise a moderator could throw the room's own creator out of it.
	test('the room’s staff — and the caller — cannot be kicked', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await seedInstance(SESSION)
		await standIn(42, SESSION)
		await standIn(43, SESSION)

		// 43 (a moderator) names the creator, a fellow moderator and themselves.
		const res = await kick({ GameSessionId: SESSION, PlayerIds: [42, 43] }, '43')
		expect(res.status).toBe(200)
		expect(await inSession(42, SESSION)).toBe(true)
		expect(await inSession(43, SESSION)).toBe(true)
		expect(await frames()).toEqual([])
	})

	test('an unknown session 404s, and the body must name a session and players', async () => {
		await seedInstance(SESSION)
		const unknown = await kick({ GameSessionId: 999999, PlayerIds: [205] })
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({
			success: false,
			error: 'This game session does not exist!',
		})

		for (const [body, error] of [
			[{ PlayerIds: [205] }, 'GameSessionId is required'],
			[{ GameSessionId: 'nope', PlayerIds: [205] }, 'GameSessionId is required'],
			[{ GameSessionId: SESSION }, 'PlayerIds is required'],
			[{ GameSessionId: SESSION, PlayerIds: [] }, 'PlayerIds is required'],
			[{ GameSessionId: SESSION, PlayerIds: ['205'] }, 'PlayerIds is required'],
		] as Array<[unknown, string]>) {
			const res = await kick(body)
			expect(res.status, error).toBe(400)
			expect(await res.json()).toEqual({ success: false, error })
		}

		// A body that isn't JSON at all is the same shape, not a crash.
		const broken = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/instantKick`, {
			method: 'POST',
			headers: { ...(await bearer()), 'Content-Type': 'application/json' },
			body: 'not json',
		})
		expect(broken.status).toBe(400)
		expect(await broken.json()).toEqual({ success: false, error: 'Invalid request body' })
	})
})

describe('room mod kick', () => {
	// A session of KickRoom (room 4, owned by 42, co-owned by 45), a second session of the
	// same room, and a session of RecCenter (room 2, owned by 1) — somebody else's room.
	const SESSION = 1074859
	const SAME_ROOM_SESSION = 1074860
	const OTHER_ROOM_SESSION = 1074861

	const hub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')

	const seedInstance = async (
		roomInstanceId: number,
		roomId: number,
		maxCapacity = 0,
		isFull = false
	) =>
		env.DB.prepare('INSERT OR REPLACE INTO room_instance (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					roomInstanceId,
					ownerAccountId: 42,
					roomId,
					subRoomId: roomId,
					maxCapacity,
					isFull,
					gameVersion: GAME_VERSION,
					createdAt: new Date().toISOString(),
				})
			)
			.run()

	const standIn = async (accountId: number, roomInstanceId: number, roomId = 4) =>
		env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					accountId,
					roomInstance: { roomInstanceId, roomId },
					expiresAt: Math.floor(Date.now() / 1000) + PRESENCE_TTL_SECONDS,
				})
			)
			.run()

	// A kick no longer deletes presence — it moves the player into their own dorm — so
	// "kicked" is "no longer standing in that session", not "gone".
	const inSession = async (accountId: number, roomInstanceId: number) =>
		(await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM presence
				 WHERE account_id = ?1 AND json_extract(data, '$.roomInstance.roomInstanceId') = ?2`
		)
			.bind(accountId, roomInstanceId)
			.first<{ n: number }>())!.n === 1

	/** The instance a player's presence says they are standing in. */
	const presenceInstance = async (accountId: number) =>
		JSON.parse(
			(await env.DB.prepare('SELECT data FROM presence WHERE account_id = ?1')
				.bind(accountId)
				.first<{ data: string }>())!.data
		).roomInstance as { roomInstanceId: number; roomInstanceType: number; isPrivate: boolean }

	// The client's form body.
	const modKick = async (fields: Record<string, string>, sub = '42', roles?: string[]) =>
		exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/roomModKick`, {
			method: 'POST',
			headers: {
				...(await bearer(sub, roles)),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(fields).toString(),
		})

	const frames = async () =>
		(await (await hub().fetch('http://do/all')).json()) as Array<{
			playerIds?: number[]
			ephemeral?: boolean
			data: Record<string, unknown>
		}>

	test('the room’s owner kicks a player out of the session they are in, with a reason', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		// A full one-seat instance that 205 is filling.
		await seedInstance(SESSION, 4, 1, true)
		await standIn(205, SESSION)

		// The client's body, verbatim.
		const res = await modKick({ PlayerId: '205', GameSessionId: String(SESSION), Reason: 'test' })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// Out of the session and into their own dorm — not deleted.
		expect(await inSession(205, SESSION)).toBe(false)
		const kickedTo = await presenceInstance(205)
		expect(kickedTo.roomInstanceId).toBe(-2) // the offline dorm sentinel
		expect(kickedTo.roomInstanceType).toBe(2) // Dormroom
		const full = await env.DB.prepare('SELECT is_full AS f FROM room_instance WHERE id = ?1')
			.bind(SESSION)
			.first<{ f: number }>()
		expect(full!.f).toBe(0)

		expect(await frames()).toEqual([
			expect.objectContaining({
				playerIds: [205],
				ephemeral: true,
				data: expect.objectContaining({
					GameSessionId: SESSION,
					IsHostKick: true,
					IsBan: false,
					PlayerIdReporter: 42,
					Message: 'You have been kicked from KickRoom. Reason: test',
				}),
			}),
		])
	})

	// The whole reason for the presence check: authority over one room must never reach a
	// session somewhere else.
	test('a player who is not standing in that exact session is not kicked', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await seedInstance(SESSION, 4)
		await seedInstance(SAME_ROOM_SESSION, 4)
		await seedInstance(OTHER_ROOM_SESSION, 2)

		// In another instance of the SAME room, in a different room entirely, and offline.
		await standIn(206, SAME_ROOM_SESSION)
		await standIn(207, OTHER_ROOM_SESSION, 2)
		for (const playerId of ['206', '207', '208']) {
			const res = await modKick({ PlayerId: playerId, GameSessionId: String(SESSION) }, '42')
			expect(res.status, playerId).toBe(200)
			expect(await res.json(), playerId).toEqual({
				success: false,
				error: 'That player is not in this game session!',
			})
		}
		expect(await inSession(206, SAME_ROOM_SESSION)).toBe(true)
		expect(await inSession(207, OTHER_ROOM_SESSION)).toBe(true)

		// Naming the OTHER room's session instead doesn't help: 42 has no authority there.
		const cross = await modKick(
			{ PlayerId: '207', GameSessionId: String(OTHER_ROOM_SESSION) },
			'42'
		)
		expect(cross.status).toBe(403)
		expect(await inSession(207, OTHER_ROOM_SESSION)).toBe(true)
		expect(await frames()).toEqual([])
	})

	test('a co-owner or a staff role may kick; a room moderator, a host and a stranger may not', async () => {
		await seedInstance(SESSION, 4)

		// 45 co-owns the room.
		await standIn(209, SESSION)
		expect(
			await (await modKick({ PlayerId: '209', GameSessionId: String(SESSION) }, '45')).json()
		).toEqual({ success: true, error: '' })
		expect(await inSession(209, SESSION)).toBe(false)

		// 999 has no role on the room but carries the staff `moderator` role — and is not the
		// host, so the frame says so.
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await standIn(209, SESSION)
		const staff = await modKick({ PlayerId: '209', GameSessionId: String(SESSION) }, '999', [
			'gameClient',
			'moderator',
		])
		expect(await staff.json()).toEqual({ success: true, error: '' })
		expect(await inSession(209, SESSION)).toBe(false)
		expect((await frames())[0].data).toMatchObject({ IsHostKick: false, PlayerIdReporter: 999 })

		// 43 is the room's Moderator (20) — enough for instantKick, not for this. 44 is a Host,
		// 99 holds nothing.
		await standIn(209, SESSION)
		for (const sub of ['43', '44', '99']) {
			const res = await modKick({ PlayerId: '209', GameSessionId: String(SESSION) }, sub)
			expect(res.status, sub).toBe(403)
			expect(await res.json()).toEqual({ success: false, error: 'Forbidden' })
		}
		expect(await inSession(209, SESSION)).toBe(true)

		const anon = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v1/roomModKick`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: `PlayerId=209&GameSessionId=${SESSION}`,
		})
		expect(anon.status).toBe(401)
	})

	test('nobody kicks themselves or an owner of the room', async () => {
		await seedInstance(SESSION, 4)
		await standIn(42, SESSION)
		await standIn(45, SESSION)

		expect(
			await (await modKick({ PlayerId: '42', GameSessionId: String(SESSION) }, '42')).json()
		).toEqual({ success: false, error: 'You cannot kick yourself!' })
		// A co-owner cannot throw out the owner, and staff cannot throw out a co-owner.
		expect(
			await (await modKick({ PlayerId: '42', GameSessionId: String(SESSION) }, '45')).json()
		).toEqual({ success: false, error: 'You cannot kick an owner of this room!' })
		expect(
			await (
				await modKick({ PlayerId: '45', GameSessionId: String(SESSION) }, '999', ['moderator'])
			).json()
		).toEqual({ success: false, error: 'You cannot kick an owner of this room!' })
		expect(await inSession(42, SESSION)).toBe(true)
		expect(await inSession(45, SESSION)).toBe(true)
	})

	test('an unknown session 404s, and the body must name a session and a player', async () => {
		const unknown = await modKick({ PlayerId: '205', GameSessionId: '999999' })
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({
			success: false,
			error: 'This game session does not exist!',
		})

		for (const [fields, error] of [
			[{ PlayerId: '205' }, 'GameSessionId is required'],
			[{ PlayerId: '205', GameSessionId: 'nope' }, 'GameSessionId is required'],
			[{ GameSessionId: String(SESSION) }, 'PlayerId is required'],
		] as Array<[Record<string, string>, string]>) {
			const res = await modKick(fields)
			expect(res.status, error).toBe(400)
			expect(await res.json()).toEqual({ success: false, error })
		}
	})
})

describe('vote to kick', () => {
	// Two live sessions, so a vote called in one can be checked against a player in the
	// other. The gate is presence alone; `room_instance` is read only to name the room in a
	// carried vote's kick frame.
	const SESSION = 1014079
	const OTHER_SESSION = 1014080
	// The tally tests get sessions of their own: ballots are appended and never pruned, so
	// votes cast by the tests above would otherwise be counted into theirs.
	const TALLY_SESSION = 1014081
	const REVOTE_SESSION = 1014082
	const TIE_SESSION = 1014083

	// Every test calls votes as 42, and calling is throttled per caller — with the ballots of
	// the test before still there, each call after the first would be refused with a 429, or
	// land as an answer to a vote still open from earlier.
	beforeEach(async () => {
		await env.DB.prepare('DELETE FROM room_vote').run()
	})

	const hub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')

	const standIn = async (accountId: number, roomInstanceId: number) =>
		env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					accountId,
					roomInstance: { roomInstanceId, roomId: 4 },
					statusVisibility: 0,
					deviceClass: 0,
					vrMovementMode: 0,
					platform: 0,
					appVersion: GAME_VERSION,
					expiresAt: Math.floor(Date.now() / 1000) + PRESENCE_TTL_SECONDS,
				})
			)
			.run()

	const isPresent = async (accountId: number) =>
		(await env.DB.prepare(
			"SELECT COUNT(*) AS n FROM presence WHERE json_extract(data, '$.accountId') = ?1"
		)
			.bind(accountId)
			.first<{ n: number }>())!.n === 1

	// A carried vote moves the player into their own dorm rather than deleting their presence,
	// so "kicked" is "no longer standing in that session".
	const inSession = async (accountId: number, roomInstanceId: number) =>
		(await env.DB.prepare(
			`SELECT COUNT(*) AS n FROM presence
				 WHERE json_extract(data, '$.accountId') = ?1
					 AND json_extract(data, '$.roomInstance.roomInstanceId') = ?2`
		)
			.bind(accountId, roomInstanceId)
			.first<{ n: number }>())!.n === 1

	/** Every ballot cast against one player in one session, oldest first. */
	const ballots = async (gameSessionId: number, playerId: number) =>
		(
			await env.DB.prepare(
				'SELECT * FROM room_vote WHERE game_session_id = ?1 AND player_id = ?2 ORDER BY id'
			)
				.bind(gameSessionId, playerId)
				.all<{
					voter_id: number
					response: number
					player_id: number
					voted_at: string
					init: number
				}>()
		).results

	// The body the client posts: `PlayerId=205&Response=True&Reason=…&GameSessionId=…`.
	const vote = async (fields: Record<string, string>, sub = '42') =>
		exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v3/voteToKick`, {
			method: 'POST',
			headers: { ...(await bearer(sub)), 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(fields),
		})

	const frames = async () =>
		(await (await hub().fetch('http://do/all')).json()) as Array<{
			playerId?: number
			ephemeral?: boolean
			notificationType: number
			data: Record<string, unknown>
		}>

	const FIELDS = {
		PlayerId: '205',
		Response: 'True',
		Reason: 'Inactive in games (AFK)',
		GameSessionId: String(SESSION),
	}

	test('the vote goes to everyone in the session except the caller', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		// 42 calls the vote, 205 is voted on, 206 is a bystander; 207 stands elsewhere.
		await standIn(42, SESSION)
		await standIn(205, SESSION)
		await standIn(206, SESSION)
		await standIn(207, OTHER_SESSION)

		const res = await vote(FIELDS)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// One frame each for 205 and 206 — the player voted on gets it too (the vote is
		// called in front of them), the caller does not, and 207 is in another session.
		//
		// `FromPlayerId` is the player being VOTED ON (205), NOT the caller (42): the client
		// raises its prompt about whoever that names, so the caller there asks the room to kick
		// the wrong player. `Data` is the REASON as plain text — it is what the prompt shows,
		// and it used to be a JSON blob of the ids, which players saw printed on the prompt. It
		// is still a string on the wire: an object fails the client's decoder
		// (`expected:'String Begin Token', actual:'{'`) and takes the whole notification with it.
		const message = {
			ephemeral: true,
			notificationType: 2, // NotificationType.MessageReceived
			data: {
				FromPlayerId: 205,
				Type: MessageType.VoteToKick,
				Data: 'Inactive in games (AFK)',
			},
		}
		const sent = await frames()
		expect(sent).toHaveLength(2)
		expect(sent).toContainEqual({
			...message,
			playerId: 205,
			data: { ...message.data, ToPlayerId: 205 },
		})
		expect(sent).toContainEqual({
			...message,
			playerId: 206,
			data: { ...message.data, ToPlayerId: 206 },
		})
	})

	test('a vote with no reason still goes out, with an empty Data', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await standIn(42, SESSION)
		await standIn(205, SESSION)
		await standIn(206, SESSION)

		const { Reason: _reason, ...noReason } = FIELDS
		expect((await vote(noReason)).status).toBe(200)
		const sent = await frames()
		expect(sent).toHaveLength(2)
		expect(sent.every((f) => f.data.Data === '')).toBe(true)
		// Still about the player voted on, reason or no reason.
		expect(sent.every((f) => f.data.FromPlayerId === 205)).toBe(true)
	})

	// A vote is recorded whether or not it carries — the row is the record of who asked.
	test('the caller’s ballot is recorded', async () => {
		await standIn(42, SESSION)
		await standIn(205, SESSION)
		await standIn(206, SESSION)
		const before = await ballots(SESSION, 205)

		expect((await vote(FIELDS)).status).toBe(200)
		const after = await ballots(SESSION, 205)
		expect(after).toHaveLength(before.length + 1)
		expect(after.at(-1)).toMatchObject({ voter_id: 42, response: 1, player_id: 205 })
		expect(typeof after.at(-1)!.voted_at).toBe('string')

		// `Response=False` is recorded as a no rather than dropped.
		expect((await vote({ ...FIELDS, Response: 'False' }, '206')).status).toBe(200)
		expect((await ballots(SESSION, 205)).at(-1)).toMatchObject({ voter_id: 206, response: 0 })
	})

	// The point of the tally: enough of the room says yes and the player goes, without any
	// moderator being involved.
	test('a majority of the room carries the vote and kicks the player', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		// Three in the session: 42 calls it on 210, 211 is the other voter.
		for (const id of [42, 210, 211]) await standIn(id, TALLY_SESSION)
		const fields = { ...FIELDS, PlayerId: '210', GameSessionId: String(TALLY_SESSION) }

		// One yes of three is not a majority — the room is asked instead.
		expect((await vote(fields)).status).toBe(200)
		expect(await inSession(210, TALLY_SESSION)).toBe(true)
		expect((await frames()).every((f) => f.notificationType === 2)).toBe(true)

		// The second yes carries it: 2 of 3 is strictly more than half.
		await hub().fetch('http://do/all', { method: 'DELETE' })
		expect((await vote(fields, '211')).status).toBe(200)

		// Kicked exactly as a staff kick does it — out of the session and into their own dorm,
		// their presence rewritten rather than deleted...
		expect(await inSession(210, TALLY_SESSION)).toBe(false)
		expect(await isPresent(210)).toBe(true)
		expect(await inSession(210, -2)).toBe(true) // the offline dorm sentinel
		// ...and ONE ephemeral ModerationKick, no vote prompt: the question is answered.
		const sent = await frames()
		expect(sent).toHaveLength(1)
		expect(sent[0]).toMatchObject({
			playerIds: [210],
			ephemeral: true,
			notificationType: 22, // NotificationType.ModerationKick
			data: {
				ReportCategory: 10, // KickReportCategory.VoteKick — the ROOM removed them
				IsHostKick: false,
				IsBan: false, // nothing stops them coming back
				Duration: 0,
				GameSessionId: TALLY_SESSION,
				PlayerIdReporter: 211, // whose ballot carried it
				VoteKickReason: 'Inactive in games (AFK)',
			},
		})
	})

	// Otherwise one player could carry a vote alone by posting it repeatedly.
	test('re-posting a vote cannot carry it, and a voter may change their mind', async () => {
		for (const id of [42, 212, 213]) await standIn(id, REVOTE_SESSION)
		const fields = { ...FIELDS, PlayerId: '212', GameSessionId: String(REVOTE_SESSION) }

		// Three yes votes from one voter is still one voter.
		for (let i = 0; i < 3; i++) expect((await vote(fields)).status).toBe(200)
		expect(await ballots(REVOTE_SESSION, 212)).toHaveLength(3)
		expect(await inSession(212, REVOTE_SESSION)).toBe(true)

		// 213 says yes — 2 of 3 — and it carries.
		expect((await vote(fields, '213')).status).toBe(200)
		expect(await inSession(212, REVOTE_SESSION)).toBe(false)
	})

	test('a tie is not a majority', async () => {
		// Four in the session, so two yes votes are exactly half.
		for (const id of [42, 214, 215, 216]) await standIn(id, TIE_SESSION)
		const fields = { ...FIELDS, PlayerId: '214', GameSessionId: String(TIE_SESSION) }

		expect((await vote(fields)).status).toBe(200)
		expect((await vote(fields, '215')).status).toBe(200)
		expect(await inSession(214, TIE_SESSION)).toBe(true)

		// The third yes is more than half, and carries.
		expect((await vote(fields, '216')).status).toBe(200)
		expect(await inSession(214, TIE_SESSION)).toBe(false)
	})

	test('both players have to be standing in the session', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await standIn(42, OTHER_SESSION)
		await standIn(205, SESSION)

		// The caller is somewhere else — a vote can't be called into a session you're not in.
		const away = await vote(FIELDS)
		expect(away.status).toBe(403)
		expect(await away.json()).toEqual({
			success: false,
			error: 'You are not in that game session!',
		})

		// And with the caller present, the player voted on has to be there too — offline,
		// or standing elsewhere, both refuse.
		await standIn(42, SESSION)
		await standIn(205, OTHER_SESSION)
		const elsewhere = await vote(FIELDS)
		expect(elsewhere.status).toBe(403)
		expect(await elsewhere.json()).toEqual({
			success: false,
			error: 'That player is not in that game session!',
		})
		expect((await vote({ ...FIELDS, PlayerId: '208' })).status).toBe(403)

		// Nothing was put to the room on any of those.
		expect(await frames()).toEqual([])
	})

	test('the body must name a player and a session, and the call needs a token', async () => {
		await standIn(42, SESSION)
		await standIn(205, SESSION)

		for (const [fields, error] of [
			[{ Response: 'True', GameSessionId: String(SESSION) }, 'PlayerId is required'],
			[{ PlayerId: 'nope', GameSessionId: String(SESSION) }, 'PlayerId is required'],
			[{ PlayerId: '205', Response: 'True' }, 'GameSessionId is required'],
			[{ PlayerId: '205', GameSessionId: 'nope' }, 'GameSessionId is required'],
		] as Array<[Record<string, string>, string]>) {
			const res = await vote(fields)
			expect(res.status, error).toBe(400)
			expect(await res.json()).toEqual({ success: false, error })
		}

		const anon = await exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v3/voteToKick`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams(FIELDS),
		})
		expect(anon.status).toBe(401)
	})

	// A vote called with nobody else there is a no-op rather than an error: the caller and
	// the player voted on are both here, so the gate passes, and there is simply no room
	// to put it to.
	test('a session holding only the two of them sends nothing', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await standIn(42, SESSION)
		await standIn(205, SESSION)
		await env.DB.prepare('DELETE FROM presence WHERE account_id NOT IN (42, 205)').run()

		const res = await vote(FIELDS)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })
		// 205 is still in the session, so they still hear it — only the caller is dropped.
		expect((await frames()).map((f) => f.playerId)).toEqual([205])
	})

	// The client posts the call and every answer alike; only the call raises the prompt.
	test('the first ballot calls the vote, and answers to it put nothing to the room', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		for (const id of [42, 205, 206, 207, 208]) await standIn(id, SESSION)

		expect((await vote(FIELDS)).status).toBe(200)
		expect(await frames()).toHaveLength(4)

		await hub().fetch('http://do/all', { method: 'DELETE' })
		expect((await vote({ ...FIELDS, Response: 'False' }, '206')).status).toBe(200)
		expect((await vote(FIELDS, '207')).status).toBe(200)
		expect(await frames()).toEqual([])

		expect((await ballots(SESSION, 205)).map((b) => [b.voter_id, b.init])).toEqual([
			[42, 1],
			[206, 0],
			[207, 0],
		])
	})

	test('a player may not call vote after vote', async () => {
		for (const id of [42, 205, 206, 207, 208]) await standIn(id, SESSION)

		expect((await vote(FIELDS)).status).toBe(200)
		// Another vote, on another player — still a CALL, so still refused.
		const again = await vote({ ...FIELDS, PlayerId: '206' })
		expect(again.status).toBe(429)
		expect(await again.json()).toEqual({
			success: false,
			error: 'You are calling votes too quickly!',
		})
		// Answering someone else's vote is never throttled...
		expect((await vote({ ...FIELDS, PlayerId: '206' }, '207')).status).toBe(200)
		expect((await vote({ ...FIELDS, PlayerId: '206' })).status).toBe(200)
		// ...and neither is re-voting in their own.
		expect((await vote(FIELDS)).status).toBe(200)

		// Once the cooldown has passed, they may call again.
		await env.DB.prepare(
			"UPDATE room_vote SET voted_at = '2000-01-01T00:00:00.000Z' WHERE voter_id = 42 AND init = 1"
		).run()
		expect((await vote({ ...FIELDS, PlayerId: '208' })).status).toBe(200)
	})

	test('a "no" cannot call a vote', async () => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		await standIn(42, SESSION)
		await standIn(205, SESSION)
		await standIn(206, SESSION)

		const res = await vote({ ...FIELDS, Response: 'False' })
		expect(res.status).toBe(409)
		expect(await res.json()).toEqual({ success: false, error: 'There is no vote in progress!' })
		expect(await ballots(SESSION, 205)).toEqual([])
		expect(await frames()).toEqual([])
	})

	// Otherwise yes ballots from a vote that failed would carry the next one on the same player.
	test('an expired vote’s ballots do not count toward the next', async () => {
		for (const id of [42, 217, 218, 219]) await standIn(id, TALLY_SESSION)
		const fields = { ...FIELDS, PlayerId: '217', GameSessionId: String(TALLY_SESSION) }

		// 42 calls it: one yes of four. Then the vote expires.
		expect((await vote(fields)).status).toBe(200)
		await env.DB.prepare("UPDATE room_vote SET voted_at = '2000-01-01T00:00:00.000Z'").run()

		// 218 calls a fresh one — counting 42's old yes, that would be two of four... and 219's
		// yes would make three and carry it. Without it, 219 makes two of four: a tie.
		expect((await vote(fields, '218')).status).toBe(200)
		expect((await vote(fields, '219')).status).toBe(200)
		expect(await inSession(217, TALLY_SESSION)).toBe(true)
		expect((await ballots(TALLY_SESSION, 217)).map((b) => b.init)).toEqual([1, 1, 0])
	})
})

describe('player reports', () => {
	const submit = async (fields: Record<string, string>, headers?: Record<string, string>) =>
		exports.default.fetch(`${ORIGIN}/api/PlayerReporting/v3/create`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
			body: new URLSearchParams(fields),
		})

	test('POST /api/PlayerReporting/v3/create records the report', async () => {
		const res = await submit(
			{
				PlayerIdReported: '205',
				ReportCategory: '100',
				Details: 'ya know',
				HeightReporter: '1.64',
				HeightReported: '1.65',
				RoomId: '58',
				RoomInstanceType: 'Public',
			},
			await bearer()
		)
		expect(res.status).toBe(200)
		// `error` is an empty string, not null — the real service's envelope. `value` is the
		// stored row, which the website's moderation panel opens the ban dialog on.
		const body = (await res.json()) as { success: boolean; error: string; value: { id: number } }
		expect(body).toMatchObject({ success: true, error: '' })

		const [row] = await getReportsAgainst(env.DB, 205)
		expect(body.value).toEqual(row)
		expect(row).toMatchObject({
			// The reporter is the token's subject, not a body field.
			reporter_player_id: 42,
			reported_player_id: 205,
			report_category: 100,
			details: 'ya know',
			height_reporter: 1.64,
			height_reported: 1.65,
			room_id: 58,
			room_instance_type: 'Public',
		})
		expect(row?.created_at).toBeTruthy()
	})

	// Everything but the reported player is optional — a report raised outside a room
	// carries no RoomId, and 0 means "no room" rather than room zero.
	test('POST /api/PlayerReporting/v3/create stores absent fields as null', async () => {
		const res = await submit({ PlayerIdReported: '206', RoomId: '0' }, await bearer())
		expect(res.status).toBe(200)

		const [row] = await getReportsAgainst(env.DB, 206)
		expect(row).toMatchObject({
			reporter_player_id: 42,
			reported_player_id: 206,
			report_category: 0,
			details: null,
			height_reporter: null,
			height_reported: null,
			room_id: null,
			room_instance_type: null,
		})
	})

	// Append-only: a second report against the same player is a second row.
	test('POST /api/PlayerReporting/v3/create appends rather than dedupes', async () => {
		await submit({ PlayerIdReported: '207', Details: 'first' }, await bearer())
		await submit({ PlayerIdReported: '207', Details: 'second' }, await bearer())
		const rows = await getReportsAgainst(env.DB, 207)
		expect(rows).toHaveLength(2)
		// Newest first.
		expect(rows.map((r) => r.details)).toEqual(['second', 'first'])
	})

	test('POST /api/PlayerReporting/v3/create 401s without a bearer token', async () => {
		const res = await submit({ PlayerIdReported: '205' })
		expect(res.status).toBe(401)
	})

	test('POST /api/PlayerReporting/v3/create 400s without a reported player', async () => {
		const res = await submit({ Details: 'ya know' }, await bearer())
		expect(res.status).toBe(400)
		// Same envelope as the success branch — the client parses only one shape.
		expect(await res.json()).toEqual({ success: false, error: 'PlayerIdReported is required' })
	})

	// A report is filed unbanned; a moderator converting it into a ban is what the
	// `banned` / `ban_expires` columns are for. `match` and `auth` read exactly this.
	test('a report is filed unbanned', async () => {
		await submit({ PlayerIdReported: '210' }, await bearer())
		const [row] = await getReportsAgainst(env.DB, 210)
		expect(row).toMatchObject({ banned: 0, ban_expires: null })
		expect(await isPlayerBanned(env.DB, 210)).toBe(false)
	})

	test('banFromReport bans the reported player, permanently by default', async () => {
		await submit({ PlayerIdReported: '211', Details: 'the evidence' }, await bearer())
		const [row] = await getReportsAgainst(env.DB, 211)

		const banned = await banFromReport(env.DB, row!.id)
		expect(banned).toMatchObject({ banned: 1, ban_expires: null })
		// The report the ban was made from is still attached to it — the point of
		// banning on the row rather than in a table of its own.
		expect(banned?.details).toBe('the evidence')
		expect(await isPlayerBanned(env.DB, 211)).toBe(true)
		// It bans the REPORTED player, not the reporter who filed it.
		expect(await isPlayerBanned(env.DB, 42)).toBe(false)
	})

	// A timed ban lifts itself: nothing clears the flag, the expiry just passes.
	test('a ban with a past expiry is no longer in force', async () => {
		await submit({ PlayerIdReported: '212' }, await bearer())
		const [row] = await getReportsAgainst(env.DB, 212)
		await banFromReport(env.DB, row!.id, { banExpires: '2020-01-01T00:00:00.000Z' })

		expect(await isPlayerBanned(env.DB, 212)).toBe(false)
		// Still on the row, as the record that it happened.
		expect((await getReportsAgainst(env.DB, 212))[0]).toMatchObject({ banned: 1 })
		// And in force while it lasted.
		expect(await isPlayerBanned(env.DB, 212, new Date('2019-06-01T00:00:00.000Z'))).toBe(true)
	})

	test('a ban with a future expiry is in force', async () => {
		await submit({ PlayerIdReported: '213' }, await bearer())
		const [row] = await getReportsAgainst(env.DB, 213)
		const expires = new Date(Date.now() + 86_400_000).toISOString()
		await banFromReport(env.DB, row!.id, { banExpires: expires })

		expect(await isPlayerBanned(env.DB, 213)).toBe(true)
		expect((await getActiveBan(env.DB, 213))?.ban_expires).toBe(expires)
	})

	// Two bans in force: the longest-lasting one is the one reported, so a fresh short
	// ban can't shorten a standing permanent one.
	test('getActiveBan prefers the permanent ban', async () => {
		await submit({ PlayerIdReported: '214', Details: 'timed' }, await bearer())
		await submit({ PlayerIdReported: '214', Details: 'permanent' }, await bearer())
		const rows = await getReportsAgainst(env.DB, 214)
		const timed = rows.find((r) => r.details === 'timed')!
		const permanent = rows.find((r) => r.details === 'permanent')!
		await banFromReport(env.DB, timed.id, {
			banExpires: new Date(Date.now() + 3_600_000).toISOString(),
		})
		await banFromReport(env.DB, permanent.id)

		expect(await getActiveBan(env.DB, 214)).toMatchObject({ details: 'permanent' })
	})

	test('banFromReport with banned:false lifts the ban and clears the expiry', async () => {
		await submit({ PlayerIdReported: '215' }, await bearer())
		const [row] = await getReportsAgainst(env.DB, 215)
		await banFromReport(env.DB, row!.id, { banExpires: '2999-01-01T00:00:00.000Z' })
		expect(await isPlayerBanned(env.DB, 215)).toBe(true)

		const lifted = await banFromReport(env.DB, row!.id, { banned: false })
		expect(lifted).toMatchObject({ banned: 0, ban_expires: null })
		expect(await isPlayerBanned(env.DB, 215)).toBe(false)
	})

	// No such report — the caller can tell that from having banned nobody.
	test('banFromReport returns null for an unknown report', async () => {
		expect(await banFromReport(env.DB, 999_999)).toBeNull()
	})

	// The audit trail 0020 added: who handed the ban down, and when. `banned_at` is not
	// bookkeeping — it is what the client's block screen counts the ban from (see
	// `banBlockDetails`), which is why a lift has to clear it along with the flag.
	test('banFromReport records the acting moderator and the instant it landed', async () => {
		await submit({ PlayerIdReported: '216' }, await bearer())
		const [row] = await getReportsAgainst(env.DB, 216)
		// An unactioned report carries neither.
		expect(row).toMatchObject({ banned_by_player_id: null, banned_at: null })

		const before = Date.now()
		const banned = await banFromReport(env.DB, row!.id, { bannedBy: 9001 })
		expect(banned!.banned_by_player_id).toBe(9001)
		expect(Date.parse(banned!.banned_at!)).toBeGreaterThanOrEqual(before)
		// Stamped by the write, so it is the ban's own time rather than the report's.
		expect(banned!.banned_at).not.toBe(row!.created_at)

		// A lift clears all four together. Leaving `banned_at` behind on an unbanned row
		// would read as a ban to anything checking the timestamp.
		const lifted = await banFromReport(env.DB, row!.id, { banned: false })
		expect(lifted).toMatchObject({
			banned: 0,
			ban_expires: null,
			banned_by_player_id: null,
			banned_at: null,
		})
	})

	// The moderation READS — searchReports / getTopReported / getBansInForce. No endpoint
	// on this worker calls them: they back the staff panel `www` serves (`/api/staff/*`),
	// which imports them, because the panel is a recflare addition with no counterpart in
	// the real service while the SQL belongs with the table. Tested here, where the table
	// and its migrations live.
	describe('moderation reads', () => {
		test('searchReports filters, orders newest-first and counts the full match', async () => {
			const target = 3300
			await createReport(env.DB, {
				reporterPlayerId: 3301,
				reportedPlayerId: target,
				reportCategory: 101,
				details: 'one',
			})
			await createReport(env.DB, {
				reporterPlayerId: 3302,
				reportedPlayerId: target,
				reportCategory: 102,
				details: 'two',
			})
			await createReport(env.DB, { reporterPlayerId: 3301, reportedPlayerId: 3399 })

			const byPlayer = await searchReports(env.DB, { reportedPlayerId: target })
			expect(byPlayer.total).toBe(2)
			// `ORDER BY id DESC` — the id is AUTOINCREMENT, so it is already chronological
			// and is the primary key, where `created_at` is unindexed.
			expect(byPlayer.reports.map((r) => r.details)).toEqual(['two', 'one'])

			expect((await searchReports(env.DB, { reporterPlayerId: 3302 })).total).toBe(1)
			expect(
				(await searchReports(env.DB, { reportedPlayerId: target, reportCategory: 101 })).total
			).toBe(1)

			// `take` pages the ROWS; `total` stays the unpaged count of the same predicate, so
			// a pager can say "3–4 of 9" without asking twice.
			const page = await searchReports(env.DB, { reportedPlayerId: target }, { take: 1 })
			expect(page.reports).toHaveLength(1)
			expect(page.total).toBe(2)
		})

		test('searchReports filters on the ban FLAG, expired bans included', async () => {
			const report = await createReport(env.DB, {
				reporterPlayerId: 3311,
				reportedPlayerId: 3310,
			})
			// Banned, and the ban has since run out — so it is not in force, but it IS a
			// report that was actioned, which is what a moderator reviewing their own work
			// is looking for.
			await banFromReport(env.DB, report.id, { banExpires: '2020-01-01T00:00:00.000Z' })

			expect((await searchReports(env.DB, { reportedPlayerId: 3310, banned: true })).total).toBe(1)
			expect((await searchReports(env.DB, { reportedPlayerId: 3310, banned: false })).total).toBe(0)
			// An omitted filter is BOTH, not false.
			expect((await searchReports(env.DB, { reportedPlayerId: 3310 })).total).toBe(1)
		})

		test('searchReports windows on created_at, with an exclusive upper bound', async () => {
			const report = await createReport(env.DB, {
				reporterPlayerId: 3321,
				reportedPlayerId: 3320,
			})
			const filed = '2024-06-15T12:00:00.000Z'
			await env.DB.prepare('UPDATE report SET created_at = ?2 WHERE id = ?1')
				.bind(report.id, filed)
				.run()

			const inWindow = await searchReports(env.DB, {
				reportedPlayerId: 3320,
				from: '2024-06-01T00:00:00.000Z',
				to: '2024-07-01T00:00:00.000Z',
			})
			expect(inWindow.total).toBe(1)

			// `from` is inclusive, `to` exclusive — which is what makes day-boundary windows
			// composable rather than double-counting the row on the seam.
			expect((await searchReports(env.DB, { reportedPlayerId: 3320, from: filed })).total).toBe(1)
			expect((await searchReports(env.DB, { reportedPlayerId: 3320, to: filed })).total).toBe(0)
		})

		test('getTopReported ranks distinct reporters ahead of raw count', async () => {
			// Four reports from one person, against one player…
			for (let i = 0; i < 4; i++) {
				await createReport(env.DB, { reporterPlayerId: 3331, reportedPlayerId: 3330 })
			}
			// …and three reports from three different people, against another.
			for (const reporter of [3341, 3342, 3343]) {
				await createReport(env.DB, { reporterPlayerId: reporter, reportedPlayerId: 3340 })
			}

			const rows = await getTopReported(env.DB, { minReports: 3 })
			const feud = rows.find((r) => r.playerId === 3330)
			const real = rows.find((r) => r.playerId === 3340)
			expect(feud).toMatchObject({ reports: 4, distinctReporters: 1 })
			expect(real).toMatchObject({ reports: 3, distinctReporters: 3 })
			// Fewer reports, but from more people — so ahead. One player filing twenty
			// reports about someone they are feuding with must not top the queue.
			expect(rows.indexOf(real!)).toBeLessThan(rows.indexOf(feud!))
		})

		test('getTopReported windows, thresholds, and flags a ban in force', async () => {
			for (const reporter of [3351, 3352, 3353]) {
				await createReport(env.DB, { reporterPlayerId: reporter, reportedPlayerId: 3350 })
			}
			// Backdate them all a year, so only an all-time read sees them. The default
			// window is 30 days precisely so the queue is who is a problem NOW — an account
			// that collected reports last year and stopped would otherwise sit at the top
			// forever.
			await env.DB.prepare('UPDATE report SET created_at = ?1 WHERE reported_player_id = 3350')
				.bind(new Date(Date.now() - 365 * 86_400_000).toISOString())
				.run()

			expect(
				(await getTopReported(env.DB, { minReports: 1 })).map((r) => r.playerId)
			).not.toContain(3350)
			const allTime = await getTopReported(env.DB, { sinceDays: null, minReports: 1 })
			expect(allTime.map((r) => r.playerId)).toContain(3350)
			expect(allTime.find((r) => r.playerId === 3350)?.bannedNow).toBe(false)

			// A ban in force is decided in the same statement, so the queue can skip the
			// ones already dealt with.
			const [row] = await getReportsAgainst(env.DB, 3350)
			await banFromReport(env.DB, row!.id)
			const banned = await getTopReported(env.DB, { sinceDays: null, minReports: 1 })
			expect(banned.find((r) => r.playerId === 3350)?.bannedNow).toBe(true)
		})

		// The standing-bans list exists to catch MISTAKES, so it is ordered by when the ban
		// landed: the one most likely to be wrong is the one just handed down. Ordering by
		// severity instead would bury a fresh one-day ban under every permanent ban ever
		// issued.
		test('getBansInForce puts the most recently handed-down ban first', async () => {
			const first = await createReport(env.DB, { reporterPlayerId: 3371, reportedPlayerId: 3370 })
			const second = await createReport(env.DB, { reporterPlayerId: 3373, reportedPlayerId: 3372 })
			const third = await createReport(env.DB, { reporterPlayerId: 3375, reportedPlayerId: 3374 })

			// Handed down oldest-first, and deliberately mixed in severity: the permanent one
			// is banned FIRST, so an order by "longest lasting" would float it to the top.
			await banFromReport(env.DB, first.id)
			await env.DB.prepare('UPDATE report SET banned_at = ?2 WHERE id = ?1')
				.bind(first.id, '2024-01-01T00:00:00.000Z')
				.run()
			await banFromReport(env.DB, second.id, { banExpires: '2999-01-01T00:00:00.000Z' })
			await env.DB.prepare('UPDATE report SET banned_at = ?2 WHERE id = ?1')
				.bind(second.id, '2024-06-01T00:00:00.000Z')
				.run()
			await banFromReport(env.DB, third.id, { banExpires: '2999-01-01T00:00:00.000Z' })
			await env.DB.prepare('UPDATE report SET banned_at = ?2 WHERE id = ?1')
				.bind(third.id, '2025-01-01T00:00:00.000Z')
				.run()

			const ordered = (await getBansInForce(env.DB))
				.map((b) => b.id)
				.filter((id) => [first.id, second.id, third.id].includes(id))
			expect(ordered).toEqual([third.id, second.id, first.id])
		})

		// A ban set before 0020 added `banned_at` has only its report's date to sort by —
		// the same fallback the block screen uses. Without the coalesce every such row would
		// sort as NULL: all at one end, in no order at all.
		test('getBansInForce falls back to created_at for a ban with no banned_at', async () => {
			const old = await createReport(env.DB, { reporterPlayerId: 3381, reportedPlayerId: 3380 })
			const recent = await createReport(env.DB, { reporterPlayerId: 3383, reportedPlayerId: 3382 })
			// The pre-migration shape: banned, with no record of when.
			await env.DB.prepare(
				'UPDATE report SET banned = 1, banned_at = NULL, created_at = ?2 WHERE id = ?1'
			)
				.bind(old.id, '2023-01-01T00:00:00.000Z')
				.run()
			await banFromReport(env.DB, recent.id)

			const ordered = (await getBansInForce(env.DB))
				.map((b) => b.id)
				.filter((id) => [old.id, recent.id].includes(id))
			// The undated one sorts by its report's date, so it lands behind today's ban
			// rather than at an arbitrary end of the list.
			expect(ordered).toEqual([recent.id, old.id])
		})

		test('getBansInForce lists in-force bans only, and getReportById reads one row', async () => {
			const permanent = await createReport(env.DB, {
				reporterPlayerId: 3361,
				reportedPlayerId: 3360,
			})
			const expired = await createReport(env.DB, {
				reporterPlayerId: 3363,
				reportedPlayerId: 3362,
			})
			await banFromReport(env.DB, permanent.id, { bannedBy: 9002 })
			await banFromReport(env.DB, expired.id, { banExpires: '2020-01-01T00:00:00.000Z' })

			const ids = (await getBansInForce(env.DB)).map((b) => b.id)
			expect(ids).toContain(permanent.id)
			// A ban that has served its time is not in force, though the row stays as the
			// record that it happened — the same rule `getActiveBan` applies.
			expect(ids).not.toContain(expired.id)

			const one = await getReportById(env.DB, permanent.id)
			expect(one).toMatchObject({ id: permanent.id, banned: 1, banned_by_player_id: 9002 })
			expect(await getReportById(env.DB, 999_999)).toBeNull()
		})
	})

	// What the banned player is TOLD. The block screen reads this; it's the same row
	// matchmake and login refuse on, described rather than merely enforced.
	describe('moderationBlockDetails', () => {
		// All sixteen keys the 2025 client's decoder names, every one at its "none" value.
		const NOT_BLOCKED = {
			ReportCategory: -1,
			Duration: 0,
			GameSessionId: 0,
			IsHostKick: false,
			Message: null,
			PlayerIdReporter: null,
			IsBan: false,
			IsVoiceModAutoban: false,
			IsDeviceBan: false,
			IsWarning: false,
			VoteKickReason: null,
			TimeoutStartedAt: null,
			AssociatedAccountUsername: null,
			ShowCreatorCodeOfConduct: false,
			TopMessageOverride: null,
			BottomMessageOverride: null,
		}
		const details = async (method: string, sub: string) => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/PlayerReporting/v1/moderationBlockDetails`,
				{ method, headers: await bearer(sub) }
			)
			expect(res.status).toBe(200)
			return res.json()
		}

		// The client POSTs this with no body, despite it being a pure read; the route
		// answers GET as well, and both methods serve the same body.
		test.each(['GET', 'POST'])(
			'%s reports "not blocked" for an unbanned player',
			async (method) => {
				// A report against them that nobody acted on is not a block.
				await submit({ PlayerIdReported: '220' }, await bearer())
				// ReportCategory -1 = Unknown (0 is a real category). Message is null, not the
				// reference stub's empty string — the client tells "no message" from a blank one.
				expect(await details(method, '220')).toEqual(NOT_BLOCKED)
			}
		)

		test('401s without a bearer token', async () => {
			const res = await exports.default.fetch(
				`${ORIGIN}/api/PlayerReporting/v1/moderationBlockDetails`
			)
			expect(res.status).toBe(401)
		})

		// `Duration` is the seconds LEFT — the client counts it down from receipt. A permanent
		// ban runs for the largest span the int holds, and `TimeoutStartedAt` stays null: the
		// client does not pair it with `Duration` for a ban.
		test('describes a permanent ban', async () => {
			await submit(
				{ PlayerIdReported: '221', ReportCategory: '102', Details: 'slurs' },
				await bearer()
			)
			const [row] = await getReportsAgainst(env.DB, 221)
			await banFromReport(env.DB, row!.id)

			expect(await details('POST', '221')).toEqual({
				...NOT_BLOCKED,
				ReportCategory: 102,
				Duration: 2_147_483_647,
				IsBan: true,
				// A fixed message — the report's `details` are the reporter's words, and
				// the reporter is not shown to the player they reported (PlayerIdReporter
				// stays null).
				Message: 'Rule violation',
			})
		})

		// A fresh timed ban: the seconds left are (within the write's latency) the whole ban.
		test('describes a timed ban as the seconds left as of the request', async () => {
			await submit({ PlayerIdReported: '222', ReportCategory: '103' }, await bearer())
			const [row] = await getReportsAgainst(env.DB, 222)
			const banExpires = new Date(Date.now() + 3600 * 1000)
			await banFromReport(env.DB, row!.id, { banExpires: banExpires.toISOString() })

			// `Duration` is asserted as a range below, so it is left out of the object match
			// — NOT_BLOCKED carries a 0 for it, which would win over the real value.
			const { Duration: _duration, ...unblocked } = NOT_BLOCKED
			const body = (await details('GET', '222')) as Record<string, unknown>
			expect(body).toMatchObject({
				...unblocked,
				ReportCategory: 103,
				IsBan: true,
				Message: 'Rule violation',
				TimeoutStartedAt: null,
			})
			// Within a second of the hour: however long the write took has already elapsed.
			expect(body.Duration).toBeGreaterThan(3595)
			expect(body.Duration).toBeLessThanOrEqual(3600)
		})

		// The case the bug lived in: a player signing in AFTER the ban was handed down. The
		// client counts `Duration` down from the moment it receives it, so it must be what is
		// left NOW — not the ban's full span from `banned_at`, which read as the whole ban
		// still to run at every sign-in (and only looked right in the mid-session kick frame,
		// sent at the instant the span and the remainder are the same).
		test('counts down: a ban handed down a day ago has a day less to run', async () => {
			await submit({ PlayerIdReported: '224', ReportCategory: '102' }, await bearer())
			const [row] = await getReportsAgainst(env.DB, 224)
			// A seven-day ban handed down yesterday: six days left.
			const banned = await banFromReport(env.DB, row!.id, {
				banExpires: new Date(Date.now() + 6 * 86_400_000).toISOString(),
			})
			await env.DB.prepare('UPDATE report SET banned_at = ?2 WHERE id = ?1')
				.bind(row!.id, new Date(Date.now() - 86_400_000).toISOString())
				.run()

			const body = (await details('GET', '224')) as Record<string, unknown>
			expect(body.IsBan).toBe(true)
			expect(body.Duration).toBeGreaterThan(6 * 86_400 - 5)
			expect(body.Duration).toBeLessThanOrEqual(6 * 86_400)
			// The start is not on the wire at all: null, not `banned_at`.
			expect(body.TimeoutStartedAt).toBeNull()
			expect(banned!.banned_at).not.toBeNull()
		})

		// A row banned BEFORE 0020 added `banned_at` reads the same as any other: the
		// remainder needs only `ban_expires`.
		test('reads a ban with no recorded banned_at the same way', async () => {
			await submit({ PlayerIdReported: '225', ReportCategory: '101' }, await bearer())
			const [row] = await getReportsAgainst(env.DB, 225)
			await env.DB.prepare(
				`UPDATE report SET banned = 1, ban_expires = ?2, banned_at = NULL WHERE id = ?1`
			)
				.bind(row!.id, new Date(Date.now() + 3600 * 1000).toISOString())
				.run()

			const { Duration: _duration, ...unblocked } = NOT_BLOCKED
			const body = (await details('GET', '225')) as Record<string, unknown>
			expect(body).toMatchObject({
				...unblocked,
				ReportCategory: 101,
				IsBan: true,
				Message: 'Rule violation',
			})
			expect(body.Duration).toBeGreaterThan(3595)
			expect(body.Duration).toBeLessThanOrEqual(3600)
		})

		// A ban that has served its time is not a block, even though the row still says
		// `banned = 1` — the same rule `getActiveBan` applies for matchmake and login.
		test('reports "not blocked" once a ban has expired', async () => {
			await submit({ PlayerIdReported: '223' }, await bearer())
			const [row] = await getReportsAgainst(env.DB, 223)
			await banFromReport(env.DB, row!.id, { banExpires: '2020-01-01T00:00:00.000Z' })

			expect(await details('GET', '223')).toEqual(NOT_BLOCKED)
		})
	})
})

describe('player warnings', () => {
	const MOD = ['gameClient', 'moderator']

	const issue = async (fields: Record<string, string>, headers?: Record<string, string>) =>
		exports.default.fetch(`${ORIGIN}/api/playerwarnings`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
			body: new URLSearchParams(fields),
		})

	test('POST /api/playerwarnings records the warning', async () => {
		const res = await issue(
			{
				WarnedPlayerId: '205',
				ReportCategory: '101',
				DisplayReason: 'Sexual gestures',
				ModeratorNote: 'dfg',
			},
			await bearer('42', MOD)
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		const [row] = await getWarningsAgainst(env.DB, 205)
		expect(row).toMatchObject({
			// The moderator is the token's subject, not a body field.
			moderator_player_id: 42,
			warned_player_id: 205,
			report_category: 101,
			display_reason: 'Sexual gestures',
			moderator_note: 'dfg',
		})
		expect(row?.created_at).toBeTruthy()
	})

	test('POST /api/playerwarnings stores absent fields as null', async () => {
		const res = await issue({ WarnedPlayerId: '206' }, await bearer('42', MOD))
		expect(res.status).toBe(200)

		const [row] = await getWarningsAgainst(env.DB, 206)
		expect(row).toMatchObject({
			warned_player_id: 206,
			report_category: 0,
			display_reason: null,
			moderator_note: null,
		})
	})

	// Append-only, like reports: warning the same player twice is two rows.
	test('POST /api/playerwarnings appends rather than dedupes', async () => {
		await issue({ WarnedPlayerId: '207', ModeratorNote: 'first' }, await bearer('42', MOD))
		await issue({ WarnedPlayerId: '207', ModeratorNote: 'second' }, await bearer('42', MOD))
		const rows = await getWarningsAgainst(env.DB, 207)
		expect(rows).toHaveLength(2)
		// Newest first.
		expect(rows.map((r) => r.moderator_note)).toEqual(['second', 'first'])
	})

	test('POST /api/playerwarnings 401s without a bearer token', async () => {
		const res = await issue({ WarnedPlayerId: '205' })
		expect(res.status).toBe(401)
	})

	// A valid token is not enough — a plain player's carries neither staff role.
	// Nothing is written on the rejected branch.
	test('POST /api/playerwarnings 403s without a staff role', async () => {
		for (const roles of [undefined, ['gameClient']]) {
			const res = await issue({ WarnedPlayerId: '208' }, await bearer('42', roles))
			expect(res.status).toBe(403)
			expect(await res.json()).toEqual({ success: false, error: 'Forbidden' })
		}
		expect(await getWarningsAgainst(env.DB, 208)).toHaveLength(0)
	})

	// `developer` gets in as well as `moderator` — staff hold both.
	test('POST /api/playerwarnings accepts the developer role', async () => {
		const res = await issue(
			{ WarnedPlayerId: '209' },
			await bearer('42', ['gameClient', 'developer'])
		)
		expect(res.status).toBe(200)
		expect(await getWarningsAgainst(env.DB, 209)).toHaveLength(1)
	})

	test('POST /api/playerwarnings 400s without a warned player', async () => {
		const res = await issue({ ModeratorNote: 'dfg' }, await bearer('42', MOD))
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ success: false, error: 'WarnedPlayerId is required' })
	})
})

describe('rooms', () => {
	test('POST /api/rooms/v3/report files a report row against the room', async () => {
		const url = `${ORIGIN}/api/rooms/v3/report`
		const post = async (fields: Record<string, string>, sub: string | null = '42') =>
			exports.default.fetch(url, {
				method: 'POST',
				headers: {
					...(sub === null ? {} : await bearer(sub)),
					'Content-Type': 'application/x-www-form-urlencoded',
				},
				body: new URLSearchParams(fields).toString(),
			})

		// The body the client sends. Room 3 is owned by account 1; 42 reports it.
		const res = await post({ RoomId: '3', Details: 'test', ReportCategory: '103' })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// One row in the shared report table, marked as a room report by `reported_room_id`,
		// with the reported player filled in FROM the room. `room_id` stays null: it is where
		// a player report was filed from, and would make this row read as a player report.
		const row = await env.DB.prepare('SELECT * FROM report WHERE reported_room_id = ?1')
			.bind(3)
			.first<Record<string, unknown>>()
		expect(row).toMatchObject({
			reporter_player_id: 42,
			reported_player_id: 1, // the room's creator
			report_category: 103,
			details: 'test',
			reported_room_id: 3,
			room_id: null,
			event_id: null,
			invention_id: null,
			image_id: null,
			banned: 0,
		})

		const noId = await post({ Details: 'x' })
		expect(noId.status).toBe(400)
		expect(await noId.json()).toEqual({ success: false, error: 'RoomId is required' })

		const unknown = await post({ RoomId: '999999' })
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({ success: false, error: 'No such room' })

		// Auth-gated: the reporter comes from the token.
		expect((await post({ RoomId: '3' }, null)).status).toBe(401)
	})

	test('POST /api/rooms/v1/verifyRole checks creator + room roles', async () => {
		const verify = async (fields: Record<string, string>, sub?: string): Promise<boolean> => {
			const res = await exports.default.fetch(`${ORIGIN}/api/rooms/v1/verifyRole`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/x-www-form-urlencoded',
					...(sub ? await bearer(sub) : {}),
				},
				body: new URLSearchParams(fields).toString(),
			})
			expect(res.status).toBe(200)
			return (await res.json()) as boolean
		}

		// No token → false.
		expect(await verify({ roomId: '2', role: '255' })).toBe(false)
		// Creator (account 1 owns room 2) → true regardless of role.
		expect(await verify({ roomId: '2', role: '255', context: 'MakerPen' }, '1')).toBe(true)
		// Non-creator with no role in the room → false.
		expect(await verify({ roomId: '2', role: '30' }, '42')).toBe(false)
		// Account 42 holds Role 30 in room 3 → passes when requesting ≤ 30…
		expect(await verify({ roomId: '3', role: '30' }, '42')).toBe(true)
		// …but not a higher role.
		expect(await verify({ roomId: '3', role: '255' }, '42')).toBe(false)
		// Unknown room → false.
		expect(await verify({ roomId: '99999', role: '0' }, '42')).toBe(false)
	})
})

describe('images', () => {
	test('POST /api/images/v4/uploadsaved stores the file in R2 and returns its name', async () => {
		const bytes = new Uint8Array([...PNG_BYTES, 1, 2, 3, 4])
		const fd = new FormData()
		fd.append('imgMeta', JSON.stringify({ savedImageType: 1 })) // ShareCamera
		fd.append('image', new File([bytes], 'avatar.png', { type: 'image/png' }))

		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			headers: await bearer(),
			body: fd,
		})
		expect(res.status).toBe(200)
		const { ImageName } = (await res.json()) as { ImageName: string }
		// Keyed by <type>/<date>/<uuid>.<ext> (the type folder mirrors the CDN layout).
		expect(ImageName).toMatch(
			/^sharecamera\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/
		)

		// The object is in the shared bucket under that key.
		const stored = await env.IMAGES.get(ImageName)
		expect(stored).not.toBeNull()
		expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(bytes)

		// A metadata row was created, and it's readable by name via /api/images/v6.
		const meta = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v6?name=${ImageName}`)
		).json()) as { ImageName: string; PlayerId: number; Id: number; CheerCount: number }
		expect(meta.ImageName).toBe(ImageName)
		expect(meta.PlayerId).toBe(42)
		// `Id`, not `SavedImageId` — v6 serves the raw record, unlike the player lists.
		expect(typeof meta.Id).toBe('number')
		expect(meta.CheerCount).toBe(0)
	})

	// Uploads are meant to be fresh captures: the same bytes a second time is a re-post.
	test('POST /api/images/v4/uploadsaved refuses a file that is already stored', async () => {
		const upload = async (bytes: Uint8Array<ArrayBuffer>, accountId = '42') => {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 1 }))
			fd.append('image', new File([bytes], 'photo.png', { type: 'image/png' }))
			return exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
				method: 'POST',
				headers: await bearer(accountId),
				body: fd,
			})
		}
		const bytes = new Uint8Array([...PNG_BYTES, 0xd0, 0x0b, 0x1e, 0x01])
		const first = await upload(bytes)
		expect(first.status).toBe(200)
		const { ImageName } = (await first.json()) as { ImageName: string }
		const count = async () =>
			(await env.DB.prepare('SELECT COUNT(*) AS n FROM image').first<{ n: number }>())!.n
		const before = await count()
		const objects = (await env.IMAGES.list()).objects.length

		// The same account again, and somebody else: both refused, nothing recorded or stored.
		for (const accountId of ['42', '43']) {
			const again = await upload(bytes, accountId)
			expect(again.status).toBe(409)
			expect(await again.json()).toEqual({ error: 'This image has already been uploaded' })
		}
		expect(await count()).toBe(before)
		expect((await env.IMAGES.list()).objects.length).toBe(objects)

		// One byte different is a different image.
		expect((await upload(new Uint8Array([...bytes, 1]))).status).toBe(200)

		// The hash never reaches a client: it is a column beside the blob, not a key in it.
		const row = await env.DB.prepare('SELECT data, hash FROM image WHERE image_name = ?1')
			.bind(ImageName)
			.first<{ data: string; hash: string }>()
		expect(row!.hash).toMatch(/^[0-9a-f]{64}$/)
		expect(row!.data).not.toContain(row!.hash)

		// Really deleting the image frees its bytes to be uploaded again.
		const del = await exports.default.fetch(`${ORIGIN}/api/images/v1/deletesaved`, {
			method: 'POST',
			headers: { ...(await bearer()), 'content-type': 'application/json' },
			body: JSON.stringify({ ImageName }),
		})
		expect(del.status).toBe(200)
		expect((await upload(bytes)).status).toBe(200)
	})

	// A banned account still holds a token, so the upload route has to refuse it itself.
	test('POST /api/images/v4/uploadsaved refuses a banned account, and lets it back in after', async () => {
		const upload = async () => {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 1 }))
			fd.append('image', new File([freshPng()], 'photo.png', { type: 'image/png' }))
			return exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
				method: 'POST',
				headers: await bearer('7741'),
				body: fd,
			})
		}
		const ban = await env.DB.prepare(
			`INSERT INTO report (reporter_player_id, reported_player_id, created_at, banned)
			 VALUES (1, 7741, ?1, 1) RETURNING id`
		)
			.bind(new Date().toISOString())
			.first<{ id: number }>()
		const objectsBefore = (await env.IMAGES.list()).objects.length

		const refused = await upload()
		expect(refused.status).toBe(403)
		expect(await refused.json()).toEqual({ error: 'Account is banned' })
		// Nothing stored, nothing recorded.
		expect((await env.IMAGES.list()).objects.length).toBe(objectsBefore)
		const rows = await env.DB.prepare(
			'SELECT COUNT(*) AS n FROM image WHERE player_id = 7741'
		).first<{
			n: number
		}>()
		expect(rows?.n).toBe(0)

		// A ban that has served its time no longer blocks.
		await env.DB.prepare('UPDATE report SET ban_expires = ?2 WHERE id = ?1')
			.bind(ban!.id, '2020-01-01T00:00:00.000Z')
			.run()
		expect((await upload()).status).toBe(200)
	})

	// The same reach matchmake gives a ban: an account sharing an address with a banned one
	// is refused too, unless the operator has turned that arm off.
	test('POST /api/images/v4/uploadsaved refuses an account evasion matching links to a ban', async () => {
		const seed = (accountId: number) =>
			env.DB.prepare('INSERT INTO account (data) VALUES (?1)')
				.bind(
					JSON.stringify({ accountId, username: `Evader${accountId}`, signupIp: '203.0.113.77' })
				)
				.run()
		await seed(7742) // banned
		await seed(7743) // same network, not banned itself
		await env.DB.prepare(
			`INSERT INTO report (reporter_player_id, reported_player_id, created_at, banned)
			 VALUES (1, 7742, ?1, 1)`
		)
			.bind(new Date().toISOString())
			.run()
		const upload = async () => {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 1 }))
			fd.append('image', new File([freshPng()], 'photo.png', { type: 'image/png' }))
			return exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
				method: 'POST',
				headers: await bearer('7743'),
				body: fd,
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

	// The room in imgMeta is the uploader's claim, and it is what lands a photo in that room's
	// feed — so it only sticks when presence agrees.
	test('POST /api/images/v4/uploadsaved drops a room the caller is not standing in', async () => {
		const stand = (roomInstance: unknown, expiresIn = 600) =>
			env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
				.bind(
					JSON.stringify({
						accountId: 7750,
						roomInstance,
						expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
					})
				)
				.run()
		const uploadedRoom = async (roomId: number) => {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 1, roomId }))
			fd.append('image', new File([freshPng()], 'photo.png', { type: 'image/png' }))
			const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
				method: 'POST',
				headers: await bearer('7750'),
				body: fd,
			})
			// Never refused: the photo is stored either way, with or without the room.
			expect(res.status).toBe(200)
			const { ImageName } = (await res.json()) as { ImageName: string }
			const row = await env.DB.prepare('SELECT room_id, player_id FROM image WHERE image_name = ?1')
				.bind(ImageName)
				.first<{ room_id: number | null; player_id: number }>()
			expect(row?.player_id).toBe(7750)
			return row!.room_id
		}

		// No presence at all (a scripted upload).
		expect(await uploadedRoom(7801)).toBeNull()
		// Standing in a different room.
		await stand({ roomInstanceId: 8801, roomId: 7802 })
		expect(await uploadedRoom(7801)).toBeNull()
		// Signed in but in no room.
		await stand(null)
		expect(await uploadedRoom(7801)).toBeNull()
		// In the room, but the presence has lapsed.
		await stand({ roomInstanceId: 8802, roomId: 7801 }, -1)
		expect(await uploadedRoom(7801)).toBeNull()
		// Actually there.
		await stand({ roomInstanceId: 8802, roomId: 7801 })
		expect(await uploadedRoom(7801)).toBe(7801)
	})

	// A tag attaches another player to the photo, so it only sticks for someone presence
	// puts in the uploader's room instance at upload time.
	test('POST /api/images/v4/uploadsaved drops tagged players who are not in the instance', async () => {
		const stand = (accountId: number, roomInstance: unknown, expiresIn = 600) =>
			env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
				.bind(
					JSON.stringify({
						accountId,
						roomInstance,
						expiresAt: Math.floor(Date.now() / 1000) + expiresIn,
					})
				)
				.run()
		const uploadedTags = async (playerIds: unknown, roomId = 7811) => {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 1, roomId, playerIds }))
			fd.append('image', new File([freshPng()], 'photo.png', { type: 'image/png' }))
			const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
				method: 'POST',
				headers: await bearer('7760'),
				body: fd,
			})
			// Never refused: the photo is stored either way, with whichever tags hold up.
			expect(res.status).toBe(200)
			const { ImageName } = (await res.json()) as { ImageName: string }
			const row = await env.DB.prepare('SELECT data FROM image WHERE image_name = ?1')
				.bind(ImageName)
				.first<{ data: string }>()
			return (JSON.parse(row!.data) as { TaggedPlayerIds?: number[] }).TaggedPlayerIds ?? []
		}
		const here = { roomInstanceId: 8811, roomId: 7811 }

		// 7761 shares the instance; 7762 is in another instance of the same room; 7763 is
		// in the instance but lapsed; 7764 is signed in but in no room; 7765 has no presence.
		await stand(7761, here)
		await stand(7762, { roomInstanceId: 8812, roomId: 7811 })
		await stand(7763, here, -1)
		await stand(7764, null)
		const claimed = [7761, 7762, 7763, 7764, 7765]

		// The uploader has no presence at all (a scripted upload): nobody is tagged.
		expect(await uploadedTags(claimed)).toEqual([])
		// The uploader is signed in but in no room.
		await stand(7760, null)
		expect(await uploadedTags(claimed)).toEqual([])
		// The uploader is in the instance: only the player actually there with them sticks,
		// themself included, repeats and non-numbers aside.
		await stand(7760, here)
		expect(await uploadedTags(claimed)).toEqual([7761])
		expect(await uploadedTags([7761, 7760, 7761, '7762', null])).toEqual([7761, 7760])
		// The tags are judged by the instance, not by the room the upload claims.
		expect(await uploadedTags(claimed, 0)).toEqual([7761])
	})

	// The part's filename and content-type are the uploader's claims, and the `img`
	// worker serves the object under whatever type is stored — so an HTML body under an
	// image name would be a page on the image origin. The bytes decide, and only images
	// get in.
	test('POST /api/images/v4/uploadsaved refuses a file whose bytes are not an image', async () => {
		const objectsBefore = (await env.IMAGES.list()).objects.length
		const fd = new FormData()
		fd.append('imgMeta', JSON.stringify({ savedImageType: 1 }))
		fd.append('image', new File(['<script>alert(1)</script>'], 'photo.jpg', { type: 'image/jpeg' }))
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			headers: await bearer(),
			body: fd,
		})
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ error: 'image is not a PNG or JPEG image' })
		expect((await env.IMAGES.list()).objects).toHaveLength(objectsBefore)
	})

	test('POST /api/images/v4/uploadsaved stores the type and extension the bytes say, not the claim', async () => {
		const fd = new FormData()
		fd.append('imgMeta', JSON.stringify({ savedImageType: 1 }))
		// A real PNG posted as a JPEG under an HTML name.
		fd.append('image', new File([freshPng()], 'photo.html', { type: 'text/html' }))
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			headers: await bearer(),
			body: fd,
		})
		expect(res.status).toBe(200)
		const { ImageName } = (await res.json()) as { ImageName: string }
		expect(ImageName).toMatch(/\.png$/)
		const stored = await env.IMAGES.get(ImageName)
		expect(stored?.httpMetadata?.contentType).toBe('image/png')
	})

	test('GET /api/images/v1/slideshow is public and joins username + room name', async () => {
		// Seed a public image (Accessibility 1) taken in RecCenter (room 2) by account 42.
		await env.DB.prepare('INSERT INTO image (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					Id: 9001,
					Type: 1,
					Accessibility: 1,
					AccessibilityLocked: false,
					ImageName: 'slide9001.jpg',
					Description: null,
					PlayerId: 42,
					TaggedPlayerIds: [7, 8],
					RoomId: 2,
					PlayerEventId: null,
					CreatedAt: new Date().toISOString(),
					CheerCount: 0,
					CommentCount: 0,
				})
			)
			.run()

		// No token — the slideshow is public.
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v1/slideshow`)
		expect(res.status).toBe(200)
		const body = (await res.json()) as {
			Images: Array<Record<string, unknown>>
			ValidTill: string
		}
		expect(body.ValidTill).toMatch(/Z$/)
		const slide = body.Images.find((i) => i.SavedImageId === 9001)
		expect(slide).toMatchObject({
			SavedImageId: 9001,
			ImageName: 'slide9001.jpg',
			Username: 'Tester', // account 42 seeded above
			RoomName: 'RecCenter', // room 2
			RoomId: 2,
			SavedImageType: 1,
			Accessibility: 1,
			PlayerIds: [7, 8],
		})
	})

	// The feed is anonymous, so a private photo (Accessibility 0) must never reach it —
	// there is no viewer it could be unlocked for. It once accepted 0 alongside 1.
	test('GET /api/images/v1/slideshow leaves private photos out', async () => {
		const pub = await createImage(env.DB, {
			imageName: 'slidepublic.jpg',
			playerId: 42,
			roomId: 2,
			accessibility: 1,
		})
		const priv = await createImage(env.DB, {
			imageName: 'slideprivate.jpg',
			playerId: 42,
			roomId: 2,
			accessibility: 0,
		})
		// A non-photo (room thumbnail) that happens to be public stays out too.
		const thumb = await createImage(env.DB, {
			imageName: 'slidethumb.jpg',
			playerId: 42,
			roomId: 2,
			type: 3,
			accessibility: 1,
		})

		const res = await exports.default.fetch(`${ORIGIN}/api/images/v1/slideshow?take=100`)
		expect(res.status).toBe(200)
		const ids = ((await res.json()) as { Images: Array<{ SavedImageId: number }> }).Images.map(
			(i) => i.SavedImageId
		)
		expect(ids).toContain(pub.Id)
		expect(ids).not.toContain(priv.Id)
		expect(ids).not.toContain(thumb.Id)
	})

	// Every slide is captioned with the room it was taken in, so a photo with no room
	// tagged (RoomId null, or a stray 0) stays out of the feed.
	test('GET /api/images/v1/slideshow leaves photos with no room out', async () => {
		const tagged = await createImage(env.DB, {
			imageName: 'slideroom.jpg',
			playerId: 42,
			roomId: 2,
		})
		const untagged = await createImage(env.DB, { imageName: 'slidenoroom.jpg', playerId: 42 })
		const zero = await createImage(env.DB, { imageName: 'slidezeroroom.jpg', playerId: 42 })
		await env.DB.prepare("UPDATE image SET data = json_set(data, '$.RoomId', 0) WHERE id = ?1")
			.bind(zero.Id)
			.run()

		const res = await exports.default.fetch(`${ORIGIN}/api/images/v1/slideshow?take=100`)
		expect(res.status).toBe(200)
		const ids = ((await res.json()) as { Images: Array<{ SavedImageId: number }> }).Images.map(
			(i) => i.SavedImageId
		)
		expect(ids).toContain(tagged.Id)
		expect(ids).not.toContain(untagged.Id)
		expect(ids).not.toContain(zero.Id)
	})

	// The feed is public and unauthenticated, so `take` is clamped rather than trusted:
	// without the cap a single anonymous request could pull the whole image table through
	// the two joins behind it.
	test('GET /api/images/v1/slideshow serves 10 by default and caps take at 100', async () => {
		// 120 public ShareCamera photos — more than both the default and the cap.
		for (let i = 0; i < 120; i++) {
			await createImage(env.DB, { imageName: `bulkslide${i}.jpg`, playerId: 42, roomId: 2 })
		}
		const feed = async (query: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/images/v1/slideshow${query}`)
			expect(res.status).toBe(200)
			return ((await res.json()) as { Images: unknown[] }).Images.length
		}

		expect(await feed('')).toBe(10)
		expect(await feed('?take=25')).toBe(25)
		expect(await feed('?take=500')).toBe(100)
		// Junk and non-positive takes fall back rather than erroring or emptying the stage.
		expect(await feed('?take=0')).toBe(10)
		expect(await feed('?take=-5')).toBe(10)
		expect(await feed('?take=lots')).toBe(10)
	})

	// The last 3 days' most-cheered photos lead; older ones (newest first) follow so a
	// quiet stretch still fills the stage — for the game's slideshow and the website's hero
	// alike.
	test('GET /api/images/v1/slideshow ranks 3 days by cheers, then tops up', async () => {
		// Other tests' photos share this table; start from an empty one so the order is ours.
		await env.DB.prepare('DELETE FROM image').run()
		const day = 24 * 60 * 60 * 1000
		const seed = async (imageName: string, ageDays: number, cheers: number) => {
			const img = await createImage(env.DB, { imageName, playerId: 42, roomId: 2 })
			await env.DB.prepare(
				"UPDATE image SET data = json_set(data, '$.CreatedAt', ?2, '$.CheerCount', ?3) WHERE id = ?1"
			)
				.bind(img.Id, new Date(Date.now() - ageDays * day).toISOString(), cheers)
				.run()
			return img.Id
		}
		const oldest = await seed('cheeroldest.jpg', 40, 5)
		const old = await seed('cheerold.jpg', 5, 99) // outside the window, however cheered
		const mid = await seed('cheermid.jpg', 2.5, 3) // older than the top photo, inside 3 days
		const low = await seed('cheerlow.jpg', 1, 1)
		const top = await seed('cheertop.jpg', 2, 8)
		const none = await seed('cheernone.jpg', 0.5, 0)

		const res = await exports.default.fetch(`${ORIGIN}/api/images/v1/slideshow`)
		expect(res.status).toBe(200)
		const ids = ((await res.json()) as { Images: Array<{ SavedImageId: number }> }).Images.map(
			(i) => i.SavedImageId
		)
		expect(ids).toEqual([top, mid, low, none, old, oldest])
	})

	test('GET /api/images/v5/bulk resolves image records by id, in request order', async () => {
		const one = await createImage(env.DB, { imageName: 'bulkone.jpg', playerId: 7101 })
		const two = await createImage(env.DB, { imageName: 'bulktwo.jpg', playerId: 7102 })
		// Not public: a bulk lookup must not hand this back, or sequential ids would make
		// every private photo readable by anyone who counts.
		const hidden = await createImage(env.DB, {
			imageName: 'bulkhidden.jpg',
			playerId: 7103,
			accessibility: 0,
		})

		const bulk = async (query: string) =>
			(await (await exports.default.fetch(`${ORIGIN}/api/images/v5/bulk${query}`)).json()) as Array<
				Record<string, unknown>
			>

		// Request order, not id order — the client lines the answers up with what it asked for.
		const both = await bulk(`?ids=${two.Id}&ids=${one.Id}`)
		expect(both.map((i) => i.SavedImageId)).toEqual([two.Id, one.Id])
		// The ImagesPlayer projection plus ClubId — not the raw SavedImage (`Id`/`Type`,
		// `TaggedPlayerIds`).
		expect(Object.keys(both[0]).sort()).toEqual(
			[
				'SavedImageId',
				'ImageName',
				'PlayerId',
				'RoomId',
				'PlayerEventId',
				'ClubId',
				'Description',
				'Accessibility',
				'AccessibilityLocked',
				'SavedImageType',
				'CreatedAt',
				'CheerCount',
				'CommentCount',
			].sort()
		)
		expect(both[0]).toMatchObject({
			SavedImageId: two.Id,
			SavedImageType: two.Type,
			ImageName: 'bulktwo.jpg',
			PlayerId: 7102,
			ClubId: null,
		})

		// An unknown id and a non-public one are absent rather than errors or holes, so the
		// answer can be shorter than the request.
		expect(
			(await bulk(`?ids=${one.Id}&ids=999999&ids=${hidden.Id}`)).map((i) => i.SavedImageId)
		).toEqual([one.Id])

		// No ids at all is an empty array.
		expect(await bulk('')).toEqual([])

		// More ids than D1 will bind in one query (100) — the lookup has to split.
		const many = [...Array.from({ length: 130 }, (_, i) => 800000 + i), one.Id, two.Id]
		expect(
			(await bulk(`?${many.map((id) => `ids=${id}`).join('&')}`)).map((i) => i.SavedImageId)
		).toEqual([one.Id, two.Id])
	})

	test('POST /api/images/v1/cheer persists, syncs CheerCount, and the bulk lookup reflects it', async () => {
		// Seed an image to cheer.
		// Its own player id: 700's photos are asserted on exactly in the player-list test.
		const img = await createImage(env.DB, { imageName: 'cheerme.jpg', playerId: 7001 })
		const cheerBody = JSON.stringify({ SavedImageId: img.Id, Cheer: true })

		// No token → 401.
		expect(
			(
				await exports.default.fetch(`${ORIGIN}/api/images/v1/cheer`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: cheerBody,
				})
			).status
		).toBe(401)

		const cheer = async (cheerVal: boolean, sub = '42') =>
			exports.default.fetch(`${ORIGIN}/api/images/v1/cheer`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify({ SavedImageId: img.Id, Cheer: cheerVal }),
			})
		const cheerCount = async (): Promise<number> => {
			const row = await env.DB.prepare('SELECT data FROM image WHERE id = ?1')
				.bind(img.Id)
				.first<{ data: string }>()
			return (JSON.parse(row!.data) as { CheerCount: number }).CheerCount
		}

		// Account 42 cheers → CheerCount syncs to 1 (a real integer, not 1.0).
		expect((await cheer(true)).status).toBe(200)
		const rawAfter = await env.DB.prepare('SELECT data FROM image WHERE id = ?1')
			.bind(img.Id)
			.first<{ data: string }>()
		expect(rawAfter!.data).toContain('"CheerCount":1')
		expect(rawAfter!.data).not.toContain('"CheerCount":1.0')
		expect(await cheerCount()).toBe(1)

		// Re-cheering is idempotent on the count.
		await cheer(true)
		expect(await cheerCount()).toBe(1)

		// Un-cheer → count back to 0.
		await cheer(false)
		expect(await cheerCount()).toBe(0)
	})

	test('GET|PUT /api/players/v1/playerPhotoTaggingSetting round-trips the preference', async () => {
		const path = `${ORIGIN}/api/players/v1/playerPhotoTaggingSetting`
		const read = async (sub: string) => exports.default.fetch(path, { headers: await bearer(sub) })
		const write = async (sub: string, body: unknown) =>
			exports.default.fetch(path, {
				method: 'PUT',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})

		// Both are auth-gated.
		expect((await exports.default.fetch(path)).status).toBe(401)
		expect((await exports.default.fetch(path, { method: 'PUT' })).status).toBe(401)

		// A player who has never set one reads 0 — a bare integer, not an envelope.
		const initial = await read('710')
		expect(initial.status).toBe(200)
		expect(await initial.text()).toBe('0')

		// The PUT answers the stored value, and the GET agrees afterwards.
		expect(await (await write('710', { Setting: 2 })).text()).toBe('2')
		expect(await (await read('710')).text()).toBe('2')

		// It's stored under `playerPhotoTaggingSetting` in the player's settings bag...
		const stored = await env.RECFLARE_PLAYER_SETTINGS.get<Record<string, string>>(
			'player:710',
			'json'
		)
		expect(stored?.playerPhotoTaggingSetting).toBe('2')

		// ...and the write MERGES: the player's other settings survive it.
		await env.RECFLARE_PLAYER_SETTINGS.put(
			'player:711',
			JSON.stringify({ 'Recroom.OOBE': '77', playerPhotoTaggingSetting: '1' })
		)
		expect(await (await read('711')).text()).toBe('1')
		await write('711', { Setting: 0 })
		expect(
			await env.RECFLARE_PLAYER_SETTINGS.get<Record<string, string>>('player:711', 'json')
		).toEqual({ 'Recroom.OOBE': '77', playerPhotoTaggingSetting: '0' })

		// The setting is per-player.
		expect(await (await read('710')).text()).toBe('2')

		// Re-posting the stored value writes nothing to KV: the raw value is seeded with
		// whitespace JSON.stringify never produces, and it survives the PUT untouched.
		const padded = '{ "Recroom.OOBE": "77", "playerPhotoTaggingSetting": "1" }'
		await env.RECFLARE_PLAYER_SETTINGS.put('player:712', padded)
		expect(await (await write('712', { Setting: 1 })).text()).toBe('1')
		expect(await env.RECFLARE_PLAYER_SETTINGS.get('player:712', 'text')).toBe(padded)

		// A body with no readable Setting leaves the stored value alone rather than writing 0
		// — and answers what the player still has.
		expect(await (await write('710', { Nothing: true })).text()).toBe('2')
		expect(await (await read('710')).text()).toBe('2')

		// A form body and the lowercase spelling both parse, as does a numeric string.
		const form = await exports.default.fetch(path, {
			method: 'PUT',
			headers: {
				...(await bearer('710')),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams({ setting: '3' }).toString(),
		})
		expect(await form.text()).toBe('3')
		expect(await (await read('710')).text()).toBe('3')
	})

	test('GET /api/images/v5/cheered/bulk reports per-id cheer state for the caller (auth-gated)', async () => {
		const img = await createImage(env.DB, { imageName: 'bulkcheer.jpg', playerId: 701 })
		const other = 999999

		// No token → 401.
		expect(
			(await exports.default.fetch(`${ORIGIN}/api/images/v5/cheered/bulk?id=${img.Id}`)).status
		).toBe(401)

		const bulk = async (sub: string) =>
			(await (
				await exports.default.fetch(
					`${ORIGIN}/api/images/v5/cheered/bulk?id=${img.Id}&id=${other}`,
					{ headers: await bearer(sub) }
				)
			).json()) as Array<{ SavedImageId: number; IsCheered: boolean }>

		// Before cheering: one entry per requested id, in order, all false.
		expect(await bulk('42')).toEqual([
			{ SavedImageId: img.Id, IsCheered: false },
			{ SavedImageId: other, IsCheered: false },
		])

		// Account 42 cheers the image.
		await exports.default.fetch(`${ORIGIN}/api/images/v1/cheer`, {
			method: 'POST',
			headers: { ...(await bearer('42')), 'Content-Type': 'application/json' },
			body: JSON.stringify({ SavedImageId: img.Id, Cheer: true }),
		})

		// The cheerer sees it cheered; a different player does not.
		expect((await bulk('42')).find((x) => x.SavedImageId === img.Id)?.IsCheered).toBe(true)
		expect((await bulk('43')).find((x) => x.SavedImageId === img.Id)?.IsCheered).toBe(false)

		// No ids → empty array.
		const empty = await exports.default.fetch(`${ORIGIN}/api/images/v5/cheered/bulk`, {
			headers: await bearer('42'),
		})
		expect(await empty.json()).toEqual([])

		// The client POSTs the ids as a form body of repeated `id` fields — a photo grid asks
		// about a whole page at once, far more than belongs in a URL. Same answer as the GET.
		const posted = await exports.default.fetch(`${ORIGIN}/api/images/v5/cheered/bulk`, {
			method: 'POST',
			headers: {
				...(await bearer('42')),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: `id=${img.Id}&id=${other}`,
		})
		expect(posted.status).toBe(200)
		expect(await posted.json()).toEqual([
			{ SavedImageId: img.Id, IsCheered: true },
			{ SavedImageId: other, IsCheered: false },
		])
		expect(
			(await exports.default.fetch(`${ORIGIN}/api/images/v5/cheered/bulk`, { method: 'POST' }))
				.status
		).toBe(401)

		// A full page of ids: D1 caps a query at 100 bound parameters and the player id takes
		// one, so the lookup has to split rather than fail — the client really does send ~100.
		const page = [img.Id, ...Array.from({ length: 120 }, (_, i) => 900000 + i)]
		const fullPage = await exports.default.fetch(`${ORIGIN}/api/images/v5/cheered/bulk`, {
			method: 'POST',
			headers: {
				...(await bearer('42')),
				'Content-Type': 'application/x-www-form-urlencoded',
			},
			body: page.map((imageId) => `id=${imageId}`).join('&'),
		})
		expect(fullPage.status).toBe(200)
		const entries = (await fullPage.json()) as Array<{ SavedImageId: number; IsCheered: boolean }>
		// One entry per requested id, in request order, and the cheer still resolves from the
		// far side of the split.
		expect(entries).toHaveLength(page.length)
		expect(entries.map((e) => e.SavedImageId)).toEqual(page)
		expect(entries[0]).toEqual({ SavedImageId: img.Id, IsCheered: true })
		expect(entries.filter((e) => e.IsCheered)).toHaveLength(1)
	})

	test('GET /api/images/v6 serves the raw SavedImage by name', async () => {
		const img = await createImage(env.DB, {
			imageName: 'v6shape.jpg',
			playerId: 7301,
			// No room, no event, no description: all three are null on the row.
		})
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v6?name=v6shape.jpg`)
		expect(res.status).toBe(200)
		// The client's 13-key DTO: `Id` and `Type`, `TaggedPlayerIds`, nulls left null — the
		// same record `v6/:id` serves.
		expect(await res.json()).toEqual({
			Id: img.Id,
			ImageName: 'v6shape.jpg',
			Description: null,
			PlayerId: 7301,
			RoomId: null,
			PlayerEventId: null,
			Accessibility: 1,
			AccessibilityLocked: false,
			Type: 1,
			CreatedAt: img.CreatedAt,
			TaggedPlayerIds: [],
			CheerCount: 0,
			CommentCount: 0,
		})
	})

	test('POST /api/images/v1/:id/report files a bodiless report against the photo’s author', async () => {
		const img = await createImage(env.DB, { imageName: 'reported.jpg', playerId: 7310 })
		const report = async (id: number, sub?: string) =>
			exports.default.fetch(`${ORIGIN}/api/images/v1/${id}/report`, {
				method: 'POST',
				headers: sub ? await bearer(sub) : undefined,
			})

		expect((await report(img.Id)).status).toBe(401)
		const unknown = await report(99999999, '7311')
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({ success: false, error: 'No such image' })

		const res = await report(img.Id, '7311')
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		const { results } = await env.DB.prepare('SELECT * FROM report WHERE image_id = ?1')
			.bind(img.Id)
			.all()
		expect(results).toHaveLength(1)
		expect(results[0]).toMatchObject({
			reporter_player_id: 7311,
			reported_player_id: 7310,
			image_id: img.Id,
			report_category: 0,
			details: null,
			event_id: null,
			invention_id: null,
			custom_avatar_item_id: null,
			chat_message_id: null,
		})
	})

	test('GET /api/images/v6/:id serves the raw SavedImage, private ones to their owner only', async () => {
		const img = await createImage(env.DB, { imageName: 'v6byid.jpg', playerId: 7302 })
		const get = async (id: number, sub?: string) =>
			exports.default.fetch(
				`${ORIGIN}/api/images/v6/${id}`,
				sub ? { headers: await bearer(sub) } : undefined
			)

		// The 13-key record, nulls left null.
		const res = await get(img.Id)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			Id: img.Id,
			ImageName: 'v6byid.jpg',
			Description: null,
			PlayerId: 7302,
			RoomId: null,
			PlayerEventId: null,
			Accessibility: 1,
			AccessibilityLocked: false,
			Type: 1,
			CreatedAt: img.CreatedAt,
			TaggedPlayerIds: [],
			CheerCount: 0,
			CommentCount: 0,
		})
		expect((await get(99999999)).status).toBe(404)

		// Made private, it is its owner's alone — ids are sequential.
		await env.DB.prepare(
			"UPDATE image SET data = json_set(data, '$.Accessibility', 0) WHERE id = ?1"
		)
			.bind(img.Id)
			.run()
		expect((await get(img.Id)).status).toBe(404)
		expect((await get(img.Id, '7303')).status).toBe(404)
		expect((await get(img.Id, '7302')).status).toBe(200)
	})

	test('GET /api/images/v6 400s without a name and 404s for an unknown one', async () => {
		expect((await exports.default.fetch(`${ORIGIN}/api/images/v6`)).status).toBe(400)
		expect(
			(await exports.default.fetch(`${ORIGIN}/api/images/v6?name=doesnotexist.jpg`)).status
		).toBe(404)
	})

	test('POST /api/images/v4/uploadsaved records metadata from imgMeta', async () => {
		// The room is only recorded for a caller standing in it, and a tag only for a player
		// in that instance with them (presence is `match`'s; seeded straight into the table
		// here).
		for (const accountId of [42, 5, 6]) {
			await env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
				.bind(
					JSON.stringify({
						accountId,
						roomInstance: { roomInstanceId: 8877, roomId: 777 },
						expiresAt: Math.floor(Date.now() / 1000) + 600,
					})
				)
				.run()
		}
		const fd = new FormData()
		// The client's real imgMeta shape (tagged players are `playerIds`).
		fd.append(
			'imgMeta',
			JSON.stringify({
				playerIds: [5, 6],
				savedImageType: 1,
				roomId: 777,
				playerEventId: 0,
				accessibility: 2,
			})
		)
		fd.append('image', new File([freshPng()], 'pic.png', { type: 'image/png' }))
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			headers: await bearer('42'),
			body: fd,
		})
		const { ImageName } = (await res.json()) as { ImageName: string }

		const meta = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v6?name=${ImageName}`)
		).json()) as {
			Type: number
			RoomId: number
			Accessibility: number
			PlayerEventId: number | null
			TaggedPlayerIds: number[]
		}
		expect(meta.Type).toBe(1)
		expect(meta.RoomId).toBe(777)
		expect(meta.Accessibility).toBe(2)
		// v6 serves the stored record as it is: the tagged players ride along, a "none"
		// event is null rather than 0, and there is no `ClubId`.
		expect(meta.TaggedPlayerIds).toEqual([5, 6])
		expect(meta.PlayerEventId).toBeNull()
		expect(meta).not.toHaveProperty('ClubId')

		// The tagged players and the null event id, as actually stored.
		const row = await env.DB.prepare('SELECT data FROM image WHERE image_name = ?1')
			.bind(ImageName)
			.first<{ data: string }>()
		const stored = JSON.parse(row!.data) as {
			TaggedPlayerIds: number[]
			PlayerEventId: number | null
		}
		expect(stored.TaggedPlayerIds).toEqual([5, 6])
		// playerEventId 0 means "none" → stored as null.
		expect(stored.PlayerEventId).toBeNull()
	})

	test('POST /api/images/v4/uploadsaved records a profile thumbnail on the account', async () => {
		const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
		const fd = new FormData()
		// Type 4 = ProfileThumbnail. The client sends the file as image.dat.
		fd.append('imgMeta', JSON.stringify({ savedImageType: 4, roomId: -1 }))
		fd.append('image', new File([bytes], 'image.dat', { type: 'image/jpeg' }))

		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			headers: await bearer('42'),
			body: fd,
		})
		expect(res.status).toBe(200)
		const { ImageName } = (await res.json()) as { ImageName: string }
		// Type 4 → the `profile/` type folder, then <date>/<uuid>.<ext>.
		expect(ImageName).toMatch(
			/^profile\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/
		)

		// The account row now points its profileImage at the uploaded key.
		const row = await env.DB.prepare('SELECT data FROM account WHERE account_id = 42').first<{
			data: string
		}>()
		expect(JSON.parse(row!.data).profileImage).toBe(ImageName)
	})

	test('POST /api/images/v1/deletesaved removes the owner’s image (row + cheers + R2)', async () => {
		const ImageName = 'sharecamera/2026-07-17/delete-me.jpg'
		await env.IMAGES.put(ImageName, new Uint8Array([1, 2, 3]))
		await env.DB.prepare('INSERT INTO image (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					Id: 8100,
					Type: 1,
					Accessibility: 1,
					AccessibilityLocked: false,
					ImageName,
					Description: null,
					PlayerId: 42, // owned by the default bearer account
					TaggedPlayerIds: [],
					RoomId: null,
					PlayerEventId: null,
					CreatedAt: new Date().toISOString(),
					CheerCount: 1,
					CommentCount: 0,
				})
			)
			.run()
		await env.DB.prepare(
			'INSERT INTO image_interaction (player_id, saved_image_id, cheered) VALUES (99, 8100, 1)'
		).run()

		const del = (headers: Record<string, string>) =>
			exports.default.fetch(`${ORIGIN}/api/images/v1/deletesaved`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', ...headers },
				body: JSON.stringify({ ImageName }),
			})

		// No token → 401; a different account → 403 (still present afterwards).
		expect((await del({})).status).toBe(401)
		expect((await del(await bearer('43'))).status).toBe(403)
		expect(await getImageByName(env.DB, ImageName)).not.toBeNull()

		// Unknown image → 404.
		const unknown = await exports.default.fetch(`${ORIGIN}/api/images/v1/deletesaved`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...(await bearer('42')) },
			body: JSON.stringify({ ImageName: 'sharecamera/nope.jpg' }),
		})
		expect(unknown.status).toBe(404)

		// Owner → 200, and the row, its cheers, and the R2 object are all gone.
		expect((await del(await bearer('42'))).status).toBe(200)
		expect(await getImageByName(env.DB, ImageName)).toBeNull()
		expect(await env.IMAGES.get(ImageName)).toBeNull()
		const cheers = await env.DB.prepare(
			'SELECT COUNT(*) AS n FROM image_interaction WHERE saved_image_id = 8100'
		).first<{ n: number }>()
		expect(cheers!.n).toBe(0)
	})

	test('staff may read and delete someone else’s private photo, and the takedown is audited', async () => {
		const img = await createImage(env.DB, { imageName: 'staff-takedown.jpg', playerId: 7303 })
		await env.IMAGES.put('staff-takedown.jpg', new Uint8Array([1, 2, 3]))
		await env.DB.prepare(
			"UPDATE image SET data = json_set(data, '$.Accessibility', 0) WHERE id = ?1"
		)
			.bind(img.Id)
			.run()

		// A private photo: a 404 to another player, served to staff.
		const read = async (headers: Record<string, string>) =>
			exports.default.fetch(`${ORIGIN}/api/images/v6/${img.Id}`, { headers })
		expect((await read(await bearer('7304'))).status).toBe(404)
		expect((await read(await bearer('7304', ['moderator']))).status).toBe(200)

		const del = async (headers: Record<string, string>) =>
			exports.default.fetch(`${ORIGIN}/api/images/v1/deletesaved`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json', ...headers },
				body: JSON.stringify({ ImageName: 'staff-takedown.jpg' }),
			})
		expect((await del(await bearer('7304', ['gameClient']))).status).toBe(403)
		expect((await del(await bearer('7304', ['developer']))).status).toBe(200)
		expect(await getImageByName(env.DB, 'staff-takedown.jpg')).toBeNull()
		expect(await env.IMAGES.get('staff-takedown.jpg')).toBeNull()

		const audit = await env.DB.prepare(
			"SELECT player_id, data FROM audit_log WHERE action = 'delete_image' ORDER BY audit_log_id DESC"
		).first<{ player_id: number; data: string }>()
		expect(audit?.player_id).toBe(7304)
		expect(JSON.parse(audit!.data)).toEqual({
			imageId: img.Id,
			imageName: 'staff-takedown.jpg',
			playerId: 7303,
		})
	})

	/** Seed one image row owned by the default bearer account (42). */
	const seedOwnedImage = async (
		Id: number,
		ImageName: string,
		extra: Record<string, unknown> = {}
	) =>
		env.DB.prepare('INSERT INTO image (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					Id,
					Type: 1,
					Accessibility: 1,
					AccessibilityLocked: false,
					ImageName,
					Description: null,
					PlayerId: 42,
					TaggedPlayerIds: [],
					RoomId: null,
					PlayerEventId: null,
					CreatedAt: new Date().toISOString(),
					CheerCount: 0,
					CommentCount: 0,
					...extra,
				})
			)
			.run()

	const postImageJson = (path: string, headers: Record<string, string>, body: unknown) =>
		exports.default.fetch(`${ORIGIN}${path}`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body),
		})

	test('POST /api/images/v2/modifyaccessibility flips the owner’s image and gates on the owner', async () => {
		const ImageName = 'sharecamera/2026-09-13/flip-me.jpg'
		await seedOwnedImage(8101, ImageName)
		const path = '/api/images/v2/modifyaccessibility'

		// No token → 401; a different account → 403; the image is untouched.
		expect((await postImageJson(path, {}, { ImageName, Accessibility: 0 })).status).toBe(401)
		expect(
			(await postImageJson(path, await bearer('43'), { ImageName, Accessibility: 0 })).status
		).toBe(403)
		expect((await getImageByName(env.DB, ImageName))!.Accessibility).toBe(1)

		// Unknown image → 404; a bad accessibility or no name → 400.
		const owner = await bearer('42')
		expect(
			(await postImageJson(path, owner, { ImageName: 'sharecamera/nope.jpg', Accessibility: 0 }))
				.status
		).toBe(404)
		expect((await postImageJson(path, owner, { ImageName, Accessibility: 7 })).status).toBe(400)
		expect((await postImageJson(path, owner, { Accessibility: 0 })).status).toBe(400)

		// Owner → 200 and the record is now private; back to 1 makes it public again.
		const res = await postImageJson(path, owner, { ImageName, Accessibility: 0 })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true })
		expect((await getImageByName(env.DB, ImageName))!.Accessibility).toBe(0)
		expect((await postImageJson(path, owner, { ImageName, Accessibility: 1 })).status).toBe(200)
		expect((await getImageByName(env.DB, ImageName))!.Accessibility).toBe(1)

		// A locked image refuses even its owner.
		const locked = 'sharecamera/2026-09-13/locked.jpg'
		await seedOwnedImage(8102, locked, { AccessibilityLocked: true, Accessibility: 0 })
		expect((await postImageJson(path, owner, { ImageName: locked, Accessibility: 1 })).status).toBe(
			403
		)
		expect((await getImageByName(env.DB, locked))!.Accessibility).toBe(0)
	})

	// www's "Delete images": every image of the account flagged deleted, private and
	// locked. Nothing here serves one afterwards — not even to its owner — and nobody else's
	// image is touched.
	test('an account’s images marked deleted leave every image read, the owner’s included', async () => {
		const mine = [
			await createImage(env.DB, { imageName: 'grief/a.jpg', playerId: 7770, roomId: 7771 }),
			await createImage(env.DB, { imageName: 'grief/b.jpg', playerId: 7770, accessibility: 0 }),
			await createImage(env.DB, { imageName: 'grief/thumb.jpg', playerId: 7770, type: 4 }),
		]
		const theirs = await createImage(env.DB, {
			imageName: 'grief/bystander.jpg',
			playerId: 7772,
			roomId: 7771,
			taggedPlayerIds: [7770],
		})
		await env.IMAGES.put('grief/a.jpg', new Uint8Array([1, 2, 3]))

		const owner = await bearer('7770')
		const names = async (path: string, headers: Record<string, string> = owner) =>
			(
				(await (await exports.default.fetch(`${ORIGIN}${path}`, { headers })).json()) as Array<{
					ImageName: string
				}>
			).map((i) => i.ImageName)
		const reads = [
			'/api/images/v4/player/7770?skip=0&take=50',
			'/api/images/v3/feed/player/7770?skip=0&take=50',
			'/api/images/v4/room/7771?skip=0&take=50',
			`/api/images/v5/bulk?ids=${[...mine, theirs].map((i) => i.Id).join(',')}`,
		]
		// Before: the owner sees their own two photos (the private one too) wherever a list
		// is theirs, and the bystander's wherever it is public.
		expect((await names(reads[0])).sort()).toEqual(['grief/a.jpg', 'grief/b.jpg'])

		expect(await markPlayerImagesDeleted(env.DB, 7770)).toBe(3)
		// Again marks nothing: they are already deleted.
		expect(await markPlayerImagesDeleted(env.DB, 7770)).toBe(0)

		// Stored: deleted, private and locked, every one — and the bystander's as it was.
		for (const image of mine) {
			const stored = await getImageByName(env.DB, image.ImageName, { includeDeleted: true })
			expect(stored).toMatchObject({ Deleted: true, Accessibility: 0, AccessibilityLocked: true })
		}
		expect(await getImageByName(env.DB, theirs.ImageName)).toMatchObject({
			Accessibility: 1,
			AccessibilityLocked: false,
		})
		expect(await getImageByName(env.DB, theirs.ImageName)).not.toHaveProperty('Deleted')

		// Every list: none of the account's images, to the owner or anyone; the bystander's
		// photo is still in the ones it belongs to (the room, the owner's tagged-in feed).
		expect(await names(reads[0])).toEqual([])
		expect(await names(reads[1])).toEqual(['grief/bystander.jpg'])
		expect(await names(reads[2])).toEqual(['grief/bystander.jpg'])
		expect(await names(reads[3])).toEqual(['grief/bystander.jpg'])
		expect(await names(reads[0], await bearer('7772'))).toEqual([])

		// The single lookups are a 404, for the owner and for staff alike.
		for (const headers of [owner, await bearer('7773', ['moderator'])]) {
			for (const path of ['/api/images/v6?name=grief/a.jpg', `/api/images/v6/${mine[0].Id}`]) {
				expect((await exports.default.fetch(`${ORIGIN}${path}`, { headers })).status).toBe(404)
			}
		}

		// The owner cannot make one public again, or caption it.
		expect(
			(
				await postImageJson('/api/images/v2/modifyaccessibility', owner, {
					ImageName: 'grief/a.jpg',
					Accessibility: 1,
				})
			).status
		).toBe(404)
		expect(
			(
				await postImageJson('/api/images/v1/modifydescription', owner, {
					ImageName: 'grief/a.jpg',
					Description: 'still here',
				})
			).status
		).toBe(404)
		expect(
			(await getImageByName(env.DB, 'grief/a.jpg', { includeDeleted: true }))!.Accessibility
		).toBe(0)

		// `img`'s check: answered for the deleted names only, from the partial index.
		expect(await isImageNameDeleted(env.DB, 'grief/a.jpg')).toBe(true)
		expect(await isImageNameDeleted(env.DB, 'grief/bystander.jpg')).toBe(false)
		expect(await isImageNameDeleted(env.DB, 'grief/never-uploaded.jpg')).toBe(false)

		// It can still be deleted for real.
		expect(
			(await postImageJson('/api/images/v1/deletesaved', owner, { ImageName: 'grief/a.jpg' }))
				.status
		).toBe(200)
		expect(await getImageByName(env.DB, 'grief/a.jpg', { includeDeleted: true })).toBeNull()
		expect(await env.IMAGES.get('grief/a.jpg')).toBeNull()
	})

	test('POST /api/images/v1/modifydescription sets the owner’s caption and gates on the owner', async () => {
		const ImageName = 'sharecamera/2026-09-13/caption-me.jpg'
		await seedOwnedImage(8103, ImageName)
		const path = '/api/images/v1/modifydescription'

		// No token → 401; a different account → 403; the caption is untouched.
		expect((await postImageJson(path, {}, { ImageName, Description: 'x' })).status).toBe(401)
		expect(
			(await postImageJson(path, await bearer('43'), { ImageName, Description: 'x' })).status
		).toBe(403)
		expect((await getImageByName(env.DB, ImageName))!.Description).toBeNull()

		// Unknown image → 404; a non-string description or no name → 400.
		const owner = await bearer('42')
		expect(
			(await postImageJson(path, owner, { ImageName: 'sharecamera/nope.jpg', Description: 'x' }))
				.status
		).toBe(404)
		expect((await postImageJson(path, owner, { ImageName, Description: 5 })).status).toBe(400)
		expect((await postImageJson(path, owner, { Description: 'x' })).status).toBe(400)

		// Owner → 200 and the caption is stored; the rest of the record is untouched.
		const res = await postImageJson(path, owner, { ImageName, Description: 'tet' })
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true })
		const after = await getImageByName(env.DB, ImageName)
		expect(after!.Description).toBe('tet')
		expect(after!.Accessibility).toBe(1)
		expect(after!.PlayerId).toBe(42)

		// An empty description clears the caption back to null.
		expect((await postImageJson(path, owner, { ImageName, Description: '' })).status).toBe(200)
		expect((await getImageByName(env.DB, ImageName))!.Description).toBeNull()

		// 280 characters is the client's cap: exactly 280 is stored, 281 is refused untouched.
		const max = 'a'.repeat(280)
		expect((await postImageJson(path, owner, { ImageName, Description: max })).status).toBe(200)
		expect((await getImageByName(env.DB, ImageName))!.Description).toBe(max)
		expect((await postImageJson(path, owner, { ImageName, Description: `${max}b` })).status).toBe(
			400
		)
		expect((await getImageByName(env.DB, ImageName))!.Description).toBe(max)
	})

	test('POST /api/images/v4/uploadsaved 401s without a bearer token', async () => {
		const fd = new FormData()
		fd.append('image', new File([new Uint8Array([1, 2, 3])], 'avatar.png', { type: 'image/png' }))
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			body: fd,
		})
		expect(res.status).toBe(401)
	})

	test('POST /api/images/v4/uploadsaved 400s without a file', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
			method: 'POST',
			headers: { ...(await bearer()), 'Content-Type': 'application/x-www-form-urlencoded' },
			body: 'foo=bar',
		})
		expect(res.status).toBe(400)
	})

	test('POST /api/images/v4/uploadsaved rejects an oversized image before storing it', async () => {
		const previous = env.MAX_API_UPLOAD_BYTES
		env.MAX_API_UPLOAD_BYTES = '3'
		try {
			const objectsBefore = (await env.IMAGES.list()).objects.length
			const fd = new FormData()
			fd.append('image', new File([new Uint8Array(4)], 'large.png', { type: 'image/png' }))
			const res = await exports.default.fetch(`${ORIGIN}/api/images/v4/uploadsaved`, {
				method: 'POST',
				headers: await bearer('42'),
				body: fd,
			})
			expect(res.status).toBe(413)
			expect(await res.json()).toEqual({ error: 'image exceeds the 3-byte upload limit' })
			expect((await env.IMAGES.list()).objects).toHaveLength(objectsBefore)
		} finally {
			env.MAX_API_UPLOAD_BYTES = previous
		}
	})

	test('GET /api/images/v4/room/:id returns a public room feed, filtered/sorted/paginated', async () => {
		// Seed images in room 54: two public (one with more cheers, of different
		// types), one private (hidden), and one in another room (excluded).
		const seed = (img: Partial<SavedImage> & { Id: number }) =>
			env.DB.prepare('INSERT INTO image (data) VALUES (?1)').bind(
				JSON.stringify({
					Type: 1,
					Accessibility: 1,
					AccessibilityLocked: false,
					ImageName: `img${img.Id}.jpg`,
					Description: null,
					PlayerId: 42,
					TaggedPlayerIds: [],
					RoomId: 54,
					PlayerEventId: null,
					CreatedAt: '2026-01-01T00:00:00.000Z',
					CheerCount: 0,
					CommentCount: 0,
					...img,
				})
			)
		await env.DB.batch([
			seed({ Id: 101, CheerCount: 5, CreatedAt: '2026-02-01T00:00:00.000Z' }),
			seed({ Id: 102, CheerCount: 9, CreatedAt: '2026-01-15T00:00:00.000Z', Type: 3 }),
			seed({ Id: 103, Accessibility: 0 }), // private → hidden from the public feed
			seed({ Id: 104, RoomId: 99 }), // different room → excluded
		])

		// sort=1 → most cheered first (102 has 9, 101 has 5).
		const top = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/room/54?sort=1&filter=0&take=100&skip=0`)
		).json()) as SavedImage[]
		expect(top.map((i) => i.Id)).toEqual([102, 101])

		// sort=0 → newest first (101 is more recent than 102).
		const newest = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/room/54?sort=0`)
		).json()) as SavedImage[]
		expect(newest.map((i) => i.Id)).toEqual([101, 102])

		// filter=1 (ShareCamera) drops the Type-3 image (102).
		const filtered = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/room/54?filter=1`)
		).json()) as SavedImage[]
		expect(filtered.map((i) => i.Id)).toEqual([101])

		// take/skip paginate.
		const page = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/room/54?sort=1&take=1&skip=1`)
		).json()) as SavedImage[]
		expect(page.map((i) => i.Id)).toEqual([101])

		// A room with no images → empty array.
		expect(
			await (await exports.default.fetch(`${ORIGIN}/api/images/v4/room/12345`)).json()
		).toEqual([])
	})

	test('GET /api/images/v4/player/:id and v3/feed/player/:id return the player photos + feed', async () => {
		const seed = (img: Partial<SavedImage> & { Id: number }) =>
			env.DB.prepare('INSERT INTO image (data) VALUES (?1)').bind(
				JSON.stringify({
					Type: 1,
					Accessibility: 1,
					AccessibilityLocked: false,
					ImageName: `p${img.Id}.jpg`,
					Description: null,
					PlayerId: 700,
					TaggedPlayerIds: [],
					RoomId: null,
					PlayerEventId: null,
					CreatedAt: '2026-01-01T00:00:00.000Z',
					CheerCount: 0,
					CommentCount: 0,
					...img,
				})
			)
		await env.DB.batch([
			// Player 700's own photos (newest last so ordering is exercised).
			seed({ Id: 201, PlayerId: 700, CreatedAt: '2026-03-01T00:00:00.000Z' }),
			seed({ Id: 202, PlayerId: 700, CreatedAt: '2026-04-01T00:00:00.000Z' }),
			seed({ Id: 203, PlayerId: 700, Accessibility: 0 }), // private → hidden
			// Taken by someone else, but player 700 is tagged in it → feed only.
			seed({
				Id: 204,
				PlayerId: 999,
				TaggedPlayerIds: [700],
				CreatedAt: '2026-05-01T00:00:00.000Z',
			}),
			// Unrelated to 700 → in neither.
			seed({ Id: 205, PlayerId: 999, TaggedPlayerIds: [111] }),
			// 700's outfit thumbnail: an image under their id, but not a photo → in neither,
			// not even in their own view (207 is private, as the client stores such things).
			seed({ Id: 200, PlayerId: 700, Type: 2, CreatedAt: '2026-06-01T00:00:00.000Z' }),
			seed({ Id: 207, PlayerId: 700, Type: 3, Accessibility: 0 }),
		])

		// The lists serve the client's ImagesPlayer projection: the id and type are
		// SavedImageId/SavedImageType, and TaggedPlayerIds isn't part of it.
		type ImagesPlayer = { SavedImageId: number; SavedImageType: number; ImageName: string }

		// v4/player → only photos 700 *took*, public, newest first.
		const mine = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/player/700`)
		).json()) as ImagesPlayer[]
		expect(mine.map((i) => i.SavedImageId)).toEqual([202, 201])
		expect(mine[0]).toEqual({
			Accessibility: 1,
			AccessibilityLocked: false,
			CheerCount: 0,
			CommentCount: 0,
			CreatedAt: '2026-04-01T00:00:00.000Z',
			Description: null,
			ImageName: 'p202.jpg',
			PlayerEventId: null,
			PlayerId: 700,
			RoomId: null,
			SavedImageId: 202,
			SavedImageType: 1,
		})

		// take paginates.
		const one = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/player/700?take=1`)
		).json()) as ImagesPlayer[]
		expect(one.map((i) => i.SavedImageId)).toEqual([202])

		// v5/player is the same list with a sort option (0 = newest first).
		const sorted = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v5/player/700?sort=0`)
		).json()) as ImagesPlayer[]
		expect(sorted.map((i) => i.SavedImageId)).toEqual([202, 201])

		// v3/feed/player → photos taken *or* tagged in, newest first (204 is newest).
		const feed = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v3/feed/player/700?take=100`)
		).json()) as ImagesPlayer[]
		expect(feed.map((i) => i.SavedImageId)).toEqual([204, 202, 201])

		// A player with no photos → empty array on both.
		expect(
			await (await exports.default.fetch(`${ORIGIN}/api/images/v4/player/424242`)).json()
		).toEqual([])
		expect(
			await (await exports.default.fetch(`${ORIGIN}/api/images/v3/feed/player/424242`)).json()
		).toEqual([])

		// The owner's view: 700 asking for their own list gets the private 203 too, on v4,
		// v5 and the feed alike. 203 has the seed's default CreatedAt (January), so it sorts
		// last — the private photo takes its place in the order, it isn't pinned anywhere.
		const own = await bearer('700')
		for (const path of ['v4/player/700', 'v5/player/700?sort=0']) {
			const list = (await (
				await exports.default.fetch(`${ORIGIN}/api/images/${path}`, { headers: own })
			).json()) as Array<ImagesPlayer & { Accessibility: number }>
			expect(list.map((i) => i.SavedImageId)).toEqual([202, 201, 203])
			expect(list[2]?.Accessibility).toBe(0)
		}
		const ownFeed = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v3/feed/player/700`, { headers: own })
		).json()) as ImagesPlayer[]
		expect(ownFeed.map((i) => i.SavedImageId)).toEqual([204, 202, 201, 203])

		// Being tagged in someone else's private photo does NOT surface it in the feed —
		// the taker decides its privacy, not the tag.
		await seed({ Id: 206, PlayerId: 999, TaggedPlayerIds: [700], Accessibility: 0 }).run()
		const ownFeedAgain = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v3/feed/player/700`, { headers: own })
		).json()) as ImagesPlayer[]
		expect(ownFeedAgain.map((i) => i.SavedImageId)).not.toContain(206)

		// Anyone else's token — a friend, staff — is the public list, same as no token.
		const other = await bearer('999', ['developer', 'moderator'])
		const asOther = (await (
			await exports.default.fetch(`${ORIGIN}/api/images/v4/player/700`, { headers: other })
		).json()) as ImagesPlayer[]
		expect(asOther.map((i) => i.SavedImageId)).toEqual([202, 201])

		// A garbage token isn't a 401 on a public list; it reads as nobody.
		const junk = await exports.default.fetch(`${ORIGIN}/api/images/v4/player/700`, {
			headers: { Authorization: 'Bearer not.a.jwt' },
		})
		expect(junk.status).toBe(200)
		expect(((await junk.json()) as ImagesPlayer[]).map((i) => i.SavedImageId)).toEqual([202, 201])
	})
})

describe('relationships', () => {
	// RelationshipType: 0 None, 1 FriendRequestSent, 2 FriendRequestReceived, 3 Friend.
	type Rel = { PlayerID: number; RelationshipType: number; Favorited: number }

	// Call a relationship mutation as `sub`, targeting `playerId` — the real client
	// shape: a GET with the target in `?id=`.
	async function mutate(path: string, sub: string, playerId: number) {
		return exports.default.fetch(`${ORIGIN}${path}?id=${playerId}`, {
			headers: await bearer(sub),
		})
	}

	// Fetch `sub`'s relationships, projected from their point of view.
	async function relationships(sub: string): Promise<Rel[]> {
		const res = await exports.default.fetch(`${ORIGIN}/api/relationships/v2/get`, {
			headers: await bearer(sub),
		})
		return (await res.json()) as Rel[]
	}

	// Standard ack the flag endpoints (favorite/ignore/mute + inverses) now return —
	// the relationship detail rides a RelationshipChanged hub notification instead.
	const ACK = { Success: true, Message: '' }

	// The notify DO is stubbed to record every notifyPlayer call (see vitest.config).
	type Notification = {
		playerId: number
		notificationType: number
		data: { PlayerID: number; RelationshipType: number; Favorited: number; Ignored: number }
	}
	const hub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')

	/** Drop everything the hub stub has recorded so far. */
	async function resetNotifications() {
		await hub().fetch('http://do/all', { method: 'DELETE' })
	}

	/** Every notification pushed since the last reset, in order. */
	async function sentNotifications(): Promise<Notification[]> {
		return (await (await hub().fetch('http://do/all')).json()) as Notification[]
	}

	// POST a flag mutation the real client way (form body `PlayerId=<id>`), returning
	// the parsed ack body.
	async function ackFlag(path: string, sub: string, playerId: number) {
		return (await (
			await exports.default.fetch(`${ORIGIN}${path}`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/x-www-form-urlencoded' },
				body: `PlayerId=${playerId}`,
			})
		).json()) as { Success: boolean; Message: string }
	}

	// A player's own-side flags read straight from the relationship row — the flag
	// endpoints return only an ack, so the effect is verified against the row itself.
	async function ownFlags(playerId: number, otherId: number) {
		const row = (await env.DB.prepare(
			`SELECT requester_id, requester_favorited, requester_ignored, requester_muted,
			        target_favorited, target_ignored, target_muted
			 FROM relationship
			 WHERE (requester_id = ?1 AND target_id = ?2) OR (requester_id = ?2 AND target_id = ?1)`
		)
			.bind(playerId, otherId)
			.first()) as Record<string, number> | null
		if (!row) return null
		const isRequester = row.requester_id === playerId
		return {
			Favorited: isRequester ? row.requester_favorited : row.target_favorited,
			Ignored: isRequester ? row.requester_ignored : row.target_ignored,
			Muted: isRequester ? row.requester_muted : row.target_muted,
		}
	}

	test('GET /api/relationships/v2/get is auth-gated', async () => {
		expect((await exports.default.fetch(`${ORIGIN}/api/relationships/v2/get`)).status).toBe(401)
	})

	test('mutations are auth-gated', async () => {
		for (const path of [
			'/api/relationships/v2/sendfriendrequest',
			'/api/relationships/v2/acceptfriendrequest',
			'/api/relationships/v2/removefriend',
			'/api/relationships/v2/addfriend',
			'/api/relationships/v1/ignore',
			'/api/relationships/v1/mute',
			'/api/relationships/v1/favorite',
			'/api/relationships/v1/unfavorite',
		]) {
			const res = await exports.default.fetch(`${ORIGIN}${path}?id=1`)
			expect(res.status).toBe(401)
		}
	})

	test('send → the two sides see Sent / Received; accept → both Friend; remove → gone', async () => {
		// 500 sends 501 a request.
		const sent = (await (
			await mutate('/api/relationships/v2/sendfriendrequest', '500', 501)
		).json()) as Rel
		expect(sent).toMatchObject({ PlayerID: 501, RelationshipType: 1 })

		// 500 sees it as Sent (1); 501 sees the mirror as Received (2).
		expect(await relationships('500')).toEqual([
			{ PlayerID: 501, RelationshipType: 1, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
		expect(await relationships('501')).toEqual([
			{ PlayerID: 500, RelationshipType: 2, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])

		// 501 accepts → both are Friends (3).
		const accepted = (await (
			await mutate('/api/relationships/v2/acceptfriendrequest', '501', 500)
		).json()) as Rel
		expect(accepted).toMatchObject({ PlayerID: 500, RelationshipType: 3 })
		expect(await relationships('500')).toEqual([
			{ PlayerID: 501, RelationshipType: 3, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
		expect(await relationships('501')).toEqual([
			{ PlayerID: 500, RelationshipType: 3, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])

		// 500 removes → both sides drop to None. The row is kept (that's where the
		// per-side flags live), so v2/get still reports the pair, now as None (0).
		expect((await mutate('/api/relationships/v2/removefriend', '500', 501)).status).toBe(200)
		expect(await relationships('500')).toEqual([
			{ PlayerID: 501, RelationshipType: 0, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
		expect(await relationships('501')).toEqual([
			{ PlayerID: 500, RelationshipType: 0, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
	})

	test('removefriend keeps the caller’s ignore flag', async () => {
		// 760 befriends 761 then ignores them; dropping the friendship must not
		// un-ignore them (the flag lives on the row the removal downgrades to None).
		await mutate('/api/relationships/v2/addfriend', '760', 761)
		await ackFlag('/api/relationships/v1/ignore', '760', 761)
		await mutate('/api/relationships/v2/removefriend', '760', 761)
		expect(await ownFlags(760, 761)).toMatchObject({ Ignored: 1 })
		expect(await relationships('760')).toEqual([
			{ PlayerID: 761, RelationshipType: 0, Favorited: 0, Ignored: 1, Muted: 0, VoiceVolume: 100 },
		])
	})

	test('addfriend makes them friends directly', async () => {
		const res = (await (await mutate('/api/relationships/v2/addfriend', '510', 511)).json()) as Rel
		expect(res).toMatchObject({ PlayerID: 511, RelationshipType: 3 })
		expect(await relationships('511')).toEqual([
			{ PlayerID: 510, RelationshipType: 3, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
	})

	test('crossing friend requests become a friendship', async () => {
		await mutate('/api/relationships/v2/sendfriendrequest', '520', 521)
		// 521 sends back to 520 → the crossing requests resolve to Friend for both.
		const crossed = (await (
			await mutate('/api/relationships/v2/sendfriendrequest', '521', 520)
		).json()) as Rel
		expect(crossed).toMatchObject({ PlayerID: 520, RelationshipType: 3 })
		expect(await relationships('520')).toEqual([
			{ PlayerID: 521, RelationshipType: 3, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
	})

	test('a self-targeted request is rejected', async () => {
		expect((await mutate('/api/relationships/v2/sendfriendrequest', '530', 530)).status).toBe(400)
	})

	test('v1 ignore/mute set the caller’s own side of the relationship', async () => {
		type FullRel = { PlayerID: number; RelationshipType: number; Ignored: number; Muted: number }

		// 700 ignores 701 with no prior relationship → a bare None row, the caller's side
		// flagged. The response is now just the ack; the flag is verified on the row.
		expect(await ackFlag('/api/relationships/v1/ignore', '700', 701)).toEqual(ACK)
		expect(await ownFlags(700, 701)).toMatchObject({ Ignored: 1, Muted: 0 })
		// 700 then mutes 701 → same row, mute added, the earlier ignore preserved.
		expect(await ackFlag('/api/relationships/v1/mute', '700', 701)).toEqual(ACK)
		expect(await ownFlags(700, 701)).toMatchObject({ Ignored: 1, Muted: 1 })

		// The tricky case: the caller is the row's TARGET. 710 sends 711 a request
		// (710 = requester); 711 ignoring 710 must flag the target side, not the requester's.
		await mutate('/api/relationships/v2/sendfriendrequest', '710', 711)
		expect(await ackFlag('/api/relationships/v1/ignore', '711', 710)).toEqual(ACK)
		// 711 sees 710's request as Received (2) with their own Ignored set.
		expect((await relationships('711')) as unknown as FullRel[]).toEqual([
			expect.objectContaining({ PlayerID: 710, RelationshipType: 2, Ignored: 1 }),
		])
		// 710's own side is untouched — the requester never ignored anyone.
		expect((await relationships('710')) as unknown as FullRel[]).toEqual([
			expect.objectContaining({ PlayerID: 711, RelationshipType: 1, Ignored: 0 }),
		])
	})

	test('v1 unignore/unmute clear the caller’s own flags independently', async () => {
		// 800 ignores and mutes 801 (bare None row, both flags on the caller's side).
		await ackFlag('/api/relationships/v1/ignore', '800', 801)
		await ackFlag('/api/relationships/v1/mute', '800', 801)
		expect(await ownFlags(800, 801)).toMatchObject({ Ignored: 1, Muted: 1 })
		// unignore clears only Ignored; the mute is left in place.
		expect(await ackFlag('/api/relationships/v1/unignore', '800', 801)).toEqual(ACK)
		expect(await ownFlags(800, 801)).toMatchObject({ Ignored: 0, Muted: 1 })
		// unmute then clears Muted too.
		expect(await ackFlag('/api/relationships/v1/unmute', '800', 801)).toEqual(ACK)
		expect(await ownFlags(800, 801)).toMatchObject({ Ignored: 0, Muted: 0 })
	})

	test('v1 favorite/unfavorite toggle the caller’s own side, leaving the friendship intact', async () => {
		// 720 and 721 are friends; 720 favorites 721 — the real client shape, a GET with `?id=`.
		await mutate('/api/relationships/v2/addfriend', '720', 721)
		expect(await (await mutate('/api/relationships/v1/favorite', '720', 721)).json()).toEqual(ACK)
		// 720's own side is favorited; the friendship is intact.
		expect(await relationships('720')).toEqual([
			{ PlayerID: 721, RelationshipType: 3, Favorited: 1, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
		// Favoriting is one-sided: 721 does not see themselves as having favorited 720.
		expect(await relationships('721')).toEqual([
			{ PlayerID: 720, RelationshipType: 3, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])

		// Unfavorite clears the flag but keeps the friendship.
		expect(await (await mutate('/api/relationships/v1/unfavorite', '720', 721)).json()).toEqual(ACK)
		expect(await relationships('720')).toEqual([
			{ PlayerID: 721, RelationshipType: 3, Favorited: 0, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
	})

	test('favoriting a player you have no relationship with is allowed', async () => {
		// Mirrors ignore/mute: a bare None row is created with the caller's side flagged.
		expect(await (await mutate('/api/relationships/v1/favorite', '730', 731)).json()).toEqual(ACK)
		expect(await ownFlags(730, 731)).toMatchObject({ Favorited: 1 })
		// The bare None row is reported by v2/get — it carries the flag.
		expect(await relationships('730')).toEqual([
			{ PlayerID: 731, RelationshipType: 0, Favorited: 1, Ignored: 0, Muted: 0, VoiceVolume: 100 },
		])
	})

	test('updateVoiceVolume sets the caller’s own side and survives friend-graph changes', async () => {
		const setVolume = async (sub: string, body: unknown) =>
			exports.default.fetch(`${ORIGIN}/api/relationships/v2/updateVoiceVolume`, {
				method: 'POST',
				headers: { ...(await bearer(sub)), 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
			})
		const flags = { Favorited: 0, Ignored: 0, Muted: 0 }

		// No prior relationship → a bare None row; only the caller's side changes.
		const res = await setVolume('830', { PlayerId: 831, VoiceVolume: 150 })
		expect(res.status).toBe(200)
		const expected = { PlayerID: 831, RelationshipType: 0, ...flags, VoiceVolume: 150 }
		expect(await res.json()).toEqual(expected)
		expect(await relationships('830')).toEqual([expected])
		expect(await relationships('831')).toEqual([
			{ PlayerID: 830, RelationshipType: 0, ...flags, VoiceVolume: 100 },
		])

		// The other side sets its own, clamped; a request from 831 swaps the row's
		// requester, and each volume stays with its player.
		expect(await (await setVolume('831', { PlayerId: 830, VoiceVolume: 255 })).json()).toEqual({
			PlayerID: 830,
			RelationshipType: 0,
			...flags,
			VoiceVolume: 200,
		})
		await mutate('/api/relationships/v2/sendfriendrequest', '831', 830)
		expect(await relationships('830')).toEqual([{ ...expected, RelationshipType: 2 }])
		expect(await relationships('831')).toEqual([
			{ PlayerID: 830, RelationshipType: 1, ...flags, VoiceVolume: 200 },
		])

		// 0 is a real volume, not a missing one.
		expect(await (await setVolume('830', { PlayerId: 831, VoiceVolume: 0 })).json()).toMatchObject({
			VoiceVolume: 0,
		})

		for (const bad of [
			{ PlayerId: 830, VoiceVolume: 50 },
			{ VoiceVolume: 50 },
			{ PlayerId: 831 },
			{ PlayerId: 831, VoiceVolume: 'loud' },
			null,
		]) {
			expect((await setVolume('830', bad)).status).toBe(400)
		}
		const anon = await exports.default.fetch(`${ORIGIN}/api/relationships/v2/updateVoiceVolume`, {
			method: 'POST',
			body: '{}',
		})
		expect(anon.status).toBe(401)
	})

	test('a self-targeted favorite is rejected', async () => {
		expect((await mutate('/api/relationships/v1/favorite', '740', 740)).status).toBe(400)
	})

	test('a flag change pushes a RelationshipChanged notification with the relationship', async () => {
		// The relationship detail now rides a hub notification instead of the response.
		// The notify DO is stubbed to record its last notifyPlayer call (see vitest.config).
		await ackFlag('/api/relationships/v1/favorite', '750', 751)
		const res = await env.RECFLARE_NOTIFICATIONS_HUB.getByName('global').fetch('http://do/last')
		const last = (await res.json()) as {
			playerId: number
			notificationType: number
			data: { PlayerID: number; Favorited: number; RelationshipType: number }
		}
		expect(last.playerId).toBe(750) // sent to the caller
		expect(last.notificationType).toBe(1) // NotificationType.RelationshipChanged
		expect(last.data).toMatchObject({ PlayerID: 751, Favorited: 1, RelationshipType: 0 })
	})

	test('sendfriendrequest notifies both players with their own projection', async () => {
		await resetNotifications()
		await mutate('/api/relationships/v2/sendfriendrequest', '770', 771)

		// Both sides hear about it, each seeing the other player and their own side's
		// type: the sender Sent (1), the recipient Received (2). The target ALSO gets the
		// request itself as a FriendInvite (4) message — that is what the client shows.
		const sent = await sentNotifications()
		expect(sent).toHaveLength(3)
		expect(sent.slice(0, 2)).toEqual([
			{
				playerId: 770,
				notificationType: 1,
				data: {
					PlayerID: 771,
					RelationshipType: 1,
					Favorited: 0,
					Ignored: 0,
					Muted: 0,
					VoiceVolume: 100,
				},
			},
			{
				playerId: 771,
				notificationType: 1,
				data: {
					PlayerID: 770,
					RelationshipType: 2,
					Favorited: 0,
					Ignored: 0,
					Muted: 0,
					VoiceVolume: 100,
				},
			},
		])
		expect(sent[2]?.playerId).toBe(771)
		expect(sent[2]?.notificationType).toBe(2) // NotificationType.MessageReceived
		expect(sent[2]?.data).toMatchObject({ FromPlayerId: 770, ToPlayerId: 771, Type: 4, Data: null })

		// The message is stored under the same id, so an offline target finds it on login.
		const frameId = (sent[2]?.data as unknown as { Id: number }).Id
		expect(frameId).toBeGreaterThan(0)
		const inbox = (await (
			await exports.default.fetch(`${ORIGIN}/api/messages/v2/get`, { headers: await bearer('771') })
		).json()) as Array<{ Id: number; FromPlayerId: number; Type: number }>
		expect(inbox.find((m) => m.Id === frameId)).toMatchObject({ FromPlayerId: 770, Type: 4 })
	})

	test('a re-sent request says nothing; a crossing request tells the requester it was accepted', async () => {
		await mutate('/api/relationships/v2/sendfriendrequest', '772', 773)
		await resetNotifications()
		// Re-sending an outstanding request is a no-op: nothing is pushed at all.
		await mutate('/api/relationships/v2/sendfriendrequest', '772', 773)
		expect(await sentNotifications()).toEqual([])
		// The crossing request auto-accepts: both hear Friend, and the ORIGINAL requester
		// (772) is told their request was accepted rather than asked anything.
		await mutate('/api/relationships/v2/sendfriendrequest', '773', 772)
		const sent = await sentNotifications()
		expect(sent).toHaveLength(3)
		expect(sent.slice(0, 2).every((n) => n.notificationType === 1)).toBe(true)
		expect(sent[2]?.playerId).toBe(772)
		expect(sent[2]?.notificationType).toBe(2) // NotificationType.MessageReceived
		expect(sent[2]?.data).toMatchObject({ FromPlayerId: 773, ToPlayerId: 772, Type: 40 })
	})

	test('accepting notifies both players as Friend', async () => {
		await mutate('/api/relationships/v2/sendfriendrequest', '780', 781)
		await resetNotifications()
		await mutate('/api/relationships/v2/acceptfriendrequest', '781', 780)

		const all = await sentNotifications()
		expect(all).toHaveLength(3)
		// The requester also gets the acceptance as a FriendRequestAccepted (40) message.
		expect(all[2]?.playerId).toBe(780)
		expect(all[2]?.notificationType).toBe(2) // NotificationType.MessageReceived
		expect(all[2]?.data).toMatchObject({ FromPlayerId: 781, ToPlayerId: 780, Type: 40, Data: null })
		const sent = all.slice(0, 2)
		// Friend (3) is symmetric, so both sides see the same type, each pointing at the other.
		expect(sent).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					playerId: 780,
					data: expect.objectContaining({ PlayerID: 781, RelationshipType: 3 }),
				}),
				expect.objectContaining({
					playerId: 781,
					data: expect.objectContaining({ PlayerID: 780, RelationshipType: 3 }),
				}),
			])
		)
	})

	test('removefriend notifies both players with None', async () => {
		await mutate('/api/relationships/v2/addfriend', '790', 791)
		await resetNotifications()
		await mutate('/api/relationships/v2/removefriend', '790', 791)

		const sent = await sentNotifications()
		expect(sent).toHaveLength(2)
		expect(sent.map((n) => n.playerId).sort((a, b) => a - b)).toEqual([790, 791])
		for (const n of sent) expect(n.data.RelationshipType).toBe(0)
	})

	test('a no-op friend request notifies nobody', async () => {
		await mutate('/api/relationships/v2/sendfriendrequest', '810', 811)
		await resetNotifications()

		// Re-sending an already-outstanding request writes nothing, so nothing is pushed.
		await mutate('/api/relationships/v2/sendfriendrequest', '810', 811)
		expect(await sentNotifications()).toEqual([])

		// Likewise accepting something that isn't pending (810 has no request to accept).
		await mutate('/api/relationships/v2/acceptfriendrequest', '810', 811)
		expect(await sentNotifications()).toEqual([])
	})

	test('crossing requests notify both players as Friend', async () => {
		await mutate('/api/relationships/v2/sendfriendrequest', '820', 821)
		await resetNotifications()
		// 821's request crosses 820's → an immediate friendship, both sides told.
		await mutate('/api/relationships/v2/sendfriendrequest', '821', 820)

		const sent = await sentNotifications()
		expect(sent).toHaveLength(3)
		for (const n of sent.slice(0, 2)) expect(n.data.RelationshipType).toBe(3)
		// ...and 820, whose request this crossed, is told it was accepted.
		expect(sent[2]).toMatchObject({ playerId: 820, notificationType: 2, data: { Type: 40 } })
	})
})

describe('friend online count', () => {
	// Presence is written by the `match` worker, so it's seeded straight into the table
	// here. `roomInstance` null is lobby presence — signed in, not in a room.
	async function setPresence(accountId: number, secondsLeft = PRESENCE_TTL_SECONDS) {
		await env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					accountId,
					roomInstance: null,
					statusVisibility: 0,
					deviceClass: 0,
					vrMovementMode: 0,
					platform: 0,
					appVersion: GAME_VERSION,
					expiresAt: Math.floor(Date.now() / 1000) + secondsLeft,
				})
			)
			.run()
	}

	async function friendOnlineCount(sub: string): Promise<number> {
		const res = await exports.default.fetch(`${ORIGIN}/api/messages/v1/friendOnlineStatus`, {
			method: 'POST',
			headers: await bearer(sub),
		})
		expect(res.status).toBe(200)
		const body = (await res.json()) as { success: boolean; value: { FriendsOnlineCount: number } }
		expect(body.success).toBe(true)
		return body.value.FriendsOnlineCount
	}

	// Make `a` and `b` friends the way the client does.
	async function befriend(a: string, b: number) {
		await exports.default.fetch(`${ORIGIN}/api/relationships/v2/addfriend?id=${b}`, {
			headers: await bearer(a),
		})
	}

	test('POST /api/messages/v1/friendOnlineStatus is auth-gated', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/messages/v1/friendOnlineStatus`, {
			method: 'POST',
		})
		expect(res.status).toBe(401)
	})

	test('counts only friends who are online, from either side of the row', async () => {
		// 900 is friends with 901 (as requester) and with 902 (as target).
		await befriend('900', 901)
		await befriend('902', 900)
		// A pending request and a stranger, both online — neither is a friendship.
		await exports.default.fetch(`${ORIGIN}/api/relationships/v2/sendfriendrequest?id=903`, {
			headers: await bearer('900'),
		})

		expect(await friendOnlineCount('900')).toBe(0)

		// Both friends online, plus noise: the caller themselves, the pending request, and
		// an unrelated player.
		await setPresence(900)
		await setPresence(901)
		await setPresence(902)
		await setPresence(903)
		await setPresence(904)
		expect(await friendOnlineCount('900')).toBe(2)

		// One friend goes offline; the other still counts.
		await env.DB.prepare('DELETE FROM presence WHERE account_id = ?1').bind(901).run()
		expect(await friendOnlineCount('900')).toBe(1)
	})

	test('expired presence does not count, and unfriending drops the count', async () => {
		await befriend('910', 911)
		await setPresence(911, -1)
		expect(await friendOnlineCount('910')).toBe(0)

		await setPresence(911)
		expect(await friendOnlineCount('910')).toBe(1)

		await exports.default.fetch(`${ORIGIN}/api/relationships/v2/removefriend?id=911`, {
			headers: await bearer('910'),
		})
		expect(await friendOnlineCount('910')).toBe(0)
	})

	test('a player with no relationships counts zero', async () => {
		expect(await friendOnlineCount('920')).toBe(0)
	})
})

describe('messages', () => {
	// The notify DO is stubbed to record every notifyPlayer call (see vitest.config).
	type Sent = {
		playerId: number
		notificationType: number
		// The frame carries the STORED message, so `Id` and `SentTime` come off the row.
		data: {
			Id: number
			FromPlayerId: number
			ToPlayerId: number
			SentTime: string
			Type: number
			Data: string | null
			RoomId: number | null
			PlayerEventId: number | null
		}
	}
	const hub = () => env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
	const pushed = async (): Promise<Sent[]> =>
		(await (await hub().fetch('http://do/all')).json()) as Sent[]

	const send = async (fields: Record<string, string>, headers?: Record<string, string>) => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		return exports.default.fetch(`${ORIGIN}/api/messages/v2/send`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
			body: new URLSearchParams(fields),
		})
	}

	// NotificationType.MessageReceived — the same frame the Coach broadcast uses.
	const MESSAGE_RECEIVED = 2

	/** One player's inbox, as the client reads it on login. */
	const inboxOf = async (playerId: string) =>
		(await (
			await exports.default.fetch(`${ORIGIN}/api/messages/v2/get`, {
				headers: await bearer(playerId),
			})
		).json()) as Array<{
			Id: number
			FromPlayerId: number
			ToPlayerId: number
			SentTime: string
			Type: number
			Data: string | null
		}>

	const del = async (body: unknown, headers?: Record<string, string>) =>
		exports.default.fetch(`${ORIGIN}/api/messages/v3/delete`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body),
		})

	test('POST /api/messages/v2/send pushes MessageReceived to the recipient', async () => {
		const res = await send({ ToPlayerId: '2', Type: '10', Data: '' }, await bearer('42'))
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		const sent = await pushed()
		expect(sent).toHaveLength(1)
		// Delivered to the recipient, not the sender.
		expect(sent[0]?.playerId).toBe(2)
		expect(sent[0]?.notificationType).toBe(MESSAGE_RECEIVED)
		// FromPlayerId is the token's subject, not a body field. The frame carries the
		// STORED message, so it has the row's Id and SentTime on it too.
		expect(sent[0]?.data).toMatchObject({
			FromPlayerId: 42,
			ToPlayerId: 2,
			Type: 10,
			Data: '',
			RoomId: null,
			PlayerEventId: null,
		})
		const frameId = sent[0]!.data.Id
		expect(frameId).toBeGreaterThan(0)

		// ...and the recipient reads the same message, under the same id, from their inbox.
		const inbox = await inboxOf('2')
		expect(inbox[0]).toMatchObject({ Id: frameId, FromPlayerId: 42, Type: 10, Data: '' })
	})

	test('POST /api/messages/v2/send strips astral characters and the escapes that spell them', async () => {
		const clover = '\\U0001F340'
		const res = await send(
			{
				ToPlayerId: '2',
				Type: '30',
				Data: `hi ${clover.repeat(8)}\u{1F340}\\uD83C\\uDF40 caf\\u00e9`,
			},
			await bearer('9703')
		)
		expect(res.status).toBe(200)
		// The accented-letter escape is not one of them and survives.
		expect((await pushed())[0]?.data).toMatchObject({ Type: 30, Data: 'hi  caf\\u00e9' })
		expect((await inboxOf('2'))[0]?.Data).toBe('hi  caf\\u00e9')
	})

	test('GET /api/messages/v2/get scrubs a message stored before the send did', async () => {
		await env.DB.prepare(
			`INSERT INTO notification (from_player_id, to_player_id, type, data, sent_time)
			 VALUES (42, 2, 30, ?1, ?2)`
		)
			.bind('\\U0001F340\\U0001F340 ok', new Date().toISOString())
			.run()
		expect((await inboxOf('2'))[0]?.Data).toBe(' ok')
	})

	test('POST /api/messages/v2/send refuses an eleventh message inside ten seconds', async () => {
		// Senders of their own: the budget is per sender and the tests here share a database.
		const auth = await bearer('9701')
		for (let i = 0; i < 10; i++) {
			expect((await send({ ToPlayerId: '2', Type: '30', Data: 'hi' }, auth)).status).toBe(200)
		}
		const res = await send({ ToPlayerId: '2', Type: '30', Data: 'hi' }, auth)
		expect(res.status).toBe(429)
		expect(await res.json()).toEqual({
			success: false,
			error: 'You are sending messages too quickly!',
		})
		expect(await pushed()).toHaveLength(0)
		// The bulk form shares the budget; another sender is unaffected.
		expect((await sendMultiple({ ToPlayerIds: [2], Type: 30, Data: '' }, auth)).status).toBe(429)
		expect(
			(await send({ ToPlayerId: '2', Type: '30', Data: 'hi' }, await bearer('9702'))).status
		).toBe(200)
	})

	test('POST /api/messages/v2/send defaults Data when omitted', async () => {
		const res = await send({ ToPlayerId: '2', Type: '11' }, await bearer('42'))
		expect(res.status).toBe(200)
		expect((await pushed())[0]?.data).toMatchObject({
			FromPlayerId: 42,
			ToPlayerId: 2,
			Type: 11,
			Data: '',
		})
	})

	test('POST /api/messages/v2/send refuses a missing or server-only Type, storing nothing', async () => {
		// 50 PlayerCheer, 100 CoachMessage, 5 VoteToKick, 4 FriendInvite: all minted by the
		// server from their own routes; a player posting one here would be forging it.
		for (const type of [undefined, '', 'nope', '0', '4', '5', '50', '100']) {
			const fields: Record<string, string> = { ToPlayerId: '9630' }
			if (type !== undefined) fields.Type = type
			const res = await send(fields, await bearer('42'))
			expect(res.status).toBe(400)
			expect(await res.json()).toEqual({ success: false, error: 'Invalid message type' })
			expect(await pushed()).toEqual([])
		}
		expect(await inboxOf('9630')).toEqual([])
	})

	test('POST /api/messages/v2/send 400s without a recipient, pushing nothing', async () => {
		const res = await send({ Type: '10' }, await bearer('42'))
		expect(res.status).toBe(400)
		expect(await res.json()).toEqual({ success: false, error: 'ToPlayerId is required' })
		expect(await pushed()).toEqual([])
	})

	test('POST /api/messages/v2/send is auth-gated', async () => {
		const res = await send({ ToPlayerId: '2', Type: '10' })
		expect(res.status).toBe(401)
		expect(await pushed()).toEqual([])
	})

	// The bulk form takes a JSON body, not the form encoding the single send uses.
	const sendMultiple = async (body: unknown, headers?: Record<string, string>) => {
		await hub().fetch('http://do/all', { method: 'DELETE' })
		return exports.default.fetch(`${ORIGIN}/api/messages/v1/sendMultiple`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...headers },
			body: JSON.stringify(body),
		})
	}

	test('POST /api/messages/v1/sendMultiple pushes one frame per recipient', async () => {
		const res = await sendMultiple(
			{ ToPlayerIds: [205, 206], Type: 30, Data: 'hi' },
			await bearer('42')
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// Each frame is addressed to its own recipient; the sender is the token's subject.
		const sent = await pushed()
		expect(sent.map((n) => n.playerId)).toEqual([205, 206])
		expect(sent.map((n) => n.notificationType)).toEqual([MESSAGE_RECEIVED, MESSAGE_RECEIVED])
		expect(sent[0]?.data).toMatchObject({ FromPlayerId: 42, ToPlayerId: 205, Type: 30, Data: 'hi' })
		expect(sent[1]?.data).toMatchObject({ FromPlayerId: 42, ToPlayerId: 206, Type: 30, Data: 'hi' })

		// One STORED message each, with ids of their own — not one message shared.
		const ids = sent.map((n) => n.data.Id)
		expect(new Set(ids).size).toBe(2)
		expect((await inboxOf('205'))[0]).toMatchObject({ Id: ids[0], Data: 'hi' })
		expect((await inboxOf('206'))[0]).toMatchObject({ Id: ids[1], Data: 'hi' })
	})

	test('POST /api/messages/v1/sendMultiple defaults Data, and de-duplicates ids', async () => {
		const res = await sendMultiple({ ToPlayerIds: [205, 205], Type: 10 }, await bearer('42'))
		expect(res.status).toBe(200)

		const sent = await pushed()
		expect(sent).toHaveLength(1)
		expect(sent[0]?.data).toMatchObject({ FromPlayerId: 42, ToPlayerId: 205, Type: 10, Data: '' })
	})

	test('POST /api/messages/v1/sendMultiple refuses a missing or server-only Type', async () => {
		for (const body of [
			{ ToPlayerIds: [205] },
			{ ToPlayerIds: [205], Type: 20 },
			{ ToPlayerIds: [205], Type: 50 },
		]) {
			const res = await sendMultiple(body, await bearer('42'))
			expect(res.status).toBe(400)
			expect(await res.json()).toEqual({ success: false, error: 'Invalid message type' })
			expect(await pushed()).toEqual([])
		}
	})

	test('POST /api/messages/v1/sendMultiple 400s with no usable recipient, pushing nothing', async () => {
		for (const body of [
			{ Type: 10 },
			{ ToPlayerIds: [], Type: 10 },
			{ ToPlayerIds: ['nope', 0], Type: 10 },
		]) {
			const res = await sendMultiple(body, await bearer('42'))
			expect(res.status).toBe(400)
			expect(await res.json()).toEqual({ success: false, error: 'ToPlayerIds is required' })
			expect(await pushed()).toEqual([])
		}
	})

	test('POST /api/messages/v1/sendMultiple is auth-gated', async () => {
		const res = await sendMultiple({ ToPlayerIds: [205], Type: 10 })
		expect(res.status).toBe(401)
		expect(await pushed()).toEqual([])
	})

	test('GET /api/messages/v2/get serves the caller’s inbox, newest first', async () => {
		// Two messages to 9600, one to somebody else — an inbox is the caller's own.
		await send({ ToPlayerId: '9600', Type: '30', Data: 'first' }, await bearer('42'))
		await send({ ToPlayerId: '9600', Type: '30', Data: 'second' }, await bearer('43'))
		await send({ ToPlayerId: '9601', Type: '30', Data: 'not yours' }, await bearer('42'))

		const inbox = await inboxOf('9600')
		expect(inbox.map((m) => m.Data)).toEqual(['second', 'first'])
		expect(inbox[0]).toMatchObject({ FromPlayerId: 43, ToPlayerId: 9600, Type: 30 })
		// Every message carries the full Message model, ids and all.
		expect(Date.parse(inbox[0].SentTime)).not.toBeNaN()
		expect(inbox.every((m) => m.Id > 0)).toBe(true)
		// The other player's message is not in it.
		expect(inbox.some((m) => m.Data === 'not yours')).toBe(false)
	})

	test('GET /api/messages/v2/get is auth-gated', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/messages/v2/get`)
		expect(res.status).toBe(401)
	})

	// These send as 9630 rather than 42: the send's burst limit is per sender, the tests in
	// this file share a database, and 42 has spent its ten by here.
	test('POST /api/messages/v3/delete removes only the caller’s messages', async () => {
		await send({ ToPlayerId: '9610', Type: '30', Data: 'keep' }, await bearer('9630'))
		await send({ ToPlayerId: '9610', Type: '30', Data: 'drop' }, await bearer('9630'))
		await send({ ToPlayerId: '9611', Type: '30', Data: 'someone else' }, await bearer('9630'))

		const before = await inboxOf('9610')
		const drop = before.find((m) => m.Data === 'drop')!
		const theirs = (await inboxOf('9611'))[0]

		// The caller deletes their own message, and takes a swing at another player's id
		// in the same call — an id names a message globally, so this must not reach it.
		const res = await del({ MessageIds: [drop.Id, theirs.Id] }, await bearer('9610'))
		expect(res.status).toBe(200)
		expect(await res.text()).toBe('')

		expect((await inboxOf('9610')).map((m) => m.Data)).toEqual(['keep'])
		expect((await inboxOf('9611')).map((m) => m.Data)).toEqual(['someone else'])
	})

	test('POST /api/messages/v3/delete takes a bare array, and shrugs off the rest', async () => {
		await send({ ToPlayerId: '9620', Type: '30', Data: 'bare' }, await bearer('9630'))
		const message = (await inboxOf('9620'))[0]

		// The client posts a bare array; the documented `{ MessageIds }` object works too.
		expect((await del([message.Id], await bearer('9620'))).status).toBe(200)
		expect(await inboxOf('9620')).toEqual([])

		// An unknown id, an empty list and a missing body are all an empty 200 — the client
		// removes its rows locally and re-reads the list either way.
		for (const body of [{ MessageIds: [1787377235629] }, { MessageIds: [] }, {}, []]) {
			const res = await del(body, await bearer('9620'))
			expect(res.status).toBe(200)
			expect(await res.text()).toBe('')
		}
	})

	test('POST /api/messages/v3/delete is auth-gated', async () => {
		expect((await del({ MessageIds: [1] })).status).toBe(401)
	})
})

describe('mutual friends', () => {
	// High, distinct ids so the friendships seeded here don't collide with the
	// relationship tests above.
	const CALLER = 800
	const OTHER = 801

	type Card = { AccountId: number; Username: string; DisplayName: string; ProfileImage: string }

	const mutuals = async (query: string, sub = String(CALLER)): Promise<Response> =>
		exports.default.fetch(`${ORIGIN}/api/relationships/mutualfriends${query}`, {
			headers: await bearer(sub),
		})

	beforeAll(async () => {
		const rel = (a: number, b: number, type = 3) =>
			env.DB.prepare(
				'INSERT INTO relationship (requester_id, target_id, relationship_type) VALUES (?1, ?2, ?3)'
			).bind(a, b, type)
		// 804 has no profileImage key at all — the projection must still answer a
		// string. 806 is deliberately given no account row.
		const account = (id: number, extra: Record<string, unknown>) =>
			env.DB.prepare('INSERT OR IGNORE INTO account (data) VALUES (?1)').bind(
				JSON.stringify({ accountId: id, username: `P${id}`, displayName: `Player ${id}`, ...extra })
			)

		await env.DB.batch([
			account(CALLER, { profileImage: 'p800.jpg' }),
			account(OTHER, { profileImage: 'p801.jpg' }),
			account(802, { profileImage: 'p802.jpg' }),
			account(803, { profileImage: 'p803.jpg' }),
			account(804, {}),
			// Seeded 804-first so the ascending order of the answer is the code's doing,
			// not the insertion order's.
			rel(CALLER, 804),
			rel(802, CALLER), // friendship recorded from the other direction
			rel(CALLER, 803),
			rel(CALLER, 806),
			rel(OTHER, 804), // shared → in the answer
			rel(OTHER, 802), // shared → in the answer
			rel(803, OTHER, 1), // only a pending request → NOT a friend of OTHER
			rel(OTHER, 806), // shared, but 806 has no account row → dropped
		])
	})

	test('GET /api/relationships/mutualfriends returns the shared friends', async () => {
		const res = await mutuals(`?id=${OTHER}`)
		expect(res.status).toBe(200)
		const cards = (await res.json()) as Card[]
		// 803 is only a pending request on OTHER's side, and 806 has no account row.
		expect(cards.map((p) => p.AccountId)).toEqual([802, 804])
		expect(cards[0]).toEqual({
			AccountId: 802,
			Username: 'P802',
			DisplayName: 'Player 802',
			ProfileImage: 'p802.jpg',
		})
		// No stored image → an empty string, never null/undefined.
		expect(cards[1]?.ProfileImage).toBe('')
	})

	// The degenerate cases answer an empty list rather than an error — this feeds a
	// profile panel, which would otherwise have nothing to render.
	// `?id=` is the only accepted form — `?playerId=` reads as no id at all.
	test('GET /api/relationships/mutualfriends answers [] for a missing/self/bad id', async () => {
		for (const query of ['', '?id=0', '?id=-5', '?id=abc', `?id=${CALLER}`, `?playerId=${OTHER}`]) {
			const res = await mutuals(query)
			expect(res.status, query).toBe(200)
			expect(await res.json(), query).toEqual([])
		}
	})

	// Symmetric: 802 and 803 aren't friends with each other, but both are friends with
	// 800, so 800 is what they have in common.
	test('GET /api/relationships/mutualfriends works between two other players', async () => {
		const cards = (await (await mutuals('?id=803', '802')).json()) as Card[]
		expect(cards.map((p) => p.AccountId)).toEqual([CALLER])
	})

	test('GET /api/relationships/mutualfriends answers [] with nothing in common', async () => {
		// 809 has no relationships at all.
		const cards = (await (await mutuals('?id=809', '802')).json()) as Card[]
		expect(cards).toEqual([])
	})

	test('GET /api/relationships/mutualfriends is auth-gated', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/relationships/mutualfriends?id=${OTHER}`)
		expect(res.status).toBe(401)
	})
})

describe('player events', () => {
	const HOUR = 60 * 60 * 1000
	/** The longest window a write may store — an event lasts at most a day. */
	const DAY = 24 * HOUR
	/**
	 * Seconds precision, no milliseconds — the form the client sends and reads back.
	 *
	 * Anchored to one instant fixed when this suite is defined, NOT to `Date.now()` per
	 * call: the same offset is evaluated once to build a fixture and again to assert what
	 * came back, and a re-read clock makes those two strings differ by a second whenever
	 * the pair straddles a second boundary. Offsets are whole hours, so pinning the anchor
	 * leaves the upcoming/live/finished distinction the browse queries make intact.
	 */
	const NOW = Date.now()
	const at = (offsetMs: number): string =>
		new Date(NOW + offsetMs).toISOString().replace(/\.\d{3}Z$/, 'Z')

	const post = async (path: string, body: unknown, sub = '42'): Promise<Response> =>
		exports.default.fetch(`${ORIGIN}${path}`, {
			method: 'POST',
			headers: { ...(await bearer(sub)), 'content-type': 'application/json' },
			body: JSON.stringify(body),
		})

	// The write envelope's event, which is NOT the stored record: no `State`, plus `Tags`
	// and `BroadcastingRoomInstanceId`. Tests that want the record read it back over v1.
	const create = async (body: unknown, sub = '42'): Promise<PlayerEventEnvelope> => {
		const res = await post('/api/playerevents/v2', body, sub)
		expect(res.status).toBe(200)
		return ((await res.json()) as PlayerEventResult).PlayerEvent
	}

	const get = async (path: string, sub?: string): Promise<Response> =>
		exports.default.fetch(`${ORIGIN}${path}`, sub ? { headers: await bearer(sub) } : undefined)

	/**
	 * The RECORD behind an envelope's event — what the v1 reads serve. The envelope drops
	 * `State`, adds `Tags`, and turns a null `ImageName` into `""`, so going back the other
	 * way undoes exactly those. Both carry the live `BroadcastingRoomInstanceId`.
	 */
	const asRecord = (
		event: PlayerEventEnvelope,
		imageName: string | null = event.ImageName
	): PlayerEvent => {
		const { Tags: _tags, ...rest } = event
		return { ...rest, ImageName: imageName, State: 0 }
	}

	/**
	 * The client's BASE event behind an envelope's event — what the browse feed, the room
	 * shelf and the bulk read all serve. The envelope minus `Tags`, plus a null
	 * `BroadcastingRoomInstanceId`; `ImageName` is already `""` on the envelope.
	 */
	const asBase = (event: PlayerEventEnvelope): Record<string, unknown> => {
		const { Tags: _tags, ...rest } = event
		return { ...rest, BroadcastingRoomInstanceId: null }
	}

	// The fixture set every test below reads. Times are relative to the run so the
	// upcoming/live/finished distinction the browse queries make is real.
	let upcoming: PlayerEventEnvelope
	let clubEvent: PlayerEventEnvelope
	let liveEvent: PlayerEventEnvelope
	let pastEvent: PlayerEventEnvelope

	beforeAll(async () => {
		// Posted nested under `PlayerEvent` — the envelope form the client sends back.
		upcoming = await create({
			PlayerEvent: {
				ImageName: 'e63dcbffe8d14a7696bea7117dc3dd28.jpg',
				RoomId: 10916706,
				SubRoomId: 11195660,
				ClubId: null,
				Name: 'Building a Better Room Using Trigonometry',
				Description: '',
				StartTime: at(HOUR),
				EndTime: at(2 * HOUR),
				State: 0,
				Accessibility: 1,
				IsMultiInstance: false,
				SupportMultiInstanceRoomChat: true,
				DefaultBroadcastPermissions: 0,
				CanRequestBroadcastPermissions: 0,
			},
		})
		// …and this one at the top level, the other form in circulation.
		clubEvent = await create({
			RoomId: 23570830,
			ClubId: 7,
			Name: 'DUNGEONS Escape ROOM',
			Description: 'Try and escape the DUNGEONS with upto 4 players!',
			StartTime: at(3 * HOUR),
			EndTime: at(4 * HOUR),
			CanRequestBroadcastPermissions: 2147483647,
		})
		liveEvent = await create(
			{ RoomId: 3, ClubId: 7, Name: 'Live Jam', StartTime: at(-HOUR), EndTime: at(HOUR) },
			'43'
		)
		pastEvent = await create({
			RoomId: 3,
			Name: 'Trigonometry Retrospective',
			StartTime: at(-3 * HOUR),
			EndTime: at(-2 * HOUR),
		})
	})

	test('GET /api/playerevents/v1/tagfilters serves the event categories, auth-gated', async () => {
		expect((await get('/api/playerevents/v1/tagfilters')).status).toBe(401)

		const res = await get('/api/playerevents/v1/tagfilters', '42')
		expect(res.status).toBe(200)
		// Static — the categories the client offers, not derived from stored events.
		// Trending is null even in the reference: it needs recent-activity data.
		expect(await res.json()).toEqual({
			PinnedFilters: [
				'workshops',
				'celebration',
				'game',
				'meetup',
				'performance',
				'coop',
				'grandopening',
				'class',
				'competition',
			],
			PopularFilters: [
				'workshops',
				'celebration',
				'class',
				'coop',
				'competition',
				'game',
				'grandopening',
				'meetup',
				'performance',
			],
			TrendingFilters: null,
		})
	})

	test('POST /api/playerevents/v2 creates an event, auth-gated', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/api/playerevents/v2`, {
			method: 'POST',
			body: '{}',
		})
		expect(res.status).toBe(401)

		// The envelope's event: the client's field set, plus `Tags` and
		// `BroadcastingRoomInstanceId`, and WITHOUT `State` — the bare record the v1 read
		// serves is the one that carries that.
		expect(upcoming).toEqual({
			Tags: [],
			PlayerEventId: upcoming.PlayerEventId,
			CreatorPlayerId: 42,
			ImageName: 'e63dcbffe8d14a7696bea7117dc3dd28.jpg',
			RoomId: 10916706,
			SubRoomId: 11195660,
			ClubId: null,
			Name: 'Building a Better Room Using Trigonometry',
			Description: '',
			StartTime: at(HOUR),
			EndTime: at(2 * HOUR),
			AttendeeCount: 1,
			Accessibility: 1,
			IsMultiInstance: false,
			SupportMultiInstanceRoomChat: true,
			DefaultBroadcastPermissions: 0,
			CanRequestBroadcastPermissions: 0,
			BroadcastingRoomInstanceId: null,
		})
		// Timestamps come back at seconds precision, as the client sends them.
		expect(upcoming.StartTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/)
	})

	// The one thing the event writes are strict about. Everything else here defaults a
	// missing or unusable field (a nameless event becomes "Untitled Event"), but a name or
	// description past the stored length can't be defaulted into anything sensible, and
	// truncating a player's description silently is worse than refusing the write.
	//
	// Deliberately length ONLY: an event name is a title, not an identifier — the fixture
	// above is called "Building a Better Room Using Trigonometry" — so the alphanumeric
	// rule that guards usernames and room names would be wrong here.
	test('POST /api/playerevents/v2 caps the name at 64 and the description at 512', async () => {
		expect((await post('/api/playerevents/v2', { Name: 'n'.repeat(65), RoomId: 3 })).status).toBe(
			400
		)
		expect((await post('/api/playerevents/v2', { Name: 'n'.repeat(64), RoomId: 3 })).status).toBe(
			200
		)

		const withDescription = (description: string) =>
			post('/api/playerevents/v2', { Name: 'Described', RoomId: 3, Description: description })
		expect((await withDescription('d'.repeat(513))).status).toBe(400)
		expect((await withDescription('d'.repeat(512))).status).toBe(200)
		// Counted in code points, so an emoji costs one character rather than two.
		expect((await withDescription('🎉'.repeat(512))).status).toBe(200)

		// Spaces and punctuation stay fine — this is a title, not an identifier.
		expect(
			(await post('/api/playerevents/v2', { Name: "Bob's Big Night (2)!", RoomId: 3 })).status
		).toBe(200)

		// The update path enforces the same limits, and a refusal leaves the event alone.
		const event = await create({ Name: 'EditMe', RoomId: 3 })
		const tooLong = await post(`/api/playerevents/v2/${event.PlayerEventId}`, {
			Name: 'n'.repeat(65),
		})
		expect(tooLong.status).toBe(400)
		const after = await get(`/api/playerevents/v1/${event.PlayerEventId}`)
		expect(((await after.json()) as PlayerEvent).Name).toBe('EditMe')
	})

	test('the event writes cap the window at 24 hours', async () => {
		const window = (StartTime: string, EndTime: string) =>
			post('/api/playerevents/v2', { Name: 'Windowed', RoomId: 3, StartTime, EndTime })

		// A day exactly is allowed — "at most one day", not "under one day".
		expect((await window(at(0), at(DAY))).status).toBe(200)
		// A second past it is not.
		expect((await window(at(0), at(DAY + 1000))).status).toBe(400)
		expect((await window(at(0), at(30 * DAY))).status).toBe(400)

		// A missing end defaults to an hour after the start, so it can never fail…
		expect(
			(await post('/api/playerevents/v2', { Name: 'Open ended', RoomId: 3, StartTime: at(DAY) }))
				.status
		).toBe(200)
		// …but an end alone is measured from now, which can.
		expect(
			(await post('/api/playerevents/v2', { Name: 'Far end', RoomId: 3, EndTime: at(2 * DAY) }))
				.status
		).toBe(400)
		expect(
			(await post('/api/playerevents/v2', { Name: 'Near end', RoomId: 3, EndTime: at(HOUR) }))
				.status
		).toBe(200)
		// A body naming neither is defaulted, as before.
		expect((await post('/api/playerevents/v2', { Name: 'Untimed', RoomId: 3 })).status).toBe(200)

		// A backwards window is refused too — `end - start` on one running a month
		// backwards is negative, which would sail past a "no longer than a day" check.
		expect((await window(at(3 * HOUR), at(HOUR))).status).toBe(400)
	})

	test('the 24-hour cap is checked on the window a write RESOLVES to', async () => {
		const event = await create({
			RoomId: 3,
			Name: 'Movable',
			StartTime: at(5 * HOUR),
			EndTime: at(6 * HOUR),
		})
		const path = `/api/playerevents/v2/${event.PlayerEventId}`

		// Moving one bound is measured against the STORED other one, not against a default:
		// a start dragged two days back leaves a window far longer than a day.
		expect((await post(path, { StartTime: at(-2 * DAY) })).status).toBe(400)
		expect((await post(path, { EndTime: at(2 * DAY) })).status).toBe(400)
		// Both bounds moved together stay inside the cap, so this is fine.
		expect((await post(path, { StartTime: at(2 * DAY), EndTime: at(2 * DAY + HOUR) })).status).toBe(
			200
		)
		// An edit that says nothing about the times is unaffected.
		expect((await post(path, { Name: 'Still Movable' })).status).toBe(200)

		// …and a refusal left the event where it was.
		const stored = (await (
			await get(`/api/playerevents/v1/${event.PlayerEventId}`)
		).json()) as PlayerEvent
		expect(stored.StartTime).toBe(at(2 * DAY))
		expect(stored.EndTime).toBe(at(2 * DAY + HOUR))
	})

	test('POST /api/playerevents/v2 answers the write envelope, not the bare event', async () => {
		const res = await post('/api/playerevents/v2', {
			Name: 'Enveloped',
			RoomId: 3,
			tags: [{ tag: 'music', type: 0 }],
		})
		const body = (await res.json()) as PlayerEventResult
		expect(body.Result).toBe(0)
		expect(body.PlayerEvent.Name).toBe('Enveloped')
		// The tags ride inline on the event AND in TagModifyResult. Inline they take the
		// caller's build shape — this token names no build, so the 2023 bare names (a newer
		// build gets the PascalCase `{ Tag, Type }` pairs). TagModifyResult is names to every
		// build.
		expect(body.PlayerEvent.Tags).toEqual(['music'])
		expect(body.TagModifyResult).toEqual({ Result: 0, Tags: ['music'] })
		// No `State`, and the broadcast instance is present and null.
		expect(body.PlayerEvent).not.toHaveProperty('State')
		expect(body.PlayerEvent.BroadcastingRoomInstanceId).toBeNull()
	})

	test('the v2 envelope shapes PlayerEvent.Tags per the caller’s build', async () => {
		// Rec Room reshaped this field without minting a new path, so one endpoint owes two
		// shapes: the 2023 build parses bare names, anything newer `{ Tag, Type }` pairs.
		// Serving either to the wrong build empties the event's chips instead of erroring.
		// A tag of this test's own: the `#tag` search tests assert exact result sets, and the
		// four events below would join any set they share a tag with.
		const PAIRS = [{ Tag: 'buildversions', Type: 0 }]
		const NAMES = ['buildversions']

		const created = async (version?: string) => {
			const res = await exports.default.fetch(`${ORIGIN}/api/playerevents/v2`, {
				method: 'POST',
				headers: {
					...(await bearer('42', undefined, version)),
					'content-type': 'application/json',
				},
				body: JSON.stringify({ Name: 'Versioned', RoomId: 3, Tags: NAMES }),
			})
			expect(res.status).toBe(200)
			return (await res.json()) as PlayerEventResult
		}

		// Newer than 20230414 gets the pairs; that build, an older one, and a token naming
		// no build at all are all the 2023 client and get names. Builds are date-stamped, so
		// they compare as strings.
		expect((await created('20250718.01')).PlayerEvent.Tags).toEqual(PAIRS)
		expect((await created('20230414')).PlayerEvent.Tags).toEqual(NAMES)
		expect((await created('20220101')).PlayerEvent.Tags).toEqual(NAMES)
		const legacy = await created()
		expect(legacy.PlayerEvent.Tags).toEqual(NAMES)
		// Only the inline field moves: TagModifyResult carries names to both builds — it
		// really is a List<string> on the client, so the pairs must never land there.
		expect(legacy.TagModifyResult).toEqual({ Result: 0, Tags: NAMES })
		expect((await created('20250718.01')).TagModifyResult).toEqual({ Result: 0, Tags: NAMES })

		// The gate is on the ENVELOPE, not on the create: the read and the field edits answer
		// the same shape, so a client that made an event and one opening it cold agree.
		const eventId = legacy.PlayerEvent.PlayerEventId
		const read = async (version?: string) =>
			(
				(await (
					await exports.default.fetch(`${ORIGIN}/api/playerevents/v2/${eventId}`, {
						headers: await bearer('42', undefined, version),
					})
				).json()) as PlayerEventResult
			).PlayerEvent.Tags
		expect(await read('20250718.01')).toEqual(PAIRS)
		expect(await read()).toEqual(NAMES)
	})

	test('GET /api/playerevents/v2/:eventId serves the same envelope as the write', async () => {
		const written = await post('/api/playerevents/v2', {
			Name: 'ReadBack',
			RoomId: 3,
			tags: [{ tag: 'music', type: 0 }],
		})
		const created = (await written.json()) as PlayerEventResult

		const res = await get(`/api/playerevents/v2/${created.PlayerEvent.PlayerEventId}`)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual(created)

		expect((await get('/api/playerevents/v2/9999999')).status).toBe(404)
	})

	test('POST /api/playerevents/v2 pushes a PlayerEventCreated notification to the creator', async () => {
		// The notify DO is stubbed to record its last notifyPlayer call (see vitest.config).
		const event = await create({
			RoomId: 58,
			Name: 'Open Mic',
			Description: 'come hang',
			StartTime: at(HOUR),
			EndTime: at(3 * HOUR),
		})
		const res = await env.RECFLARE_NOTIFICATIONS_HUB.getByName('global').fetch('http://do/last')
		const last = (await res.json()) as {
			playerId: number
			notificationType: number
			data: Record<string, unknown>
		}
		expect(last.playerId).toBe(42) // the creator
		expect(last.notificationType).toBe(80) // NotificationType.PlayerEventCreated

		// camelCase, unlike the PascalCase record the response carries; `tags` and
		// `broadcastingRoomInstanceId` don't exist on the record, and `State` is dropped.
		// The real hub strips the null values from the frame before it goes on the wire.
		expect(last.data).toEqual({
			tags: [],
			playerEventId: event.PlayerEventId,
			creatorPlayerId: 42,
			roomId: 58,
			subRoomId: null,
			clubId: null,
			name: 'Open Mic',
			description: 'come hang',
			imageName: FALLBACK_EVENT_IMAGE, // no picture, no room picture: the default
			startTime: `${event.StartTime.slice(0, -1)}.0000000Z`,
			endTime: `${event.EndTime.slice(0, -1)}.0000000Z`,
			attendeeCount: 1,
			accessibility: 1,
			isMultiInstance: false,
			supportMultiInstanceRoomChat: false,
			defaultBroadcastPermissions: 0,
			canRequestBroadcastPermissions: 0,
			broadcastingRoomInstanceId: null,
		})
		// Tick precision on the frame; the stored record keeps its bare form.
		expect(event.StartTime).toMatch(/:\d{2}Z$/)
	})

	test('POST /api/playerevents/v2 takes the creator from the token, not the body', async () => {
		const event = await create({ Name: 'Not Yours', RoomId: 3, CreatorPlayerId: 999 })
		expect(event.CreatorPlayerId).toBe(42)
	})

	test('POST /api/playerevents/v2 defaults an empty body rather than rejecting it', async () => {
		const event = await create({})
		expect(event).toMatchObject({
			Name: 'Untitled Event',
			Description: '',
			RoomId: 0,
			SubRoomId: null,
			ClubId: null,
			// The envelope's ImageName is a string: the record's null reads as "" here.
			ImageName: FALLBACK_EVENT_IMAGE,
			AttendeeCount: 1,
			Accessibility: 1,
			IsMultiInstance: false,
			SupportMultiInstanceRoomChat: false,
			DefaultBroadcastPermissions: 0,
			CanRequestBroadcastPermissions: 0,
		})
		// A start with no end runs for an hour.
		expect(Date.parse(event.EndTime) - Date.parse(event.StartTime)).toBe(HOUR)
	})

	test('GET /api/playerevents/v1/:eventId serves the bare event', async () => {
		const res = await get(`/api/playerevents/v1/${upcoming.PlayerEventId}`)
		expect(res.status).toBe(200)
		// No envelope here — unlike the writes — and the bare RECORD, which carries `State`
		// and not `Tags`. It does carry `BroadcastingRoomInstanceId` (null: nothing is
		// broadcasting), read live like everywhere else.
		const body = await res.json()
		expect(body).toEqual(asRecord(upcoming))
		expect(Object.hasOwn(body as object, 'Tags')).toBe(false)
		expect(Object.hasOwn(body as object, 'State')).toBe(true)

		expect((await get('/api/playerevents/v1/999999')).status).toBe(404)
	})

	test('GET /api/playerevents/v1/:eventId?includeDetails=True adds only `tags`', async () => {
		const path = `/api/playerevents/v1/${upcoming.PlayerEventId}`
		// The flag's whole effect: the lowercase `tags` — the `{ tag, type }` pairs, not the
		// envelope's names. This event carries none.
		expect(await (await get(`${path}?includeDetails=True`)).json()).toEqual({
			...asRecord(upcoming),
			tags: [],
		})
		// Accepted case-insensitively — the client sends `True`.
		expect(await (await get(`${path}?includeDetails=true`)).json()).toEqual({
			...asRecord(upcoming),
			tags: [],
		})
		// Anything else is the bare record, with no `tags` key at all.
		expect(await (await get(`${path}?includeDetails=False`)).json()).toEqual(asRecord(upcoming))
		expect(await (await get(path)).json()).toEqual(asRecord(upcoming))
	})

	test('POST /api/playerevents/v1/bulk answers the requested ids as base events', async () => {
		// What the client sends: `Ids` repeated once per id, form-urlencoded.
		const body = new URLSearchParams()
		for (const id of [clubEvent.PlayerEventId, 999999, upcoming.PlayerEventId]) {
			body.append('Ids', String(id))
		}
		const res = await exports.default.fetch(`${ORIGIN}/api/playerevents/v1/bulk`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body,
		})
		expect(res.status).toBe(200)
		const events = (await res.json()) as PlayerEvent[]

		// Request order, not id order — and the missing id leaves no hole.
		expect(events.map((e) => e.PlayerEventId)).toEqual([
			clubEvent.PlayerEventId,
			upcoming.PlayerEventId,
		])

		// A bare array — no envelope — of the BASE event, the same projection the browse feed
		// and the room shelf serve. Not the stored record: no `State`.
		const entry = events.find((e) => e.PlayerEventId === upcoming.PlayerEventId)!
		expect(entry).toEqual(asBase(upcoming))
		expect(Object.keys(entry)).toHaveLength(17)
		expect(Object.hasOwn(entry, 'State')).toBe(false)
	})

	test('POST /api/playerevents/v1/bulk reads a single id and the comma-separated form', async () => {
		const bulk = async (raw: string): Promise<PlayerEvent[]> => {
			const res = await exports.default.fetch(`${ORIGIN}/api/playerevents/v1/bulk`, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: raw,
			})
			expect(res.status).toBe(200)
			return (await res.json()) as PlayerEvent[]
		}

		// The raw one-id body the client sends for a single event.
		expect((await bulk(`Ids=${upcoming.PlayerEventId}`)).map((e) => e.PlayerEventId)).toEqual([
			upcoming.PlayerEventId,
		])
		// …and the comma-separated spelling the other bulk POSTs take.
		expect(
			(await bulk(`Ids=${clubEvent.PlayerEventId},${upcoming.PlayerEventId}`)).map(
				(e) => e.PlayerEventId
			)
		).toEqual([clubEvent.PlayerEventId, upcoming.PlayerEventId])
		// Nothing to look up is an empty array, not every event and not a 400.
		expect(await bulk('')).toEqual([])
		expect(await bulk('Ids=')).toEqual([])
	})

	test('GET /api/playerevents/v1/bulk answers the same shape as the POST', async () => {
		const res = await get(
			`/api/playerevents/v1/bulk?id=${clubEvent.PlayerEventId}&id=999999&id=${upcoming.PlayerEventId}`
		)
		expect(res.status).toBe(200)
		const events = (await res.json()) as PlayerEvent[]
		// Request order, not id order — and the missing id leaves no hole.
		expect(events.map((e) => e.PlayerEventId)).toEqual([
			clubEvent.PlayerEventId,
			upcoming.PlayerEventId,
		])
		// The same base projection the POST serves: one path, one shape.
		expect(events.find((e) => e.PlayerEventId === upcoming.PlayerEventId)).toEqual(asBase(upcoming))

		// No ids is an empty list, not every event.
		expect(await (await get('/api/playerevents/v1/bulk')).json()).toEqual([])
	})

	test('GET /api/playerevents/v1/search matches name and description, skipping finished events', async () => {
		const search = async (qs: string): Promise<PlayerEvent[]> =>
			(await (await get(`/api/playerevents/v1/search${qs}`)).json()) as PlayerEvent[]

		// Every term has to match, across name OR description.
		expect((await search('?query=dungeons+escape')).map((e) => e.PlayerEventId)).toEqual([
			clubEvent.PlayerEventId,
		])
		// …matched case-insensitively, and against the description too.
		expect((await search('?query=upto%204%20players')).map((e) => e.PlayerEventId)).toEqual([
			clubEvent.PlayerEventId,
		])

		// `pastEvent` matches on name but has already ended, so the browse query drops it.
		const trig = await search('?query=trigonometry')
		expect(trig.map((e) => e.PlayerEventId)).toEqual([upcoming.PlayerEventId])
		expect(trig.map((e) => e.PlayerEventId)).not.toContain(pastEvent.PlayerEventId)

		// Soonest first, and take/skip page through that order.
		const all = await search('')
		const starts = all.map((e) => e.StartTime)
		expect([...starts].sort()).toEqual(starts)
		expect(await search('?take=1')).toEqual([all[0]])
		expect(await search('?skip=1&take=1')).toEqual([all[1]])
	})

	test('GET /api/playerevents/v1/search?sort=Attendance ranks by Going replies', async () => {
		const search = async (qs: string): Promise<PlayerEvent[]> =>
			(await (await get(`/api/playerevents/v1/search${qs}`)).json()) as PlayerEvent[]
		const respond = (id: number, type: number, sub: string): Promise<Response> =>
			post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: type }, sub)

		// Three events sharing a searchable word, created soonest-first so the default
		// order is the OPPOSITE of the attendance order — the sort has to do something.
		const quiet = await create({ RoomId: 3, Name: 'Sortable Quiet', StartTime: at(2 * HOUR) })
		const busy = await create({ RoomId: 3, Name: 'Sortable Busy', StartTime: at(3 * HOUR) })
		const packed = await create({ RoomId: 3, Name: 'Sortable Packed', StartTime: at(4 * HOUR) })
		// Every creator is Going from create (1 each). `busy` gains one more Going; `packed`
		// gains two. Interested and Can't-go on `quiet` don't move it: only a Yes counts.
		for (const [id, type, sub] of [
			[busy.PlayerEventId, 0, '43'],
			[packed.PlayerEventId, 0, '43'],
			[packed.PlayerEventId, 0, '44'],
			[quiet.PlayerEventId, 1, '43'],
			[quiet.PlayerEventId, 1, '44'],
			[quiet.PlayerEventId, 2, '45'],
		] as const) {
			expect((await respond(id, type, sub)).status).toBe(200)
		}

		// Default and `StartTime`: soonest first.
		const soonest = [quiet.PlayerEventId, busy.PlayerEventId, packed.PlayerEventId]
		expect((await search('?query=sortable')).map((e) => e.PlayerEventId)).toEqual(soonest)
		expect((await search('?query=sortable&sort=StartTime')).map((e) => e.PlayerEventId)).toEqual(
			soonest
		)

		// `Attendance`: most Going first (3, 2, 1), case-insensitively.
		const byAttendance = await search('?query=sortable&sort=Attendance')
		expect(byAttendance.map((e) => e.PlayerEventId)).toEqual([
			packed.PlayerEventId,
			busy.PlayerEventId,
			quiet.PlayerEventId,
		])
		expect(byAttendance.map((e) => e.AttendeeCount)).toEqual([3, 2, 1])
		expect((await search('?query=sortable&sort=attendance')).map((e) => e.PlayerEventId)).toEqual(
			byAttendance.map((e) => e.PlayerEventId)
		)

		// A tie in attendance falls back to soonest first: another 1-Going event, later
		// than `quiet`, lands after it.
		const late = await create({ RoomId: 3, Name: 'Sortable Late', StartTime: at(5 * HOUR) })
		expect((await search('?query=sortable&sort=Attendance')).map((e) => e.PlayerEventId)).toEqual([
			packed.PlayerEventId,
			busy.PlayerEventId,
			quiet.PlayerEventId,
			late.PlayerEventId,
		])

		// Paging walks the sorted order, and an unknown sort is the default, not a 400.
		expect(await search('?query=sortable&sort=Attendance&skip=1&take=1')).toEqual([byAttendance[1]])
		const unknown = await get('/api/playerevents/v1/search?query=sortable&sort=Popularity')
		expect(unknown.status).toBe(200)
		expect(((await unknown.json()) as PlayerEvent[]).map((e) => e.PlayerEventId)).toEqual([
			...soonest,
			late.PlayerEventId,
		])
	})

	test('GET /api/playerevents/v1 serves the browse feed as listings', async () => {
		const res = await get('/api/playerevents/v1')
		expect(res.status).toBe(200)
		const feed = (await res.json()) as Array<PlayerEvent & { BroadcastingRoomInstanceId: null }>

		// Upcoming and live, soonest first; what has already ended is left out.
		const ids = feed.map((e) => e.PlayerEventId)
		expect(ids).toContain(upcoming.PlayerEventId)
		expect(ids).toContain(liveEvent.PlayerEventId)
		expect(ids).not.toContain(pastEvent.PlayerEventId)
		const starts = feed.map((e) => e.StartTime)
		expect([...starts].sort()).toEqual(starts)

		// The listing projection — no `State`, and a null broadcasting instance — not the
		// stored record the by-id read serves.
		const entry = feed.find((e) => e.PlayerEventId === upcoming.PlayerEventId)!
		expect(entry).toEqual({
			...asRecord(upcoming),
			State: undefined,
			BroadcastingRoomInstanceId: null,
		})

		// The base event, exactly: the v2 envelope's event minus `Tags`, 17 keys.
		expect(Object.keys(entry).sort()).toEqual(
			Object.keys(upcoming)
				.filter((k) => k !== 'Tags')
				.sort()
		)
		expect(Object.keys(entry)).toHaveLength(17)

		// An event with no image serves `""` here, not the record's null.
		const imageless = await create({ RoomId: 3, Name: 'No Banner', StartTime: at(HOUR) })
		const withoutImage = (
			(await (await get('/api/playerevents/v1?take=50')).json()) as Array<{
				PlayerEventId: number
				ImageName: string
			}>
		).find((e) => e.PlayerEventId === imageless.PlayerEventId)!
		expect(withoutImage.ImageName).toBe(FALLBACK_EVENT_IMAGE)
		expect(Object.hasOwn(entry, 'State')).toBe(false)

		// Paged like the other feeds.
		expect(await (await get('/api/playerevents/v1?take=1')).json()).toEqual([feed[0]])
		expect(await (await get('/api/playerevents/v1?skip=1&take=1')).json()).toEqual([feed[1]])
	})

	test('GET /api/playerevents/v1/search matches `#tag` terms against tags, not text', async () => {
		const search = async (qs: string): Promise<PlayerEvent[]> =>
			(await (await get(`/api/playerevents/v1/search${qs}`)).json()) as PlayerEvent[]

		// Two tagged events, one of which only MENTIONS the word in its description.
		const tagged = await create({
			RoomId: 3,
			Name: 'Sawdust Session',
			StartTime: at(HOUR),
			// Both forms in circulation: a bare name and the `{ tag, type }` pair.
			Tags: ['#Workshops', { tag: 'meetup', type: 2 }],
		})
		const textOnly = await create({
			RoomId: 3,
			Name: 'Talking About Workshops',
			Description: 'we discuss workshops, untagged',
			StartTime: at(HOUR),
		})

		// `#workshops` is the tag alone — the untagged event that says "workshops" twice
		// doesn't match.
		const byTag = await search('?query=%23workshops&sort=StartTime')
		expect(byTag.map((e) => e.PlayerEventId)).toEqual([tagged.PlayerEventId])
		// …and the bare word is the mirror image: a text search, which finds the event that
		// says "workshops" and NOT the one merely tagged with it.
		const byText = await search('?query=workshops')
		expect(byText.map((e) => e.PlayerEventId)).toEqual([textOnly.PlayerEventId])

		// Tag terms combine with text terms, and with each other (every one must match).
		expect((await search('?query=%23workshops+sawdust')).map((e) => e.PlayerEventId)).toEqual([
			tagged.PlayerEventId,
		])
		expect(await search('?query=%23workshops+%23meetup')).toHaveLength(1)
		expect(await search('?query=%23workshops+%23celebration')).toEqual([])
		expect(await search('?query=%23nosuchtag')).toEqual([])

		// The tags are what `includeDetails` serves — lowercased, `#` stripped, and the
		// type kept (defaulting to 0 for the bare-string form).
		const details = (await (
			await get(`/api/playerevents/v1/${tagged.PlayerEventId}?includeDetails=True`)
		).json()) as { tags: Array<{ tag: string; type: number }> }
		expect(details.tags).toEqual([
			{ tag: 'meetup', type: 2 },
			{ tag: 'workshops', type: 0 },
		])
		// …and they are NOT on the plain record, which every other read serves verbatim.
		expect(
			await (await get(`/api/playerevents/v1/${tagged.PlayerEventId}`)).json()
		).not.toHaveProperty('tags')

		// An update REPLACES the set; a body that says nothing about tags leaves it alone.
		await post(`/api/playerevents/v2/${tagged.PlayerEventId}`, { Tags: ['celebration'] })
		expect((await search('?query=%23celebration')).map((e) => e.PlayerEventId)).toEqual([
			tagged.PlayerEventId,
		])
		expect(await search('?query=%23workshops')).toEqual([])
		await post(`/api/playerevents/v2/${tagged.PlayerEventId}`, { Name: 'Sawdust Session II' })
		expect((await search('?query=%23celebration')).map((e) => e.PlayerEventId)).toEqual([
			tagged.PlayerEventId,
		])
		// An explicit empty list does clear them.
		await post(`/api/playerevents/v2/${tagged.PlayerEventId}`, { Tags: [] })
		expect(await search('?query=%23celebration')).toEqual([])
	})

	test('GET /api/playerevents/v1/searchlive serves what is running right now', async () => {
		const res = await get('/api/playerevents/v1/searchlive')
		expect(res.status).toBe(200)
		const ids = ((await res.json()) as PlayerEvent[]).map((e) => e.PlayerEventId)
		expect(ids).toContain(liveEvent.PlayerEventId)
		// Started in an hour / finished already — neither is live.
		expect(ids).not.toContain(upcoming.PlayerEventId)
		expect(ids).not.toContain(pastEvent.PlayerEventId)
	})

	test('event lists serve at most 50 events', async () => {
		// 55 events for one creator, the first five already finished.
		const made: PlayerEventEnvelope[] = []
		for (let i = 0; i < 55; i++) {
			made.push(
				await create(
					{
						RoomId: 50,
						Name: `Capped ${i}`,
						StartTime: at((i - 5) * HOUR),
						EndTime: at((i - 5) * HOUR + HOUR / 2),
					},
					'88'
				)
			)
		}
		const ids = (body: unknown) => (body as PlayerEvent[]).map((e) => e.PlayerEventId)

		for (const path of [
			'/api/playerevents/v1?take=500',
			'/api/playerevents/v1/search?query=capped&take=500',
			'/api/playerevents/v1/room/50',
			`/api/playerevents/v1/bulk?${made.map((e) => `id=${e.PlayerEventId}`).join('&')}`,
		]) {
			expect(ids(await (await get(path)).json()), path).toHaveLength(50)
		}

		// The caller's own list keeps finished events, so it keeps the LATEST 50: the five
		// oldest (the finished ones) drop off, not the upcoming ones at the end.
		const mine = (await (await get('/api/playerevents/v1/all', '88')).json()) as {
			Created: PlayerEvent[]
		}
		expect(ids(mine.Created)).toEqual(made.slice(5).map((e) => e.PlayerEventId))
	}, 60_000)

	test('the browse feed, search and searchlive serve Public events only', async () => {
		const hidden = await Promise.all(
			[0, 2, 3, 4].map((accessibility) =>
				create({
					RoomId: 3,
					Name: `Hiddenbrowse ${accessibility}`,
					StartTime: at(-HOUR),
					EndTime: at(HOUR),
					Accessibility: accessibility,
				})
			)
		)
		const shown = await create({
			RoomId: 3,
			Name: 'Hiddenbrowse public',
			StartTime: at(-HOUR),
			EndTime: at(HOUR),
		})
		const hiddenIds = hidden.map((e) => e.PlayerEventId)

		for (const path of [
			'/api/playerevents/v1?take=500',
			'/api/playerevents/v1/search?query=hiddenbrowse&take=500',
			'/api/playerevents/v1/searchlive',
		]) {
			const ids = ((await (await get(path)).json()) as PlayerEvent[]).map((e) => e.PlayerEventId)
			expect(ids, path).toContain(shown.PlayerEventId)
			for (const id of hiddenIds) expect(ids, path).not.toContain(id)
		}
	})

	test('GET /api/playerevents/v1/room/:roomId serves that room’s current and upcoming events', async () => {
		// A room of this test's own, so events other tests create can't drift into the shelf.
		const soon = await create({
			RoomId: 12,
			Name: 'Room 12 Soon',
			StartTime: at(2 * HOUR),
			EndTime: at(3 * HOUR),
		})
		const running = await create({
			RoomId: 12,
			Name: 'Room 12 Running',
			StartTime: at(-HOUR),
			EndTime: at(HOUR),
		})
		const finished = await create({
			RoomId: 12,
			Name: 'Room 12 Finished',
			StartTime: at(-3 * HOUR),
			EndTime: at(-2 * HOUR),
		})
		const elsewhere = await create({
			RoomId: 13,
			Name: 'Room 13 Soon',
			StartTime: at(HOUR),
			EndTime: at(2 * HOUR),
		})

		const res = await get('/api/playerevents/v1/room/12')
		expect(res.status).toBe(200)
		const events = (await res.json()) as PlayerEvent[]

		// Soonest first, and RUNNING counts as current: the filter is on the end time, so an
		// event stays on the shelf until it is over rather than vanishing when it starts.
		expect(events.map((e) => e.PlayerEventId)).toEqual([running.PlayerEventId, soon.PlayerEventId])
		// A finished event is dropped — the shelf answers what you can still turn up to — and
		// another room's event is not this room's business.
		expect(events.map((e) => e.PlayerEventId)).not.toContain(finished.PlayerEventId)
		expect(events.map((e) => e.PlayerEventId)).not.toContain(elsewhere.PlayerEventId)

		// The BASE event, 17 keys — the same projection the browse feed and the bulk read
		// serve, since the client decodes all three through one helper and one element type.
		// Not the stored record (`/searchlive` and the club shelves keep that), and not the
		// single-club envelope.
		expect(events[0]).toEqual(asBase(running))
		expect(Object.keys(events[0]!)).toHaveLength(17)
		expect(Object.hasOwn(events[0]!, 'State')).toBe(false)
		// An event created with no banner is served its room's picture, else the default.
		expect(events[0]!.ImageName).toBe(FALLBACK_EVENT_IMAGE)

		// A room with nothing scheduled, and a room id nothing knows about, are both empty.
		expect(await (await get('/api/playerevents/v1/room/999999')).json()).toEqual([])
	})

	test('GET /api/playerevents/v1/clubs is a bare array; /club/:id is a paged envelope', async () => {
		// The client deserializes the multi-club form as a list — an envelope here fails
		// with "expected:'[', actual:'{'". Do not unify the two.
		const many = await get('/api/playerevents/v1/clubs?id=7&id=8')
		expect(many.status).toBe(200)
		const events = (await many.json()) as PlayerEvent[]
		expect(events.map((e) => e.PlayerEventId)).toEqual([
			liveEvent.PlayerEventId, // started an hour ago — soonest first
			clubEvent.PlayerEventId,
		])

		// The single-club form does wrap its events with a paging cursor.
		const one = await get('/api/playerevents/v1/club/7')
		expect(one.status).toBe(200)
		expect(await one.json()).toEqual({ ContinuationToken: '', Events: events })

		// A club with no events, and the no-ids case.
		expect(await (await get('/api/playerevents/v1/club/8')).json()).toEqual({
			ContinuationToken: '',
			Events: [],
		})
		expect(await (await get('/api/playerevents/v1/clubs')).json()).toEqual([])
	})

	test('GET /api/playerevents/v1/all lists the caller’s own events, auth-gated', async () => {
		expect((await get('/api/playerevents/v1/all')).status).toBe(401)

		interface Mine {
			Created: PlayerEvent[]
			Responses: Array<{
				PlayerEvent: PlayerEvent
				PlayerEventResponse: { PlayerEventId: number; PlayerId: number; Type: number }
			}>
		}
		const mine = (await (await get('/api/playerevents/v1/all', '42')).json()) as Mine
		const ids = mine.Created.map((e) => e.PlayerEventId)
		expect(ids).toContain(upcoming.PlayerEventId)
		// 43 created that one, not 42.
		expect(ids).not.toContain(liveEvent.PlayerEventId)
		// Finished events stay in the creator's own list — only the browse queries drop them.
		expect(ids).toContain(pastEvent.PlayerEventId)
		// A creator is Going to their own event, so it is under Responses too.
		expect(
			mine.Responses.find((r) => r.PlayerEvent.PlayerEventId === upcoming.PlayerEventId)
				?.PlayerEventResponse.Type
		).toBe(0)

		// Another player's answers, each a pair of the stored event and the RSVP, soonest first.
		await post(
			'/api/playerevents/v1/respond',
			{ PlayerEventId: upcoming.PlayerEventId, Type: 0 },
			'77'
		)
		await post(
			'/api/playerevents/v1/respond',
			{ PlayerEventId: liveEvent.PlayerEventId, Type: 1 },
			'77'
		)
		const answered = (await (await get('/api/playerevents/v1/all', '77')).json()) as Mine
		expect(answered.Created).toEqual([])
		expect(
			answered.Responses.map((r) => [r.PlayerEvent.PlayerEventId, r.PlayerEventResponse.Type])
		).toEqual([
			[liveEvent.PlayerEventId, 1],
			[upcoming.PlayerEventId, 0],
		])
		const first = answered.Responses[0]!
		expect(first.PlayerEvent).toEqual(asRecord(liveEvent))
		expect(Object.keys(first.PlayerEventResponse).sort()).toEqual([
			'CreatedAt',
			'PlayerEventId',
			'PlayerEventResponseId',
			'PlayerId',
			'Type',
		])
		expect(first.PlayerEventResponse.PlayerId).toBe(77)

		const theirs = (await (await get('/api/playerevents/v1/all', '43')).json()) as {
			Created: PlayerEvent[]
		}
		expect(theirs.Created.map((e) => e.PlayerEventId)).toEqual([liveEvent.PlayerEventId])
	})

	test('GET /api/playerevents/v1/all/:playerId serves a player’s PUBLIC events and Going RSVPs', async () => {
		const respond = (id: number, type: number, sub: string): Promise<Response> =>
			post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: type }, sub)
		interface Profile {
			Created: PlayerEvent[]
			Responses: Array<{
				PlayerEvent: Record<string, unknown>
				PlayerEventResponse: Record<string, unknown>
			}>
		}
		const profile = async (playerId: number | string): Promise<Profile> => {
			// No token: the read is public.
			const res = await get(`/api/playerevents/v1/all/${playerId}`)
			expect(res.status).toBe(200)
			return (await res.json()) as Profile
		}

		// 610 hosts a public event, a private one and a finished one; 611 is Going to the
		// first two, Interested in a third public one, and went to the finished one.
		const open = await create({ RoomId: 3, Name: 'Profile Open', StartTime: at(2 * HOUR) }, '610')
		const closed = await create(
			{ RoomId: 3, Name: 'Profile Closed', StartTime: at(3 * HOUR), Accessibility: 0 },
			'610'
		)
		const maybe = await create({ RoomId: 3, Name: 'Profile Maybe', StartTime: at(HOUR) }, '610')
		const over = await create(
			{ RoomId: 3, Name: 'Profile Over', StartTime: at(-3 * HOUR), EndTime: at(-2 * HOUR) },
			'610'
		)
		await respond(open.PlayerEventId, 0, '611')
		await respond(closed.PlayerEventId, 0, '611')
		await respond(maybe.PlayerEventId, 1, '611')
		await respond(over.PlayerEventId, 0, '611')

		// The attendee: exactly the public event they are Going to, as the pair.
		const guest = await profile(611)
		expect(guest.Created).toEqual([])
		expect(guest.Responses).toHaveLength(1)
		const [entry] = guest.Responses
		expect(Object.keys(entry).sort()).toEqual(['PlayerEvent', 'PlayerEventResponse'])
		expect(entry.PlayerEventResponse).toEqual({
			PlayerEventResponseId: expect.any(Number),
			PlayerEventId: open.PlayerEventId,
			PlayerId: 611,
			CreatedAt: expect.any(String),
			Type: 0,
		})
		// The 17-key base event: no `State`, `ImageName` a string, the broadcast key present.
		expect(Object.keys(entry.PlayerEvent)).toHaveLength(17)
		expect(entry.PlayerEvent).toMatchObject({
			PlayerEventId: open.PlayerEventId,
			Name: 'Profile Open',
			AttendeeCount: 2,
			Accessibility: 1,
			ImageName: FALLBACK_EVENT_IMAGE,
			BroadcastingRoomInstanceId: null,
		})
		expect(entry.PlayerEvent).not.toHaveProperty('State')

		// The host: their public unfinished events, soonest first, under both keys.
		const host = await profile(610)
		const ids = [maybe.PlayerEventId, open.PlayerEventId]
		expect(host.Created.map((e) => e.PlayerEventId)).toEqual(ids)
		expect(Object.keys(host.Created[0])).toHaveLength(17)
		expect(host.Responses.map((r) => r.PlayerEvent.PlayerEventId)).toEqual(ids)

		// Nobody's events, and a non-numeric id doesn't match.
		expect(await profile(999999)).toEqual({ Created: [], Responses: [] })
		expect((await get('/api/playerevents/v1/all/abc')).status).toBe(404)
	})

	test('POST /api/playerevents/v1/respond records an RSVP and recounts attendees', async () => {
		const respond = async (body: unknown, sub = '42'): Promise<Response> =>
			post('/api/playerevents/v1/respond', body, sub)

		const event = await create({ RoomId: 3, Name: 'RSVP Test', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		// The creator is Going from create, which is where the initial 1 comes from.
		expect(event.AttendeeCount).toBe(1)
		expect(await countGoing(env.DB, id)).toBe(1)

		// 43 says Going → 2 attendees, and the envelope carries the updated event.
		const res = await respond({ PlayerEventId: id, Type: 0 }, '43')
		expect(res.status).toBe(200)
		const body = (await res.json()) as PlayerEventResult
		expect(body.Result).toBe(0)
		expect(body.PlayerEvent.AttendeeCount).toBe(2)
		expect(await getEventResponse(env.DB, id, 43)).toMatchObject({
			event_id: id,
			player_id: 43,
			status: 0,
		})

		// Changing the answer REPLACES it — one row per player, not a second RSVP.
		const changed = await respond({ PlayerEventId: id, Type: 2 }, '43')
		expect(((await changed.json()) as PlayerEventResult).PlayerEvent.AttendeeCount).toBe(1)
		expect(await getEventResponse(env.DB, id, 43)).toMatchObject({ player_id: 43, status: 2 })
		expect((await getEventAttendees(env.DB, id)).map((a) => a.player_id)).toEqual([42, 43])

		// Interested is a maybe — recorded, but not counted.
		await respond({ PlayerEventId: id, Type: 1 }, '43')
		expect(await countGoing(env.DB, id)).toBe(1)

		// And the count sticks on the stored event, not just the response.
		const fetched = (await (await get(`/api/playerevents/v1/${id}`)).json()) as PlayerEvent
		expect(fetched.AttendeeCount).toBe(1)
	})

	test('GET /api/playerevents/v1/:eventId/responses lists every RSVP, one per player', async () => {
		const event = await create({ RoomId: 3, Name: 'Guest List', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		const responses = async (): Promise<
			Array<{
				PlayerEventResponseId: number
				PlayerEventId: number
				PlayerId: number
				CreatedAt: string
				Type: number
			}>
		> => (await (await get(`/api/playerevents/v1/${id}/responses`)).json()) as never

		// The creator's own Going row, from create.
		const initial = await responses()
		expect(initial).toEqual([
			{
				PlayerEventResponseId: expect.any(Number),
				PlayerEventId: id,
				PlayerId: 42,
				CreatedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
				Type: 0,
			},
		])

		// Declines and maybes are listed too — not just what AttendeeCount counts.
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 2 }, '43')
		const withDecline = await responses()
		expect(withDecline.map((r) => [r.PlayerId, r.Type])).toEqual([
			[42, 0],
			[43, 2],
		])

		// Changing an answer updates the row in place: same id, new Type — never a second
		// entry for the player.
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 1 }, '43')
		const changed = await responses()
		expect(changed).toHaveLength(2)
		expect(changed[1]!.PlayerEventResponseId).toBe(withDecline[1]!.PlayerEventResponseId)
		expect(changed[1]!.Type).toBe(1)

		// An unknown event is an empty list, not a 404 — like the other list reads.
		const unknown = await get('/api/playerevents/v1/999999/responses')
		expect(unknown.status).toBe(200)
		expect(await unknown.json()).toEqual([])
	})

	test('POST /api/playerevents/v1/broadcast answers the room server’s broadcast state', async () => {
		const event = await create({
			RoomId: 3,
			Name: 'Broadcast Night',
			StartTime: at(-HOUR),
			EndTime: at(HOUR),
			IsMultiInstance: true,
		})
		const id = event.PlayerEventId
		expect(event.BroadcastingRoomInstanceId).toBeNull()
		const broadcast = (body: unknown, sub = '42') =>
			post('/api/playerevents/v1/broadcast', body, sub)

		// Tachyon's report (`match` POST /tachyon/broadcast) is what writes this row; with it
		// in place a start answers at once, in the v2 write envelope, with the instance set.
		await env.DB.prepare(
			`INSERT INTO event_broadcast (event_id, room_instance_id, broadcaster_id, started_at)
			 VALUES (?1, 1000777, 42, ?2)`
		)
			.bind(id, at(0))
			.run()
		let res = await broadcast({ PlayerEventId: id, BroadcastRoomInstanceId: 1000777 })
		expect(res.status).toBe(200)
		const started = (await res.json()) as PlayerEventResult
		expect(started.Result).toBe(0)
		expect(started.TagModifyResult).toEqual({ Result: 0, Tags: [] })
		expect(started.PlayerEvent.PlayerEventId).toBe(id)
		expect(started.PlayerEvent.BroadcastingRoomInstanceId).toBe(1000777)

		// Every read carries it while it runs: the record, the feed, the bulk read, the envelope.
		const record = (await (await get(`/api/playerevents/v1/${id}`)).json()) as PlayerEvent
		expect(record.BroadcastingRoomInstanceId).toBe(1000777)
		const feed = (await (await get('/api/playerevents/v1')).json()) as PlayerEvent[]
		expect(feed.find((e) => e.PlayerEventId === id)?.BroadcastingRoomInstanceId).toBe(1000777)
		const bulk = (await (await get(`/api/playerevents/v1/bulk?id=${id}`)).json()) as PlayerEvent[]
		expect(bulk[0]?.BroadcastingRoomInstanceId).toBe(1000777)
		const v2 = (await (await get(`/api/playerevents/v2/${id}`)).json()) as PlayerEventResult
		expect(v2.PlayerEvent.BroadcastingRoomInstanceId).toBe(1000777)

		// An edit rewrites the blob, but the broadcast is not on it: neither lost nor stored.
		await post(`/api/playerevents/v2/${id}`, { Name: 'Broadcast Night (renamed)' })
		const blob = await env.DB.prepare('SELECT data FROM event WHERE id = ?1')
			.bind(id)
			.first<{ data: string }>()
		expect(Object.hasOwn(JSON.parse(blob!.data) as object, 'BroadcastingRoomInstanceId')).toBe(
			false
		)
		expect(
			((await (await get(`/api/playerevents/v1/${id}`)).json()) as PlayerEvent)
				.BroadcastingRoomInstanceId
		).toBe(1000777)

		// Once the room server reports the stop, a stop answers with no instance.
		await env.DB.prepare('DELETE FROM event_broadcast WHERE event_id = ?1').bind(id).run()
		res = await broadcast({ PlayerEventId: id, BroadcastRoomInstanceId: null })
		expect(
			((await res.json()) as PlayerEventResult).PlayerEvent.BroadcastingRoomInstanceId
		).toBeNull()
		res = await broadcast({ PlayerEventId: id })
		expect(
			((await res.json()) as PlayerEventResult).PlayerEvent.BroadcastingRoomInstanceId
		).toBeNull()

		// Creator only; a bad body, an unknown event and no token are refused.
		expect((await broadcast({ PlayerEventId: id }, '43')).status).toBe(403)
		expect((await broadcast({ PlayerEventId: 999999 })).status).toBe(404)
		expect((await broadcast({})).status).toBe(400)
		expect((await broadcast({ PlayerEventId: id, BroadcastRoomInstanceId: 'x' })).status).toBe(400)
		const anonymous = await exports.default.fetch(`${ORIGIN}/api/playerevents/v1/broadcast`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ PlayerEventId: id }),
		})
		expect(anonymous.status).toBe(401)

		// A live public event would skew the feed and profile tests that count events.
		expect((await post(`/api/playerevents/v2/delete/${id}`, undefined)).status).toBe(200)
	})

	test('POST /api/playerevents/v1/respond rejects a bad body, an unknown event and no token', async () => {
		const event = await create({ RoomId: 3, Name: 'Guarded' })

		expect(
			(
				await exports.default.fetch(`${ORIGIN}/api/playerevents/v1/respond`, {
					method: 'POST',
					body: JSON.stringify({ PlayerEventId: event.PlayerEventId, Type: 0 }),
				})
			).status
		).toBe(401)

		// An unrecognized Type is rejected rather than defaulted — stored as Going it
		// would silently inflate the count.
		expect((await post('/api/playerevents/v1/respond', { PlayerEventId: 1, Type: 7 })).status).toBe(
			400
		)
		expect((await post('/api/playerevents/v1/respond', { Type: 0 })).status).toBe(400)
		expect((await post('/api/playerevents/v1/respond', {})).status).toBe(400)
		expect(
			(await post('/api/playerevents/v1/respond', { PlayerEventId: 999999, Type: 0 })).status
		).toBe(404)
	})

	test('POST /api/playerevents/v1/report files a report row against the event', async () => {
		const event = await create({ RoomId: 58, Name: 'Reportable', StartTime: at(HOUR) }, '43')

		const res = await post(
			'/api/playerevents/v1/report',
			{ ReportCategory: 101, PlayerEventId: event.PlayerEventId, Details: 'bad event' },
			'42'
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({ success: true, error: '' })

		// One row in the shared report table, marked as an event report by `event_id` —
		// with the reported player and the room filled in FROM the event, not the body.
		const row = await env.DB.prepare('SELECT * FROM report WHERE event_id = ?1')
			.bind(event.PlayerEventId)
			.first<Record<string, unknown>>()
		expect(row).toMatchObject({
			reporter_player_id: 42,
			reported_player_id: 43, // the event's creator
			report_category: 101,
			details: 'bad event',
			room_id: 58,
			event_id: event.PlayerEventId,
			banned: 0, // filed unbanned, like any report
		})

		// A body with no usable event id, and one naming an event that doesn't exist —
		// both answer the same envelope shape as the success branch.
		expect(await (await post('/api/playerevents/v1/report', { Details: 'x' })).json()).toEqual({
			success: false,
			error: 'PlayerEventId is required',
		})
		const unknown = await post('/api/playerevents/v1/report', { PlayerEventId: 999999 })
		expect(unknown.status).toBe(404)
		expect(await unknown.json()).toEqual({ success: false, error: 'No such event' })

		// Auth-gated: the reporter comes from the token, so there's no filing one signed out.
		expect(
			(
				await exports.default.fetch(`${ORIGIN}/api/playerevents/v1/report`, {
					method: 'POST',
					body: JSON.stringify({ PlayerEventId: event.PlayerEventId }),
				})
			).status
		).toBe(401)
	})

	test('POST /api/playerevents/v1/bulkInvite adds invitees as Pending without overwriting answers', async () => {
		const event = await create({ RoomId: 3, Name: 'Invite Test', StartTime: at(HOUR) })
		const id = event.PlayerEventId

		// 43 declines BEFORE being invited — the invite must not flip that back.
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 2 }, '43')

		const res = await post(
			'/api/playerevents/v1/bulkInvite',
			// 42 is the caller (already on the event) and 187 is repeated — both are skipped.
			{ PlayerEventId: id, InvitedPlayerIds: [187, 2, 187, 42, 43] },
			'42'
		)
		expect(res.status).toBe(200)
		const body = (await res.json()) as PlayerEventResult
		expect(body.Result).toBe(0)
		// Only the creator: an invite is Pending, not Going, so the two newly invited don't
		// count until they answer — and 43 keeps their decline.
		expect(body.PlayerEvent.AttendeeCount).toBe(1)

		const responses = (await (await get(`/api/playerevents/v1/${id}/responses`)).json()) as Array<{
			PlayerId: number
			Type: number
		}>
		expect(
			responses.sort((a, b) => a.PlayerId - b.PlayerId).map((r) => [r.PlayerId, r.Type])
		).toEqual([
			[2, 3],
			[42, 0],
			[43, 2],
			[187, 3],
		])

		// Re-inviting is a no-op, not a reset: 43 still declines and the count holds.
		const again = await post(
			'/api/playerevents/v1/bulkInvite',
			{ PlayerEventId: id, InvitedPlayerIds: [187, 43] },
			'42'
		)
		expect(((await again.json()) as PlayerEventResult).PlayerEvent.AttendeeCount).toBe(1)

		// An empty list is a no-op that still answers the event.
		const none = await post('/api/playerevents/v1/bulkInvite', {
			PlayerEventId: id,
			InvitedPlayerIds: [],
		})
		expect(((await none.json()) as PlayerEventResult).PlayerEvent.AttendeeCount).toBe(1)

		// Accepting the invite is an ordinary respond: Pending becomes Going and counts.
		const accepted = await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 0 }, '2')
		expect(((await accepted.json()) as PlayerEventResult).PlayerEvent.AttendeeCount).toBe(2)

		// Pending is the server's mark, not an answer a player can give.
		expect(
			(await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 3 }, '187')).status
		).toBe(400)
	})

	test('POST /api/playerevents/v1/bulkInvite notifies only the players it actually added', async () => {
		const hub = env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		const event = await create({ RoomId: 3, Name: 'Invite Frames', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		// 43 answers first, so the invite leaves them alone — and must not notify them.
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 1 }, '43')

		await hub.fetch('http://do/all', { method: 'DELETE' })
		await post('/api/playerevents/v1/bulkInvite', { PlayerEventId: id, InvitedPlayerIds: [2, 43] })
		const sent = (await (await hub.fetch('http://do/all')).json()) as Array<{
			playerId: number
			notificationType: number
			data: Record<string, Record<string, unknown>>
		}>

		// ONE frame, to the one player who gained a row: the invitation Message. No
		// PlayerEventResponseChanged — a Pending row is not a response; that frame is the
		// responder's, sent by `respond` once they answer. 43 kept their answer, so nothing
		// changed for them and nothing is pushed.
		expect(sent).toHaveLength(1)
		expect(sent[0]!.playerId).toBe(2)
		expect(sent[0]!.notificationType).toBe(2) // MessageReceived

		// A PlayerEventInvitation (81) Message from the inviter, naming the event on
		// PlayerEventId and as a string in Data.
		expect(sent[0]!.data).toMatchObject({
			FromPlayerId: 42,
			ToPlayerId: 2,
			Type: 81,
			Data: String(id),
			PlayerEventId: id,
		})
		// Stored under the same id, so an offline invitee finds it on login.
		const frameId = (sent[0]!.data as unknown as { Id: number }).Id
		expect(frameId).toBeGreaterThan(0)
		const inbox = (await (
			await exports.default.fetch(`${ORIGIN}/api/messages/v2/get`, { headers: await bearer('2') })
		).json()) as Array<{ Id: number; Type: number; PlayerEventId: number | null }>
		expect(inbox.find((m) => m.Id === frameId)).toMatchObject({ Type: 81, PlayerEventId: id })
	})

	test('POST /api/playerevents/v1/respond pushes PlayerEventResponseChanged to the responder', async () => {
		const hub = env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		const event = await create({ RoomId: 3, Name: 'RSVP Frames', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		await post('/api/playerevents/v1/bulkInvite', { PlayerEventId: id, InvitedPlayerIds: [2] })

		// The invitee accepts: THIS is where their response frame comes from — the frame
		// that populates the event on their client — carrying their row as it now stands.
		await hub.fetch('http://do/all', { method: 'DELETE' })
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 0 }, '2')
		const sent = (await (await hub.fetch('http://do/all')).json()) as Array<{
			playerId: number
			notificationType: number
			data: Record<string, Record<string, unknown>>
		}>
		expect(sent).toHaveLength(1)
		expect(sent[0]!.playerId).toBe(2)
		expect(sent[0]!.notificationType).toBe(83) // PlayerEventResponseChanged

		// BOTH nested objects are present — the client dereferences them without a null
		// guard, so a missing one is a NullReferenceException rather than a blank field.
		// The event carries the count as recomputed AFTER the answer.
		expect(sent[0]!.data.PlayerEvent).toMatchObject({
			playerEventId: id,
			name: 'RSVP Frames',
			attendeeCount: 2,
		})
		expect(sent[0]!.data.PlayerEventResponse).toEqual({
			PlayerEventResponseId: expect.any(Number),
			PlayerEventId: id,
			PlayerId: 2,
			CreatedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/),
			Type: 0,
		})

		// Changing the answer pushes again, with the same row id and the new Type — the
		// upsert updates in place, so the frame's id matches what the RSVP list serves.
		await hub.fetch('http://do/all', { method: 'DELETE' })
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 2 }, '2')
		const again = (await (await hub.fetch('http://do/all')).json()) as typeof sent
		expect(again).toHaveLength(1)
		expect(again[0]!.data.PlayerEventResponse).toMatchObject({
			PlayerEventResponseId: sent[0]!.data.PlayerEventResponse!.PlayerEventResponseId,
			Type: 2,
		})
		expect(again[0]!.data.PlayerEvent).toMatchObject({ attendeeCount: 1 })
	})

	test('a deleted event’s id is never reused by a later create', async () => {
		// Ids used to be MAX(id) + 1 over the table, so deleting the newest event handed its
		// id to the next one created — which then inherited everything still filed under
		// that id outside the event's own rows (an invitation message, the client's cache).
		const first = await create({ RoomId: 3, Name: 'First', StartTime: at(HOUR) })
		expect(
			(await post(`/api/playerevents/v2/delete/${first.PlayerEventId}`, undefined)).status
		).toBe(200)
		const second = await create({ RoomId: 3, Name: 'Second', StartTime: at(HOUR) })
		expect(second.PlayerEventId).toBeGreaterThan(first.PlayerEventId)
		// And the replacement starts with its own guest list: just its creator.
		const responses = (await (
			await get(`/api/playerevents/v1/${second.PlayerEventId}/responses`)
		).json()) as Array<{ PlayerId: number }>
		expect(responses.map((r) => r.PlayerId)).toEqual([42])
	})

	test('editing an event pushes PlayerEventUpdated to everyone Going, and only them', async () => {
		const hub = env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		const event = await create({ RoomId: 3, Name: 'Before', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		// 2 is Going, 43 is Interested, 44 declined, 45 is invited and still Pending.
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 0 }, '2')
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 1 }, '43')
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 2 }, '44')
		await post('/api/playerevents/v1/bulkInvite', { PlayerEventId: id, InvitedPlayerIds: [45] })

		const frames = async () =>
			(await (await hub.fetch('http://do/all')).json()) as Array<{
				playerId: number
				notificationType: number
				data: Record<string, unknown>
			}>

		// The whole-event update: the creator (Going from create) and 2 hear about it, with
		// the event as it now stands in the camelCase projection PlayerEventCreated uses.
		await hub.fetch('http://do/all', { method: 'DELETE' })
		const res = await post(`/api/playerevents/v2/${id}`, { Name: 'After' })
		expect(res.status).toBe(200)
		const sent = await frames()
		expect(sent.map((s) => [s.playerId, s.notificationType])).toEqual([
			[2, 81], // PlayerEventUpdated
			[42, 81],
		])
		for (const frame of sent) {
			expect(frame.data).toMatchObject({ playerEventId: id, name: 'After', attendeeCount: 2 })
		}

		// A single-field edit pushes the same frame to the same audience.
		await hub.fetch('http://do/all', { method: 'DELETE' })
		const renamed = await exports.default.fetch(`${ORIGIN}/api/playerevents/v2/${id}/name`, {
			method: 'PUT',
			headers: { ...(await bearer('42')), 'content-type': 'application/x-www-form-urlencoded' },
			body: new URLSearchParams({ name: 'Renamed' }),
		})
		expect(renamed.status).toBe(200)
		const again = await frames()
		expect(again.map((s) => [s.playerId, s.notificationType])).toEqual([
			[2, 81],
			[42, 81],
		])
		expect(again[0]!.data).toMatchObject({ name: 'Renamed' })
	})

	test('the multi-instance edit stores the four settings and pushes PlayerEventUpdated', async () => {
		const hub = env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		const event = await create({ RoomId: 3, Name: 'Multi', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 0 }, '2')

		const put = async (fields: Record<string, string>, as = '42') =>
			exports.default.fetch(`${ORIGIN}/api/playerevents/v2/${id}/multiinstance`, {
				method: 'PUT',
				headers: { ...(await bearer(as)), 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams(fields),
			})

		// The client's own body: .NET booleans, enum NAMES for the permissions, and
		// `supportsMultiInstanceRoomChat` with the `s` the record's key lacks.
		await hub.fetch('http://do/all', { method: 'DELETE' })
		const res = await put({
			isMultiInstance: 'True',
			supportsMultiInstanceRoomChat: 'True',
			defaultBroadcastPermissions: 'RoomOwners',
			canRequestBroadcastPermissions: 'All',
		})
		expect(res.status).toBe(200)
		const body = (await res.json()) as { Result: number; PlayerEvent: Record<string, unknown> }
		expect(body.Result).toBe(0)
		expect(body.PlayerEvent).toMatchObject({
			PlayerEventId: id,
			Name: 'Multi',
			IsMultiInstance: true,
			SupportMultiInstanceRoomChat: true,
			DefaultBroadcastPermissions: 256,
			CanRequestBroadcastPermissions: 2147483647,
		})
		const sent = (await (await hub.fetch('http://do/all')).json()) as Array<{
			playerId: number
			notificationType: number
			data: Record<string, unknown>
		}>
		expect(sent.map((s) => [s.playerId, s.notificationType])).toEqual([
			[2, 81], // PlayerEventUpdated
			[42, 81],
		])
		expect(sent[0]!.data).toMatchObject({
			playerEventId: id,
			isMultiInstance: true,
			defaultBroadcastPermissions: 256,
		})

		// An absent field keeps its stored value.
		const partial = await put({ isMultiInstance: 'False', defaultBroadcastPermissions: 'None' })
		expect(((await partial.json()) as typeof body).PlayerEvent).toMatchObject({
			IsMultiInstance: false,
			SupportMultiInstanceRoomChat: true,
			DefaultBroadcastPermissions: 0,
			CanRequestBroadcastPermissions: 2147483647,
		})

		// Unreadable values are refused, and only the creator may edit.
		expect((await put({ defaultBroadcastPermissions: 'Everyone' })).status).toBe(400)
		expect((await put({ isMultiInstance: 'yes' })).status).toBe(400)
		expect((await put({ isMultiInstance: 'True' }, '2')).status).toBe(403)
	})

	test('deleting an event pushes PlayerEventDeleted to everyone who was Going, and only them', async () => {
		const hub = env.RECFLARE_NOTIFICATIONS_HUB.getByName('global')
		const event = await create({ RoomId: 3, Name: 'Doomed', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 0 }, '2')
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 1 }, '43')
		await post('/api/playerevents/v1/bulkInvite', { PlayerEventId: id, InvitedPlayerIds: [45] })

		await hub.fetch('http://do/all', { method: 'DELETE' })
		const res = await post(`/api/playerevents/v2/delete/${id}`, undefined)
		expect(res.status).toBe(200)
		const sent = (await (await hub.fetch('http://do/all')).json()) as Array<{
			playerId: number
			notificationType: number
			data: Record<string, unknown>
		}>
		// The audience is read before the RSVP rows are deleted with the event; the frame
		// is just the id, there being no event left to carry.
		expect(sent).toEqual([
			{ playerId: 2, notificationType: 82, data: { PlayerEventId: id } }, // PlayerEventDeleted
			{ playerId: 42, notificationType: 82, data: { PlayerEventId: id } },
		])
	})

	test('POST /api/playerevents/v1/bulkInvite is gated on the caller being on the event', async () => {
		const event = await create({ RoomId: 3, Name: 'Invite Gate', StartTime: at(HOUR) })
		const id = event.PlayerEventId
		const invite = async (body: unknown, sub = '42'): Promise<Response> =>
			post('/api/playerevents/v1/bulkInvite', body, sub)

		expect(
			(
				await exports.default.fetch(`${ORIGIN}/api/playerevents/v1/bulkInvite`, {
					method: 'POST',
					body: JSON.stringify({ PlayerEventId: id, InvitedPlayerIds: [2] }),
				})
			).status
		).toBe(401)

		// 44 has no response row on this event — not theirs to invite to.
		expect((await invite({ PlayerEventId: id, InvitedPlayerIds: [2] }, '44')).status).toBe(403)
		// …until they respond, which puts them on it.
		await post('/api/playerevents/v1/respond', { PlayerEventId: id, Type: 1 }, '44')
		expect((await invite({ PlayerEventId: id, InvitedPlayerIds: [2] }, '44')).status).toBe(200)

		expect((await invite({ PlayerEventId: 999999, InvitedPlayerIds: [2] })).status).toBe(404)
		expect((await invite({ InvitedPlayerIds: [2] })).status).toBe(400)
		expect((await invite({ PlayerEventId: id })).status).toBe(400)
		expect((await invite({})).status).toBe(400)
	})

	test('POST /api/playerevents/v2/:eventId edits only what the body carries, creator-only', async () => {
		const event = await create({
			RoomId: 5,
			SubRoomId: 6,
			ClubId: 9,
			Name: 'Original',
			Description: 'Original description',
			StartTime: at(5 * HOUR),
			EndTime: at(6 * HOUR),
		})
		const path = `/api/playerevents/v2/${event.PlayerEventId}`

		expect(
			(await exports.default.fetch(`${ORIGIN}${path}`, { method: 'POST', body: '{}' })).status
		).toBe(401)
		// 43 didn't create it.
		expect((await post(path, { Name: 'Hijacked' }, '43')).status).toBe(403)
		expect((await post('/api/playerevents/v2/999999', { Name: 'Nope' })).status).toBe(404)

		const res = await post(path, { Name: 'Renamed' })
		expect(res.status).toBe(200)
		const body = (await res.json()) as PlayerEventResult
		expect(body.Result).toBe(0)
		// Only the name moved; a partial post can't blank out the rest.
		expect(body.PlayerEvent).toEqual({ ...event, Name: 'Renamed' })

		// And it stuck — read back as the bare record, which the envelope's event is not.
		expect(await (await get(`/api/playerevents/v1/${event.PlayerEventId}`)).json()).toEqual(
			asRecord(body.PlayerEvent)
		)
	})

	test('POST /api/playerevents/v2/:eventId clears a nullable id when the body sends null', async () => {
		const event = await create({ RoomId: 5, SubRoomId: 6, ClubId: 9, Name: 'Clearable' })
		const res = await post(`/api/playerevents/v2/${event.PlayerEventId}`, {
			// Nested form again, and an explicit null — absent leaves the value alone,
			// null genuinely clears it.
			PlayerEvent: { ClubId: null, ImageName: null },
		})
		const updated = ((await res.json()) as PlayerEventResult).PlayerEvent
		expect(updated.ClubId).toBeNull()
		// Cleared on the record; with no room picture it is served the default.
		expect(updated.ImageName).toBe(FALLBACK_EVENT_IMAGE)
		expect(
			((await (await get(`/api/playerevents/v1/${event.PlayerEventId}`)).json()) as PlayerEvent)
				.ImageName
		).toBe(FALLBACK_EVENT_IMAGE)
		// The fallback is served, never stored: the record itself still holds null.
		const raw = await env.DB.prepare(
			"SELECT json_extract(data, '$.ImageName') AS img FROM event WHERE id = ?1"
		)
			.bind(event.PlayerEventId)
			.first<{ img: string | null }>()
		expect(raw!.img).toBeNull()
		expect(updated.SubRoomId).toBe(6)
	})

	test('an event without a picture is served its room picture, which is never stored', async () => {
		await env.DB.prepare('INSERT INTO room (data) VALUES (?1)')
			.bind(JSON.stringify({ RoomId: 97_501, Name: 'Pictured', ImageName: 'room-pic.png' }))
			.run()
		const event = await create({ RoomId: 97_501, Name: 'No Banner' })
		expect(event.ImageName).toBe('room-pic.png')
		const read = async () =>
			((await (await get(`/api/playerevents/v1/${event.PlayerEventId}`)).json()) as PlayerEvent)
				.ImageName
		expect(await read()).toBe('room-pic.png')
		const stored = async () =>
			(await env.DB.prepare(
				"SELECT json_extract(data, '$.ImageName') AS img FROM event WHERE id = ?1"
			)
				.bind(event.PlayerEventId)
				.first<{ img: string | null }>())!.img
		expect(await stored()).toBeNull()

		// An RSVP rewrites the event (its attendee count) and must not save the fallback.
		await post(
			'/api/playerevents/v1/respond',
			{ PlayerEventId: event.PlayerEventId, Type: 0 },
			'43'
		)
		expect(await stored()).toBeNull()

		// A picture of its own wins.
		await env.DB.prepare(
			"UPDATE event SET data = json_set(data, '$.ImageName', 'own.png') WHERE id = ?1"
		)
			.bind(event.PlayerEventId)
			.run()
		expect(await read()).toBe('own.png')
	})

	test('POST /api/playerevents/v2/delete/:eventId removes the event, its RSVPs and its tags', async () => {
		const event = await create({
			RoomId: 3,
			Name: 'Cancelled',
			StartTime: at(HOUR),
			Tags: [{ tag: 'meetup', type: 2 }],
		})
		const eventId = event.PlayerEventId
		// Someone else RSVPs, so there is more than the creator's own row to clean up.
		await post('/api/playerevents/v1/respond', { PlayerEventId: eventId, Type: 1 }, '43')

		const rows = async (table: string) =>
			(
				await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE event_id = ?1`)
					.bind(eventId)
					.first<{ n: number }>()
			)?.n
		expect(await rows('event_attendee')).toBe(2)
		expect(await rows('event_tag')).toBe(1)

		// Auth-gated, and creator-only.
		expect(
			(
				await exports.default.fetch(`${ORIGIN}/api/playerevents/v2/delete/${eventId}`, {
					method: 'POST',
				})
			).status
		).toBe(401)
		expect((await post(`/api/playerevents/v2/delete/${eventId}`, {}, '43')).status).toBe(403)
		expect((await post('/api/playerevents/v2/delete/999999', {})).status).toBe(404)

		const res = await post(`/api/playerevents/v2/delete/${eventId}`, {})
		expect(res.status).toBe(200)
		// Both payload fields are null: the event is gone, so the envelope reports only that
		// the delete succeeded. NOT the shape the other v2 routes answer with.
		expect(await res.json()).toEqual({ PlayerEvent: null, Result: 0, TagModifyResult: null })

		// Gone, and nothing left hanging off it: orphan RSVPs would keep being counted and
		// orphan tags would keep answering `#tag` searches.
		expect((await get(`/api/playerevents/v1/${eventId}`)).status).toBe(404)
		expect(await rows('event_attendee')).toBe(0)
		expect(await rows('event_tag')).toBe(0)
	})

	test('DELETE /api/playerevents/v2/delete/:eventId works too', async () => {
		// The path names the verb, but a client reaching for the HTTP one is right as well.
		const event = await create({ RoomId: 3, Name: 'Also Cancelled', StartTime: at(HOUR) })
		const res = await exports.default.fetch(
			`${ORIGIN}/api/playerevents/v2/delete/${event.PlayerEventId}`,
			{ method: 'DELETE', headers: await bearer('42') }
		)
		expect(res.status).toBe(200)
		expect((await get(`/api/playerevents/v1/${event.PlayerEventId}`)).status).toBe(404)
	})

	test('POST /api/playerevents/v2/:eventId cannot move ownership or the attendee count', async () => {
		const event = await create({ RoomId: 5, Name: 'Fixed' })
		const res = await post(`/api/playerevents/v2/${event.PlayerEventId}`, {
			PlayerEventId: 424242,
			CreatorPlayerId: 43,
			AttendeeCount: 500,
		})
		const updated = ((await res.json()) as PlayerEventResult).PlayerEvent
		expect(updated.PlayerEventId).toBe(event.PlayerEventId)
		expect(updated.CreatorPlayerId).toBe(42)
		expect(updated.AttendeeCount).toBe(1)
	})

	// ---- Single-field edits (PUT …/v2/:eventId/:field) -----------------------

	/** A form-encoded single-field edit — the encoding the client sends on these. */
	const putForm = async (
		path: string,
		fields: Record<string, string>,
		sub: string | null = '42'
	): Promise<Response> =>
		exports.default.fetch(`${ORIGIN}${path}`, {
			method: 'PUT',
			headers: {
				...(sub === null ? {} : await bearer(sub)),
				'content-type': 'application/x-www-form-urlencoded',
			},
			body: new URLSearchParams(fields).toString(),
		})

	const putJson = async (path: string, body: unknown, sub = '42'): Promise<Response> =>
		exports.default.fetch(`${ORIGIN}${path}`, {
			method: 'PUT',
			headers: { ...(await bearer(sub)), 'content-type': 'application/json' },
			body: JSON.stringify(body),
		})

	/** The envelope's event out of a 200 from one of the edits. */
	const edited = async (res: Response): Promise<PlayerEventEnvelope> => {
		expect(res.status).toBe(200)
		const body = (await res.json()) as PlayerEventResult
		expect(body.Result).toBe(0)
		return body.PlayerEvent
	}

	test('PUT /api/playerevents/v2/:eventId/time moves either bound independently', async () => {
		const event = await create({
			RoomId: 5,
			Name: 'Reschedulable',
			StartTime: at(5 * HOUR),
			EndTime: at(6 * HOUR),
		})
		const path = `/api/playerevents/v2/${event.PlayerEventId}/time`

		// The client sends .NET tick precision; it is stored trimmed to seconds.
		const moved = await edited(
			await putForm(path, {
				startTime: at(7 * HOUR).replace('Z', '.0000000Z'),
				endTime: at(9 * HOUR).replace('Z', '.0000000Z'),
			})
		)
		expect(moved).toEqual({ ...event, StartTime: at(7 * HOUR), EndTime: at(9 * HOUR) })

		// One bound alone keeps the other.
		const nudged = await edited(await putForm(path, { endTime: at(10 * HOUR) }))
		expect(nudged.StartTime).toBe(at(7 * HOUR))
		expect(nudged.EndTime).toBe(at(10 * HOUR))

		// A day exactly is allowed — the cap is "at most a day", not "under a day".
		const full = await edited(await putForm(path, { endTime: at(7 * HOUR + DAY) }))
		expect(full.EndTime).toBe(at(7 * HOUR + DAY))
	})

	test('PUT /api/playerevents/v2/:eventId/time refuses rubbish and a backwards window', async () => {
		const event = await create({
			RoomId: 5,
			Name: 'Fixed Window',
			StartTime: at(5 * HOUR),
			EndTime: at(6 * HOUR),
		})
		const path = `/api/playerevents/v2/${event.PlayerEventId}/time`

		// Present but unparseable is refused rather than dropped: a reschedule that
		// silently did nothing is worse than a refusal.
		expect((await putForm(path, { startTime: 'tomorrowish' })).status).toBe(400)
		// An end before the start, checked against the STORED bound when only one is sent.
		expect((await putForm(path, { endTime: at(4 * HOUR) })).status).toBe(400)
		expect((await putForm(path, { startTime: at(9 * HOUR), endTime: at(8 * HOUR) })).status).toBe(
			400
		)
		// And a window longer than a day, resolved the same way.
		expect((await putForm(path, { endTime: at(5 * HOUR + DAY + 1000) })).status).toBe(400)
		expect((await putForm(path, { startTime: at(-DAY) })).status).toBe(400)
		expect(
			(await putForm(path, { startTime: at(2 * DAY), endTime: at(2 * DAY + DAY + 1000) })).status
		).toBe(400)
		// An empty body changes nothing, and is not an error.
		expect((await edited(await putForm(path, {}))).StartTime).toBe(at(5 * HOUR))
		// …and nothing stuck.
		const stored = (await (
			await get(`/api/playerevents/v1/${event.PlayerEventId}`)
		).json()) as PlayerEvent
		expect(stored.EndTime).toBe(at(6 * HOUR))
	})

	test('PUT /api/playerevents/v2/:eventId/accessibility takes the enum name', async () => {
		const event = await create({ RoomId: 5, Name: 'Visible', Accessibility: 1 })
		const path = `/api/playerevents/v2/${event.PlayerEventId}/accessibility`

		// The NAME is what the client sends here.
		expect((await edited(await putForm(path, { accessibility: 'Unlisted' }))).Accessibility).toBe(2)
		// Case-insensitively…
		expect((await edited(await putForm(path, { accessibility: 'private' }))).Accessibility).toBe(0)
		// …and the ordinal works too.
		expect((await edited(await putForm(path, { accessibility: '4' }))).Accessibility).toBe(4)

		// Anything else is refused rather than stored verbatim — guessing a visibility
		// wrong is what shows a private event to everyone.
		expect((await putForm(path, { accessibility: 'Secret' })).status).toBe(400)
		expect((await putForm(path, { accessibility: '9' })).status).toBe(400)
		expect((await putForm(path, {})).status).toBe(400)
		expect(
			((await (await get(`/api/playerevents/v1/${event.PlayerEventId}`)).json()) as PlayerEvent)
				.Accessibility
		).toBe(4)
	})

	test('PUT /api/playerevents/v2/:eventId/tags replaces the whole set from a bare array', async () => {
		const event = await create({ RoomId: 5, Name: 'Taggable', Tags: ['meetup'] })
		const path = `/api/playerevents/v2/${event.PlayerEventId}/tags`

		// A bare JSON array, not an object — and a replace, not a merge, so `meetup` goes.
		// Names, since this token names no build (a newer build would get the pairs).
		const tagged = await edited(await putJson(path, ['tag1', '#Class']))
		expect(tagged.Tags).toEqual(['class', 'tag1'])
		// The envelope's TagModifyResult reports the same set the client redraws chips from.
		const body = (await (await putJson(path, ['workshops'])).json()) as PlayerEventResult
		expect(body.TagModifyResult).toEqual({ Result: 0, Tags: ['workshops'] })

		// `[]` clears them; a non-array body is refused.
		expect((await edited(await putJson(path, []))).Tags).toEqual([])
		expect((await putJson(path, { Tags: ['nope'] })).status).toBe(400)
		expect(
			(
				(await (
					await get(`/api/playerevents/v1/${event.PlayerEventId}?includeDetails=True`)
				).json()) as PlayerEvent & { tags: EventTag[] }
			).tags
		).toEqual([])
	})

	test('PUT /api/playerevents/v2/:eventId/description rewrites the blurb; absent clears it', async () => {
		const event = await create({ RoomId: 5, Name: 'Described', Description: 'The old blurb' })
		const path = `/api/playerevents/v2/${event.PlayerEventId}/description`

		const written = await edited(
			await putForm(path, { description: 'fthe description of said event' })
		)
		expect(written).toEqual({ ...event, Description: 'fthe description of said event' })

		// An emptied text box sends no field at all, which clears it.
		expect((await edited(await putForm(path, {}))).Description).toBe('')

		// Capped at the stored length, and refused rather than truncated.
		expect((await putForm(path, { description: 'd'.repeat(513) })).status).toBe(400)
		expect((await putForm(path, { description: 'd'.repeat(512) })).status).toBe(200)
	})

	test('PUT /api/playerevents/v2/:eventId/name retitles, refusing a blank or overlong one', async () => {
		const event = await create({ RoomId: 5, Name: 'Before' })
		const path = `/api/playerevents/v2/${event.PlayerEventId}/name`

		const renamed = await edited(
			await putForm(path, { name: 'an event in the future I should be able to editx' })
		)
		expect(renamed).toEqual({
			...event,
			Name: 'an event in the future I should be able to editx',
		})
		// Stored trimmed.
		expect((await edited(await putForm(path, { name: '  Padded  ' }))).Name).toBe('Padded')

		// A blank name renders as a blank row, and the whole-event update reads one as
		// "leave it alone" — so it is refused outright here.
		expect((await putForm(path, { name: '   ' })).status).toBe(400)
		expect((await putForm(path, {})).status).toBe(400)
		expect((await putForm(path, { name: 'n'.repeat(65) })).status).toBe(400)
		expect((await putForm(path, { name: 'n'.repeat(64) })).status).toBe(200)
	})

	// One create, fourteen gated calls, and a read. The default 5s budget is what
	// this crossed on CI; the checks themselves are the same creator gate as above.
	test('the single-field edits are creator-only, like the whole-event update', async () => {
		const event = await create({ RoomId: 5, Name: 'Guarded' })
		const id = event.PlayerEventId
		for (const [field, fields] of [
			['time', { startTime: at(8 * HOUR) }],
			['accessibility', { accessibility: 'Public' }],
			['description', { description: 'nope' }],
			['name', { name: 'Hijacked' }],
		] as Array<[string, Record<string, string>]>) {
			expect((await putForm(`/api/playerevents/v2/${id}/${field}`, fields, null)).status).toBe(401)
			// 43 didn't create it.
			expect((await putForm(`/api/playerevents/v2/${id}/${field}`, fields, '43')).status).toBe(403)
			expect((await putForm(`/api/playerevents/v2/999999/${field}`, fields)).status).toBe(404)
		}
		// The tags edit takes JSON rather than a form, but is gated the same way.
		expect((await putJson(`/api/playerevents/v2/${id}/tags`, ['nope'], '43')).status).toBe(403)
		expect((await putJson('/api/playerevents/v2/999999/tags', ['nope'])).status).toBe(404)

		// Nothing moved.
		expect(await (await get(`/api/playerevents/v1/${id}`)).json()).toEqual(asRecord(event))
	}, 20_000)
})

describe('openapi', () => {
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
		// an incomplete spec. Hono's `:param` syntax becomes OpenAPI's `{param}`; the
		// `.on(['GET','POST'], …)` routes (the relationship mutations, invention update)
		// contribute both methods.
		const documented = new Set(
			Object.entries(spec.paths).flatMap(([path, ops]) =>
				Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`)
			)
		)
		expect([...documented].sort()).toEqual([
			'DELETE /api/customAvatarItems/v1/{id}',
			'DELETE /api/playerevents/v2/delete/{eventId}',
			'GET /api/CircuitChipLists/{list}',
			'GET /api/PlayerReporting/v1/moderationBlockDetails',
			'GET /api/PlayerReporting/v1/voteToKickReasons',
			'GET /api/activities/charades/v1/words/{activity}',
			'GET /api/announcement/v1/get',
			'GET /api/communityboard/v2/current',
			'GET /api/config/v1/amplitude',
			'GET /api/config/v1/azurespeech',
			'GET /api/config/v1/backtrace',
			'GET /api/config/v2',
			'GET /api/consumables/v2/getUnlocked',
			'GET /api/customAvatarItems/v1/featured',
			'GET /api/customAvatarItems/v1/hot',
			'GET /api/customAvatarItems/v1/isCreationAllowedForAccount',
			'GET /api/customAvatarItems/v1/isCreationEnabled',
			'GET /api/customAvatarItems/v1/isRenderingEnabled',
			'GET /api/customAvatarItems/v1/minPriceForPublicItem',
			'GET /api/customAvatarItems/v1/search',
			'GET /api/customAvatarItems/v2/fromCreator/{accountId}',
			'GET /api/equipment/v2/getUnlocked',
			'GET /api/gameconfigs/v1/all',
			'GET /api/images/v1/slideshow',
			'GET /api/images/v2/named',
			'GET /api/images/v3/feed/player/{playerId}',
			'GET /api/images/v4/player/{playerId}',
			'GET /api/images/v4/room/{roomId}',
			'GET /api/images/v5/bulk',
			'GET /api/images/v5/cheered/bulk',
			'GET /api/images/v5/player/{playerId}',
			'GET /api/images/v6',
			'GET /api/images/v6/{id}',
			'GET /api/inventions/v1',
			'GET /api/inventions/v1/details',
			'GET /api/inventions/v1/dormskinsfromids',
			'GET /api/inventions/v1/featured',
			'GET /api/inventions/v1/featureddormskins',
			'GET /api/inventions/v1/fromcreators',
			'GET /api/inventions/v1/fulllineageowner',
			'GET /api/inventions/v1/personaldetails/{inventionId}',
			'GET /api/inventions/v1/room',
			'GET /api/inventions/v1/specialTags',
			'GET /api/inventions/v1/tagfilters',
			'GET /api/inventions/v1/toptoday',
			'GET /api/inventions/v1/update',
			'GET /api/inventions/v1/version',
			'GET /api/inventions/v1/versions',
			'GET /api/inventions/v2/batch',
			'GET /api/inventions/v2/mine',
			'GET /api/inventions/v2/search',
			'GET /api/inventions/v3/publish',
			'GET /api/keepsakes/categories',
			'GET /api/keepsakes/globalconfig',
			'GET /api/keepsakes/rooms/{roomId}',
			'GET /api/messages/v1/favoriteFriendOnlineStatus',
			'GET /api/messages/v2/get',
			'GET /api/playerReputation/v1/{id}',
			'GET /api/playerReputation/v2/bulk',
			'GET /api/playerevents/v1',
			'GET /api/playerevents/v1/all',
			'GET /api/playerevents/v1/all/{playerId}',
			'GET /api/playerevents/v1/bulk',
			'GET /api/playerevents/v1/club/{clubId}',
			'GET /api/playerevents/v1/clubs',
			'GET /api/playerevents/v1/room/{roomId}',
			'GET /api/playerevents/v1/search',
			'GET /api/playerevents/v1/searchlive',
			'GET /api/playerevents/v1/tagfilters',
			'GET /api/playerevents/v1/{eventId}',
			'GET /api/playerevents/v1/{eventId}/responses',
			'GET /api/playerevents/v2/{eventId}',
			'GET /api/players/v1/playerPhotoTaggingSetting',
			'GET /api/players/v1/progression/xpEarnedToday',
			'GET /api/players/v1/progression/{id}',
			'GET /api/players/v2/progression/bulk',
			'GET /api/progressionEvents/active',
			'GET /api/progressionEvents/event/{id}',
			'GET /api/progressionEvents/record/{id}',
			'GET /api/purchasableXpBoosts/activations',
			'GET /api/quickPlay/v1/getandclear',
			'GET /api/referee/files',
			'GET /api/relationships/mutualfriends',
			'GET /api/relationships/v1/favorite',
			'GET /api/relationships/v1/ignore',
			'GET /api/relationships/v1/mute',
			'GET /api/relationships/v1/unfavorite',
			'GET /api/relationships/v1/unignore',
			'GET /api/relationships/v1/unmute',
			'GET /api/relationships/v2/acceptfriendrequest',
			'GET /api/relationships/v2/addfriend',
			'GET /api/relationships/v2/get',
			'GET /api/relationships/v2/removefriend',
			'GET /api/relationships/v2/sendfriendrequest',
			'GET /api/roomkeys/v1/mine',
			'GET /api/roomkeys/v1/room',
			'GET /api/rooms/v1/filters',
			'GET /api/versioncheck/islandedversions',
			'GET /api/versioncheck/v4',
			'GET /iam/me/channels/{type}',
			'GET /outfits/me',
			'GET /outfits/me/saved',
			'GET /voice/config',
			'POST /api/PlayerCheer/v1/SetSelectedCheer',
			'POST /api/PlayerCheer/v1/create',
			'POST /api/PlayerReporting/v1/deviceId',
			'POST /api/PlayerReporting/v1/hile',
			'POST /api/PlayerReporting/v1/instantKick',
			'POST /api/PlayerReporting/v1/moderationBlockDetails',
			'POST /api/PlayerReporting/v1/referee',
			'POST /api/PlayerReporting/v1/roomModKick',
			'POST /api/PlayerReporting/v3/create',
			'POST /api/PlayerReporting/v3/voteToKick',
			'POST /api/avatar/v1/lockeditems/bulk',
			'POST /api/avatar/v2/gifts/generate',
			'POST /api/chatreport/createChatReport',
			'POST /api/customAvatarItems/GetCustomAvatarItemCurrentSavesForLegacyAvatarItems',
			'POST /api/customAvatarItems/v1',
			'POST /api/customAvatarItems/v1/bulk',
			'POST /api/customAvatarItems/v1/{id}/report',
			'POST /api/gamesight/event',
			'POST /api/images/v1/cheer',
			'POST /api/images/v1/deletesaved',
			'POST /api/images/v1/modifydescription',
			'POST /api/images/v1/{id}/report',
			'POST /api/images/v2/modifyaccessibility',
			'POST /api/images/v4/uploadsaved',
			'POST /api/images/v5/cheered/bulk',
			'POST /api/inventions/v1/cheer',
			'POST /api/inventions/v1/dormskinsfromids',
			'POST /api/inventions/v1/report',
			'POST /api/inventions/v1/settags',
			'POST /api/inventions/v1/update',
			'POST /api/inventions/v1/updateprice',
			'POST /api/inventions/v2/accessibility',
			'POST /api/inventions/v2/batch',
			'POST /api/inventions/v2/cheer',
			'POST /api/inventions/v2/delete',
			'POST /api/inventions/v2/unpublish',
			'POST /api/inventions/v2/update',
			'POST /api/inventions/v2/updateprice',
			'POST /api/inventions/v4/publish',
			'POST /api/inventions/v6/save',
			'POST /api/inventions/v8/addversion',
			'POST /api/inventions/v9/save',
			'POST /api/messages/v1/friendOnlineStatus',
			'POST /api/messages/v1/sendMultiple',
			'POST /api/messages/v2/send',
			'POST /api/messages/v3/delete',
			'POST /api/playerReputation/v1/bulk',
			'POST /api/playerReputation/v2/bulk',
			'POST /api/playerevents/v1/broadcast',
			'POST /api/playerevents/v1/bulk',
			'POST /api/playerevents/v1/bulkInvite',
			'POST /api/playerevents/v1/report',
			'POST /api/playerevents/v1/respond',
			'POST /api/playerevents/v2',
			'POST /api/playerevents/v2/delete/{eventId}',
			'POST /api/playerevents/v2/{eventId}',
			'POST /api/players/v1/progression/bulk',
			'POST /api/players/v2/progression/bulk',
			'POST /api/playerwarnings',
			'POST /api/relationships/v1/favorite',
			'POST /api/relationships/v1/ignore',
			'POST /api/relationships/v1/mute',
			'POST /api/relationships/v1/unfavorite',
			'POST /api/relationships/v1/unignore',
			'POST /api/relationships/v1/unmute',
			'POST /api/relationships/v2/acceptfriendrequest',
			'POST /api/relationships/v2/addfriend',
			'POST /api/relationships/v2/removefriend',
			'POST /api/relationships/v2/sendfriendrequest',
			'POST /api/relationships/v2/updateVoiceVolume',
			'POST /api/rooms/v1/verifyRole',
			'POST /api/rooms/v3/report',
			'POST /api/sanitize/v1',
			'POST /api/sanitize/v1/isPure',
			'POST /api/sanitize/v2/isAllowed/bulk',
			'POST /api/v1/progression/bulk',
			'POST /outfits/bulk',
			'POST /statsigUserProperties',
			'PUT /api/customAvatarItems/v1/{id}',
			'PUT /api/inventions/v2/metadata',
			'PUT /api/playerevents/v2/{eventId}/accessibility',
			'PUT /api/playerevents/v2/{eventId}/description',
			'PUT /api/playerevents/v2/{eventId}/multiinstance',
			'PUT /api/playerevents/v2/{eventId}/name',
			'PUT /api/playerevents/v2/{eventId}/tags',
			'PUT /api/playerevents/v2/{eventId}/time',
			'PUT /api/players/v1/playerPhotoTaggingSetting',
			'PUT /outfits/me',
		])

		// Every operation carries a summary — an undescribed one renders as a bare path.
		for (const [path, ops] of Object.entries(spec.paths)) {
			for (const [method, op] of Object.entries(ops)) {
				expect(op.summary, `${method.toUpperCase()} ${path} has no summary`).toBeTruthy()
			}
		}
	})

	// Schemas are inlined rather than $ref'd into components: a `.meta({ id })`'d schema
	// used in a response emits a $ref this hono-openapi + zod v4 setup does not always
	// hoist, leaving a dangling reference that breaks the docs UI.
	test('the spec has no $refs', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/openapi.json`)
		const raw = await res.text()
		expect(raw.match(/\$ref/g)).toBeNull()
	})

	// `z.int()` carries the safe-integer range as its bounds, which Scalar would
	// otherwise show as the example value for every integer field (-9007199254740991).
	// withCleanSpec() supplies a placeholder instead; this guards the wrapper staying
	// wired up.
	test('integer fields carry a placeholder example', async () => {
		const res = await exports.default.fetch(`${ORIGIN}/openapi.json`)
		const raw = await res.text()
		const integers = raw.match(/"type":"integer"/g) ?? []
		expect(integers.length).toBeGreaterThan(0)
		expect(raw.match(/"example":12345/g)?.length).toBe(integers.length)
	})
})

// A ban follows the player, not just the account row it was written on: an evader makes
// a new account in seconds, so the block also reaches accounts sharing a PROVEN platform
// identity or an IP with a banned one. See bans-db.ts — and note the IP arm is the coarse
// one, which is why `BAN_EVASION_MATCH` can narrow or disable both linked arms.
describe('ban evasion', () => {
	/** Seed an account with the IPs it signed up / last logged in from. */
	const account = async (id: number, ips: { signupIp?: string; lastLoginIp?: string } = {}) => {
		await env.DB.prepare('INSERT OR IGNORE INTO account (data) VALUES (?1)')
			.bind(JSON.stringify({ accountId: id, username: `Evader${id}`, ...ips }))
			.run()
	}

	/** Link a proven platform identity to an account, as a verified login does. */
	const link = async (id: number, platform: number, platformId: string) => {
		await env.DB.prepare(
			`INSERT OR IGNORE INTO platform_account (account_id, platform, platform_id, linked_at)
			 VALUES (?1, ?2, ?3, ?4)`
		)
			.bind(id, platform, platformId, new Date().toISOString())
			.run()
	}

	/** File a report against `playerId` and convert it into a ban. */
	const ban = async (playerId: number, banExpires: string | null = null) => {
		const row = await createReport(env.DB, { reporterPlayerId: 1, reportedPlayerId: playerId })
		await banFromReport(env.DB, row.id, { banExpires })
	}

	test('a banned account is matched directly', async () => {
		await account(7001)
		await ban(7001)
		expect(await resolveBan(env.DB, 7001)).toMatchObject({ via: 'account', bannedAccountId: 7001 })
	})

	test('an unrelated account is not matched', async () => {
		await account(7002, { signupIp: '198.51.100.9' })
		await link(7002, 0, 'steam-clean')
		expect(await resolveBan(env.DB, 7002)).toBeNull()
	})

	test('an account sharing a signup IP with a banned account is matched', async () => {
		await account(7010, { signupIp: '203.0.113.7' })
		await ban(7010)
		await account(7011, { signupIp: '203.0.113.7' })

		const match = await resolveBan(env.DB, 7011)
		expect(match).toMatchObject({ via: 'ip', bannedAccountId: 7010 })
	})

	// The IPs are compared as SETS: the new account's last-login IP against the banned
	// account's signup IP counts, which is the shape evasion actually takes (sign up
	// somewhere else, come back to the same connection).
	test('a last-login IP matching a banned signup IP is matched', async () => {
		await account(7012, { signupIp: '203.0.113.20' })
		await ban(7012)
		await account(7013, { signupIp: '198.51.100.1', lastLoginIp: '203.0.113.20' })

		expect(await resolveBan(env.DB, 7013)).toMatchObject({ via: 'ip', bannedAccountId: 7012 })
	})

	// The blob remembers two addresses; the `account_ip` history remembers every one. The
	// arm reads both on both sides, so an address neither blob carries any more — a network
	// the banned player used once, and the new account refreshed its token from once — still
	// links them.
	test('an IP in either account’s history is matched', async () => {
		await account(7014, { signupIp: '203.0.113.14', lastLoginIp: '203.0.113.15' })
		await recordAccountIp(env.DB, 7014, '203.0.113.16')
		await ban(7014)
		// Shares nothing with the banned blob; shares the history address, in its own history.
		await account(7015, { signupIp: '198.51.100.15', lastLoginIp: '198.51.100.16' })
		await recordAccountIp(env.DB, 7015, '203.0.113.16')
		// Shares the banned account's history address as its own signup IP.
		await account(7016, { signupIp: '203.0.113.16' })
		// Shares the banned BLOB's address, through its own history only.
		await account(7017, { signupIp: '198.51.100.17' })
		await recordAccountIp(env.DB, 7017, '203.0.113.15')
		// Same networks as none of them.
		await account(7018, { signupIp: '198.51.100.18' })
		await recordAccountIp(env.DB, 7018, '198.51.100.19')

		for (const id of [7015, 7016, 7017]) {
			expect(await resolveBan(env.DB, id), String(id)).toMatchObject({
				via: 'ip',
				bannedAccountId: 7014,
			})
		}
		expect(await resolveBan(env.DB, 7018)).toBeNull()
		// The preview reads the same sources, naming the address each match was made on.
		expect(await linkedAccounts(env.DB, 7014)).toEqual([
			{ accountId: 7015, username: 'Evader7015', via: 'ip', value: '203.0.113.16' },
			{ accountId: 7016, username: 'Evader7016', via: 'ip', value: '203.0.113.16' },
			{ accountId: 7017, username: 'Evader7017', via: 'ip', value: '203.0.113.15' },
		])
	})

	test('an account sharing a platform identity with a banned account is matched', async () => {
		await account(7020)
		await link(7020, 0, 'steam-76561')
		await ban(7020)
		await account(7021)
		await link(7021, 0, 'steam-76561')

		expect(await resolveBan(env.DB, 7021)).toMatchObject({ via: 'platform', bannedAccountId: 7020 })
	})

	// The same id on a DIFFERENT platform is a different person — ids are namespaced per
	// platform, so the arm matches the pair, not the bare id.
	test('the same platform id on another platform is not matched', async () => {
		await account(7022)
		await link(7022, 0, 'id-collision')
		await ban(7022)
		await account(7023)
		await link(7023, 1, 'id-collision')

		expect(await resolveBan(env.DB, 7023)).toBeNull()
	})

	// Two accounts that merely both lack an IP have nothing in common — "unknown" must
	// never match "unknown", or every IP-less account would be banned by the first one.
	test('accounts with no IP at all are not matched to each other', async () => {
		await account(7030)
		await ban(7030)
		await account(7031)
		expect(await resolveBan(env.DB, 7031)).toBeNull()
		// Nor does an empty-string IP, which is what a login outside the CF edge stores.
		await account(7032, { signupIp: '', lastLoginIp: '' })
		expect(await resolveBan(env.DB, 7032)).toBeNull()
	})

	test('an expired ban reaches nobody, linked or not', async () => {
		await account(7040, { signupIp: '203.0.113.40' })
		await link(7040, 0, 'steam-expired')
		await ban(7040, '2020-01-01T00:00:00.000Z')
		await account(7041, { signupIp: '203.0.113.40' })
		await link(7041, 0, 'steam-expired')

		expect(await resolveBan(env.DB, 7040)).toBeNull()
		expect(await resolveBan(env.DB, 7041)).toBeNull()
	})

	// The strongest evidence is reported: a player whose own account is banned is told
	// that, not that their network was.
	test('a direct ban outranks a linked one', async () => {
		await account(7050, { signupIp: '203.0.113.50' })
		await ban(7050)
		await account(7051, { signupIp: '203.0.113.50' })
		await ban(7051)

		expect(await resolveBan(env.DB, 7051)).toMatchObject({ via: 'account', bannedAccountId: 7051 })
	})

	test('a platform match outranks an IP one', async () => {
		await account(7060, { signupIp: '203.0.113.60' })
		await ban(7060)
		await account(7061)
		await link(7061, 0, 'steam-both')
		await ban(7061)
		// 7062 shares an IP with 7060 and a platform identity with 7061.
		await account(7062, { signupIp: '203.0.113.60' })
		await link(7062, 0, 'steam-both')

		expect(await resolveBan(env.DB, 7062)).toMatchObject({ via: 'platform', bannedAccountId: 7061 })
	})

	// A signup has no account yet — the identity the request carries is all there is to
	// go on, and refusing it there is what stops the next account being created at all.
	test('an identity with no account is matched on its IP and platform id', async () => {
		await account(7070, { signupIp: '203.0.113.70' })
		await link(7070, 0, 'steam-signup')
		await ban(7070)

		expect(await resolveBan(env.DB, null, { identity: { ip: '203.0.113.70' } })).toMatchObject({
			via: 'ip',
			bannedAccountId: 7070,
		})
		expect(
			await resolveBan(env.DB, null, { identity: { platform: 0, platformId: 'steam-signup' } })
		).toMatchObject({ via: 'platform', bannedAccountId: 7070 })
		// An identity that matches nothing is not blocked.
		expect(
			await resolveBan(env.DB, null, {
				identity: { ip: '198.51.100.200', platform: 0, platformId: 'steam-unknown' },
			})
		).toBeNull()
		// And an identity carrying nothing at all can't be matched to anyone.
		expect(await resolveBan(env.DB, null, { identity: {} })).toBeNull()
	})

	// The arms an operator can turn off — and the one they cannot.
	test('BAN_EVASION_MATCH arms narrow the linked matching only', async () => {
		await account(7080, { signupIp: '203.0.113.80' })
		await link(7080, 0, 'steam-arms')
		await ban(7080)
		await account(7081, { signupIp: '203.0.113.80' }) // shares the IP only
		await account(7082)
		await link(7082, 0, 'steam-arms') // shares the identity only

		const arms = (value: string | undefined) => ({ arms: banEvasionMatch(value) })
		// Default: both arms reach.
		expect(await resolveBan(env.DB, 7081, arms(undefined))).toMatchObject({ via: 'ip' })
		expect(await resolveBan(env.DB, 7082, arms(undefined))).toMatchObject({ via: 'platform' })
		// Platform only: the household bystander is let through, the evader isn't.
		expect(await resolveBan(env.DB, 7081, arms('platform'))).toBeNull()
		expect(await resolveBan(env.DB, 7082, arms('platform'))).toMatchObject({ via: 'platform' })
		// Off: neither linked arm reaches...
		expect(await resolveBan(env.DB, 7081, arms('off'))).toBeNull()
		expect(await resolveBan(env.DB, 7082, arms('off'))).toBeNull()
		// ...but the ban itself still applies to the account it was handed to.
		expect(await resolveBan(env.DB, 7080, arms('off'))).toMatchObject({ via: 'account' })
	})

	test('banEvasionMatch reads the knob', () => {
		expect(banEvasionMatch(undefined)).toEqual({ ip: true, platform: true })
		expect(banEvasionMatch('ip,platform')).toEqual({ ip: true, platform: true })
		expect(banEvasionMatch(' PLATFORM ')).toEqual({ ip: false, platform: true })
		expect(banEvasionMatch('ip')).toEqual({ ip: true, platform: false })
		expect(banEvasionMatch('off')).toEqual({ ip: false, platform: false })
		expect(banEvasionMatch('none')).toEqual({ ip: false, platform: false })
		expect(banEvasionMatch('')).toEqual({ ip: false, platform: false })
		// `off` wins over anything else in the list, and a typo is ignored rather than
		// fatal — this is read on the matchmake path.
		expect(banEvasionMatch('off,ip')).toEqual({ ip: false, platform: false })
		expect(banEvasionMatch('ipv6')).toEqual({ ip: false, platform: false })
		expect(banEvasionMatch('ip,typo')).toEqual({ ip: true, platform: false })
	})
})
