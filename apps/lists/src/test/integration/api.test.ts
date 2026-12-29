import { adminSecretsStore, env, SELF } from 'cloudflare:test'
import { beforeAll, expect, it } from 'vitest'

import {
	CURATED_LIST_SCHEMA_DDL,
	PRESENCE_SCHEMA_DDL,
	ROOM_SCHEMA_DDL,
	seedRoomWithSubRooms,
	SUBROOM_SCHEMA_DDL,
} from '@repo/domain'

import { SCHEMA_DDL as CUSTOM_AVATAR_ITEM_SCHEMA_DDL } from '../../../../api/src/custom-avatar-items-db'
import { CATALOG_SCHEMA_DDL } from '../../../../econ/src/catalog-db'
import curatedLists from '../../../static/curated-lists.json'

import type { Env } from '../../context'

declare module 'cloudflare:test' {
	interface ProvidedEnv extends Env {}
}

const ORIGIN = 'https://example.com'

/**
 * Sellable avatar items seeded into the catalog — more than a GENERIC row holds, so the row's
 * LIMIT and its randomness are both exercised rather than trivially satisfied.
 */
const CATALOG_SEEDED = 120

/**
 * Where the numbered seeds' ids start. A real load numbers a listed row by its store
 * `PurchasableItemId` — a few thousand at most — so these are shaped like store ids, and only
 * the ranges below need to stay clear of each other.
 */
const CATALOG_SEED_ID = 10_000

/** The row size the worker serves — see `GENERIC_ROW_SIZE`. */
const GENERIC_ROW_SIZE = 50

/** A rarity -1 row: in the catalog, absent from the storefront, never offered by a row. */
const CATALOG_UNSELLABLE_ID = 90_001

/**
 * Named avatar items for the category rows, which filter on the NAME. One or two per category
 * plus a pair that must NOT match, so a rule that took everything fails rather than passes.
 */
const NAMED_SEEDS = [
	'Wizard Hat (Blue)',
	'Top Hat',
	'Artist Shirt (Gray)',
	'Captain Jacket (Blue)',
	'Royal Dress (Blue)',
	'Vampire Hunter Gloves (Red)',
	'Zombie Hands',
	'Karate Wrist Wrap',
	'Angled Bob Hair',
	'Wizard Beard',
	'Curly Mustache',
	'Treasure Hunter Belt (Brown)',
	'Round Earrings',
	'Hearing Aids (BTE Earmold - Red)',
	'Carnival Clown Shoes',
	'Pink Pop Idol Sneakers',
	'Flower Sandals',
	'Destiny Hunter Boots',
	'Barista Pants',
	'Silly Shorts (Donut Dreams)',
	'Archer Quiver (Green)',
	'Plush Bunny Backpack',
	'Backsword (Wolf Steel)',
	// In BOTH `waistitems` and `shoulderitems` — the categories are not mutually exclusive, and
	// nothing stops an item appearing in two rows.
	'Samurai Belt Sword (Jade)',
	// Matches none of the rules — the control. Renamed from "Ordinary Boots" when `footwearitems`
	// arrived and took it: a control has to be checked against every rule, not just the ones that
	// existed when it was written.
	'Plain Trousers',
	'Ordinary Socks',
] as const

/** Where the named seeds' ids start — clear of the numbered avatar items above. */
const CATALOG_NAMED_ID = 80_001

/**
 * Whether an id is one of the seeded AVATAR ITEMS — the bulk numbered ones or the named ones.
 * The unfiltered store rows draw from both, so a row asserting "avatar items only" has to
 * accept either range while still rejecting the unsellable row and every skin.
 */
const isSeededAvatarItem = (n: number): boolean =>
	(n >= CATALOG_SEED_ID && n < CATALOG_SEED_ID + CATALOG_SEEDED) ||
	(n >= CATALOG_NAMED_ID && n < CATALOG_NAMED_ID + NAMED_SEEDS.length)

/** Where the seeded skins' ids start — clear of the avatar items above. */
const CATALOG_SKIN_ID = 90_002

/** Seeded skins: more than a row holds, so its LIMIT and randomness are both exercised. */
const CATALOG_SKINS_SEEDED = 70

/**
 * First-party custom avatar items the GENERIC rows draw, as `[name, OutfitType]`. There are more
 * eligible items than a row holds overall, while the tops category has exactly 49 shirts and
 * one team jersey so its category assertion is deterministic; other slots fill the rest.
 */
const CUSTOM_ITEM_SEEDS: Array<[name: string, outfitType: number]> = [
	...Array.from({ length: 49 }, (_, i): [string, number] => [`Seeded Shirt ${i}`, 101]),
	['Top Hat', 0],
	['Angled Bob Hair', 2],
	['Round Earrings', 3],
	['3D Glasses', 10],
	['Wizard Beard', 20],
	['Archer Quiver', 100],
	['Treasure Hunter Belt', 102],
	['Bow Tie', 103],
	['Team Jersey', 104],
	['Karate Wrist Wrap', 200],
	['Barista Pants', 300],
	['Flower Sandals', 301],
]

/**
 * Custom avatar items a store row must NEVER offer, each missing exactly one thing the draw
 * requires. All are shirts, so the unfiltered and `topsitems` draws would take them otherwise.
 */
const CUSTOM_ITEM_EXCLUDED = {
	/** `Accessibility` 0 — a draft, which the bag refuses to sell. */
	draft: 'dddddddd-0000-4000-8000-000000000001',
	/** `Price` 0 — would sell for nothing. */
	free: 'dddddddd-0000-4000-8000-000000000002',
	/** Made by a player, not the Coach: not stock. */
	playerMade: 'dddddddd-0000-4000-8000-000000000003',
	/** A Roomie's slot (500): not something a player wears. Excluded from the unfiltered draw. */
	roomie: 'dddddddd-0000-4000-8000-000000000004',
} as const

/** The GUID a seeded custom avatar item gets, by its index in {@link CUSTOM_ITEM_SEEDS}. */
const customItemId = (i: number): string => `cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}`

beforeAll(async () => {
	// Seed the shared JWT signing key into the local Secrets Store so .get() resolves.
	await adminSecretsStore(env.JWT_SECRET).create('test-signing-key')

	// The shared room schema (owned by the `rooms` worker) plus a few public rooms — the
	// live rows rank these. Presence is what makes a room "hot", so its table is here too.
	for (const stmt of ROOM_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of SUBROOM_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (const stmt of PRESENCE_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	// The player-owned curated lists, which this worker owns.
	for (const stmt of CURATED_LIST_SCHEMA_DDL) await env.DB.prepare(stmt).run()

	// The item catalog (owned by `econ`, on this same database), which the GENERIC rows draw
	// from. Seeded with more rows than a row can hold so the LIMIT and the randomness are both
	// exercised, and with one unsellable row the draw must never offer.
	for (const stmt of CATALOG_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	for (let i = 0; i < CATALOG_SEEDED; i++) {
		await env.DB.prepare(
			`INSERT INTO catalog (item_key, catalog_id, kind, friendly_name, rarity, platform_mask)
			 VALUES (?1, ?2, 'avatar_item', ?3, 0, -1)`
		)
			.bind(`seed-desc-${i},,,`, CATALOG_SEED_ID + i, `Seeded Item ${i}`)
			.run()
	}
	// Named items for the category rows, which filter on the NAME for want of anything better.
	// Deliberately mixed-case and mid-word, so a rule that only matched whole lowercase words
	// would miss them.
	for (const [i, name] of NAMED_SEEDS.entries()) {
		await env.DB.prepare(
			`INSERT INTO catalog (item_key, catalog_id, kind, friendly_name, rarity, platform_mask)
			 VALUES (?1, ?2, 'avatar_item', ?3, 0, -1)`
		)
			.bind(`seed-named-${i},,,`, CATALOG_NAMED_ID + i, name)
			.run()
	}
	// Rarity -1 is the developer tier: it is in the catalog and NOT in the storefront, so a row
	// offering it would hand the client an id no storefront sells.
	await env.DB.prepare(
		`INSERT INTO catalog (item_key, catalog_id, kind, friendly_name, rarity, platform_mask)
		 VALUES ('seed-unsellable,,,', ?1, 'avatar_item', 'Developer Item', -1, -1)`
	)
		.bind(CATALOG_UNSELLABLE_ID)
		.run()
	// Skins. They are in the catalog but are NOT avatar items, so an avatar-item row must never
	// offer one — and `skinsitems` must offer nothing else. More than a row holds, so its LIMIT
	// and randomness are exercised the same way the avatar-item rows are.
	for (let i = 0; i < CATALOG_SKINS_SEEDED; i++) {
		await env.DB.prepare(
			`INSERT INTO catalog (item_key, catalog_id, kind, friendly_name, rarity, platform_mask, prefab_name)
			 VALUES (?1, ?2, 'skin', ?3, 0, -1, '[MakerPen]')`
		)
			.bind(`seed-skin-guid-${i}`, CATALOG_SKIN_ID + i, `Seeded Skin ${i}`)
			.run()
	}

	// Custom avatar items (owned by `api`, on this same database), which the GENERIC store rows
	// draw. A row is the record as JSON; only the fields the draw filters on matter here.
	for (const stmt of CUSTOM_AVATAR_ITEM_SCHEMA_DDL) await env.DB.prepare(stmt).run()
	const seedCustomItem = async (
		id: string,
		name: string,
		outfitType: number,
		{ creator = 1, accessibility = 1, price = 3000 } = {}
	) => {
		const record = {
			CustomAvatarItemId: id,
			CreatorAccountId: creator,
			Name: name,
			Accessibility: accessibility,
			OutfitType: outfitType,
			Price: price,
		}
		await env.DB.prepare('INSERT INTO custom_avatar_item (data) VALUES (?1)')
			.bind(JSON.stringify(record))
			.run()
	}
	for (const [i, [name, outfitType]] of CUSTOM_ITEM_SEEDS.entries()) {
		await seedCustomItem(customItemId(i), name, outfitType)
	}
	await seedCustomItem(CUSTOM_ITEM_EXCLUDED.draft, 'Draft Shirt', 101, { accessibility: 0 })
	await seedCustomItem(CUSTOM_ITEM_EXCLUDED.free, 'Free Shirt', 101, { price: 0 })
	await seedCustomItem(CUSTOM_ITEM_EXCLUDED.playerMade, 'Player Shirt', 101, { creator: 5 })
	await seedCustomItem(CUSTOM_ITEM_EXCLUDED.roomie, "Roomie's Cape", 501)
	// Players' items the Community row must leave out: a custom shirt, a room badge, a draft and
	// an unpriced one. (`playerMade`, above, is what it should serve.)
	for (const [i, [name, slot, over]] of (
		[
			['Player Tee', 105, {}],
			['Player Badge', 1000, {}],
			['Player Draft', 0, { accessibility: 0 }],
			['Player Freebie', 0, { price: 0 }],
		] as const
	).entries()) {
		await seedCustomItem(customItemId(900 + i), name, slot, { creator: 5, ...over })
	}

	// Creation order and publish order are deliberately near-REVERSES of each other, so the
	// `new` row and the `recentlyupdated` row can't both be passing on the same ordering.
	//
	//   room  created     published    →  new order: 7, 4, 8, 3
	//      3  2026-01-01  2026-06-01      recentlyupdated: 3, 4, 8, 7
	//      8  2026-01-15  2026-04-01
	//      4  2026-02-01  2026-05-01
	//      7  2026-03-01  never
	for (const room of [
		// Account 1 is the Coach — its rooms are this server's stock ones, which the discovery
		// rows leave out.
		//
		// Tags fill the CATEGORY rows. Room 2 carries `quest` on purpose: every quest-tagged
		// room this server ships with is the Coach's, so a category row that dropped them
		// would be permanently empty.
		{
			RoomId: 2,
			Name: 'RecCenter',
			CreatorAccountId: 1,
			CreatedAt: '2026-04-01T00:00:00Z',
			Tags: [
				{ Tag: 'rro', Type: 2 },
				{ Tag: 'Quest', Type: 0 },
			],
		},
		{
			RoomId: 3,
			Name: 'DodgeBall',
			CreatorAccountId: 500,
			CreatedAt: '2026-01-01T00:00:00Z',
			Tags: [{ Tag: 'quest', Type: 0 }],
		},
		{
			RoomId: 4,
			Name: 'Quietly',
			CreatorAccountId: 501,
			CreatedAt: '2026-02-01T00:00:00Z',
			Tags: [
				{ Tag: 'pvp', Type: 0 },
				{ Tag: 'horror', Type: 0 },
			],
		},
		// Never published a save, so `recentlyupdated` falls back to its creation time — which
		// is the newest of the lot, so it leads `new` and trails `recentlyupdated`.
		{ RoomId: 7, Name: 'FreshRoom', CreatorAccountId: 503, CreatedAt: '2026-03-01T00:00:00Z' },
		{ RoomId: 8, Name: 'Staged', CreatorAccountId: 504, CreatedAt: '2026-01-15T00:00:00Z' },
	]) {
		await seedRoomWithSubRooms(env.DB, {
			...room,
			Accessibility: 1,
			IsDorm: false,
			SubRooms: [],
		} as Record<string, unknown>)
	}
	// Non-public, a dorm, and a public room OPTED OUT of lists: none belongs in a discovery
	// row. Room 9 is built to lead every row it is wrongly let into — newest of all, tagged
	// `quest`, and (in the hot test) occupied — so a feed that forgets `ExcludeFromLists`
	// fails loudly rather than by luck of ordering.
	for (const room of [
		{ RoomId: 5, Name: 'SecretRoom', CreatorAccountId: 500, Accessibility: 0, IsDorm: false },
		{ RoomId: 6, Name: '@Dorm', CreatorAccountId: 502, Accessibility: 1, IsDorm: true },
		{
			RoomId: 9,
			Name: 'OptedOut',
			CreatorAccountId: 505,
			Accessibility: 1,
			IsDorm: false,
			ExcludeFromLists: true,
			CreatedAt: '2026-04-01T00:00:00Z',
			Tags: [{ Tag: 'quest', Type: 0 }],
		},
	]) {
		await seedRoomWithSubRooms(env.DB, { ...room, SubRooms: [] } as Record<string, unknown>)
	}

	// What a room's "last updated" reads from: the save its subroom currently PUBLISHES.
	await publishSave(3, '2026-06-01T00:00:00Z')
	await publishSave(4, '2026-05-01T00:00:00Z')
	await publishSave(8, '2026-04-01T00:00:00Z')
	// …and a STAGED save far in the future on room 8, which must not move it. Nothing anyone
	// else can load has changed, so a row about updates must not float it to the top.
	await stageSave(8, '2026-12-01T00:00:00Z')
})

/**
 * Give a room a subroom whose published save was created at `createdAt`. Written straight
 * to the shared tables rather than through the `rooms` worker's save route, which this
 * worker has no way to call.
 */
async function publishSave(roomId: number, createdAt: string): Promise<void> {
	await env.DB.prepare('INSERT INTO subroom (sub_room_id, room_id, data) VALUES (?1, ?1, ?2)')
		.bind(roomId, JSON.stringify({ SubRoomId: roomId, RoomId: roomId, Name: 'Home' }))
		.run()
	const id = await insertSave(roomId, createdAt)
	await env.DB.prepare('UPDATE subroom SET current_save_id = ?2 WHERE sub_room_id = ?1')
		.bind(roomId, id)
		.run()
}

/** Attach an UNPUBLISHED save to a subroom that already exists. */
async function stageSave(subRoomId: number, createdAt: string): Promise<void> {
	const id = await insertSave(subRoomId, createdAt)
	await env.DB.prepare('UPDATE subroom SET staged_save_id = ?2 WHERE sub_room_id = ?1')
		.bind(subRoomId, id)
		.run()
}

/** Append a save row and return its (globally unique) id. */
async function insertSave(subRoomId: number, createdAt: string): Promise<number> {
	const row = await env.DB.prepare(
		'INSERT INTO subroom_save (sub_room_id, data) VALUES (?1, ?2) RETURNING sub_room_data_save_id'
	)
		.bind(
			subRoomId,
			JSON.stringify({ SubRoomId: subRoomId, DataBlob: 'scene', CreatedAt: createdAt })
		)
		.first<{ sub_room_data_save_id: number }>()
	return row!.sub_room_data_save_id
}

/** Put a player in a room, the way the `match` heartbeat would — this is what ranks it. */
async function putInRoom(accountId: number, roomId: number): Promise<void> {
	const now = Math.floor(Date.now() / 1000)
	await env.DB.prepare('INSERT OR REPLACE INTO presence (data) VALUES (?1)')
		.bind(
			JSON.stringify({
				accountId,
				roomInstance: { roomInstanceId: 1000000 + roomId, roomId, subRoomId: roomId },
				expiresAt: now + 900,
			})
		)
		.run()
}

// Mint a token the way the `auth` worker does, signing with the shared test key seeded
// into the JWT_SECRET store.
const TEST_SECRET = 'test-signing-key'

function b64url(input: ArrayBuffer | string): string {
	const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function bearer(sub = '42'): Promise<Record<string, string>> {
	const now = Math.floor(Date.now() / 1000)
	const signingInput = `${b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64url(
		JSON.stringify({ sub, exp: now + 3600 })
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

it('response with hello world', async () => {
	const res = await SELF.fetch(ORIGIN)
	expect(res.status).toBe(200)
	expect(await res.text()).toMatchInlineSnapshot(`"hello, world!"`)
})

it('serves the canned curated-list bulk lookup', async () => {
	const res = await SELF.fetch(`${ORIGIN}/curatedlists/bulk?id=17859340`)
	expect(res.status).toBe(200)
	expect(await res.json()).toEqual([
		{
			ListId: 17859340,
			CreatorAccountId: 1,
			Name: 'My List',
			Description: null,
			ImageName: '',
			Type: 1,
			ItemIds: ['123', '456'],
			CreatedAt: '2025-07-18T00:00:00Z',
		},
	])
})

it('serves one curated list object, not a collection', async () => {
	// The client reads a single list off this endpoint — a bare object, not an array.
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=1&type=7&name=Discovery.PageSource.PlayExplore`
	)
	expect(res.status).toBe(200)
	expect(res.headers.get('content-type')).toContain('application/json')

	const body = await res.text()
	// The reference's list ids are 64-bit: they must reach the client as an unquoted number
	// with every digit intact, which parsing them here would round away (…307326 → …307300).
	expect(body).toContain('"ListId":624765592684307326')

	// Compared without the id: a literal here would round the same way the parse does, so
	// the digits are checked on the raw body above and everything else on the object.
	const { ListId: _id, ...rest } = JSON.parse(body) as Record<string, unknown>
	expect(rest).toEqual({
		CreatorAccountId: 1,
		Name: 'Discovery.PageSource.PlayExplore',
		Description: null,
		ImageName: 'DefaultRoomImage.jpg',
		Type: 7,
		ItemIds: [
			'Rooms_New_PlayHighlight_TabsTest_Explore',
			'RoomCategories_MoodPlaylists_FeelingLucky',
			'Rooms_RecentlyUpdated_TabsTest_Explore',
			'Rooms_Battle_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
			'Rooms_Quests_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
			'Rooms_Roleplay_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
			'Rooms_Horror_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
			'Rooms_Hangout_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
			'Rooms_Casual_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
			'Rooms_Explore_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
		],
		Accessibility: 1,
		CreatedAt: '2025-04-23T18:27:03.2643786Z',
	})
})

it('serves every capture in static/curated-lists.json by name', async () => {
	// Driven by the file itself, so a capture added to it is a capture this covers: each
	// entry must be reachable by the three keys the client asks with, and come back as
	// itself. The ids the client caches against have to be unique and reach it with their
	// digits intact.
	expect(curatedLists.length).toBeGreaterThan(0)
	const seen = new Set<string>()
	for (const capture of curatedLists) {
		const res = await SELF.fetch(
			`${ORIGIN}/curatedlists?creatorAccountId=${capture.CreatorAccountId}` +
				`&type=${capture.Type}&name=${capture.Name}`
		)
		expect(res.status).toBe(200)
		const body = await res.text()
		// Never a quoted id: the client's field is a number.
		expect(body).toMatch(/"ListId":\d+,/)
		const { ListId: _id, ...rest } = JSON.parse(body) as Record<string, unknown>
		const { ListId: _captured, ...expected } = capture as Record<string, unknown>
		expect(rest).toEqual(expected)
		expect((capture.ItemIds as string[]).length).toBeGreaterThan(0)
		const id = /"ListId":(\d+),/.exec(body)?.[1]
		expect(id).toBe(capture.ListId)
		expect(seen.has(id!)).toBe(false)
		seen.add(id!)
	}
})

it('serves the RoomGenreTags capture with its tag names', async () => {
	// Genre NAMES, not room or section ids — and the one capture with a null `ImageName`,
	// since the client draws no tile for it. Served under type 5, where the other captures
	// are type 7.
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=1&type=5&name=RoomGenreTags`
	)
	expect(res.status).toBe(200)
	const body = await res.text()
	expect(body).toContain('"ListId":1')
	expect(JSON.parse(body)).toEqual({
		ListId: 1,
		CreatorAccountId: 1,
		Name: 'RoomGenreTags',
		Description: '',
		ImageName: null,
		Type: 5,
		ItemIds: ['quest', 'battle', 'roleplay', 'horror', 'hangout', 'casual', 'explore'],
		CreatedAt: '2026-01-01T00:00:00Z',
	})
})

it('matches the name case-insensitively and prefers it over the type', async () => {
	const canonical = await (
		await SELF.fetch(
			`${ORIGIN}/curatedlists?creatorAccountId=1&type=7&name=Discovery.PageSource.PlayLibrary`
		)
	).text()
	expect(canonical).toContain('"ListId":5321092632685904804')
	expect(JSON.parse(canonical)).toMatchObject({ Name: 'Discovery.PageSource.PlayLibrary', Type: 7 })

	// Casing reaching us is the client's, not ours.
	const lower = await SELF.fetch(`${ORIGIN}/curatedlists?name=discovery.pagesource.playlibrary`)
	expect(await lower.text()).toBe(canonical)

	// Every capture shares type 7, so the name is what tells them apart — a request naming
	// Library must never come back with Explore's rows, and the type alone answers with the
	// page default (the first list in the array).
	const explore = await SELF.fetch(`${ORIGIN}/curatedlists?type=7`)
	expect(((await explore.json()) as { Name: string }).Name).toBe('Discovery.PageSource.PlayExplore')
})

it('answers an empty placeholder list for a name it has nothing under', async () => {
	// A name nothing matches is a list that does not exist — but the answer still has to BE a
	// list: the client breaks on a bare `{}`, and broke differently on the 404 this sent before
	// that. So it gets a well-formed list echoing what was asked for, with nothing in it. Empty
	// `ItemIds` is what keeps it from reading as content, the way an unrelated capture did when
	// this endpoint used to fall back to one.
	//
	// `17859340` is the store Featured page's own lookup (by the reference's numeric list id)
	// and gets the same answer: nothing here is called that.
	for (const [query, name, type] of [
		['?creatorAccountId=1&type=5&name=Internal_Medieval_Items', 'Internal_Medieval_Items', 5],
		['?creatorAccountId=1&type=4&name=17859340', '17859340', 4],
		['?type=99&name=Nope', 'Nope', 99],
		['?type=7&name=Discovery.PageSource.NotAPage', 'Discovery.PageSource.NotAPage', 7],
	] as Array<[string, string, number]>) {
		const res = await SELF.fetch(`${ORIGIN}/curatedlists${query}`)
		expect(res.status, query).toBe(200)
		expect(await res.json(), query).toEqual({
			ListId: 1,
			CreatorAccountId: query.includes('creatorAccountId=1') ? 1 : 0,
			// The NAME and TYPE asked for are echoed: the client is looking at the list it
			// requested, not a stand-in labelled something else.
			Name: name,
			Description: null,
			ImageName: 'DefaultListImage.jpg',
			Type: type,
			ItemIds: [],
			Accessibility: 0,
			CreatedAt: '2026-08-24T18:44:52.438Z',
		})
	}

	// `ListId` is a NUMBER on the wire, not a string — the client's parser wants one, which is
	// why every id in the curated-list code is carried as a string and serialized by hand.
	const raw = await (
		await SELF.fetch(`${ORIGIN}/curatedlists?creatorAccountId=1&type=5&name=Nothing`)
	).text()
	expect(raw).toContain('"ListId":1')
	expect(raw).not.toContain('"ListId":"1"')

	// Naming NO list is not a miss — it asks for the page default, and only the type says
	// which page.
	const byType = await SELF.fetch(`${ORIGIN}/curatedlists?creatorAccountId=1&type=7`)
	expect(byType.status).toBe(200)
	expect(((await byType.json()) as { Name: string }).Name).toBe('Discovery.PageSource.PlayExplore')

	// Without a type there is no page either, so those fall through to the placeholder like any
	// other miss rather than erroring.
	for (const query of ['?creatorAccountId=7&type=&name=', '']) {
		const res = await SELF.fetch(`${ORIGIN}/curatedlists${query}`)
		expect(res.status, query).toBe(200)
		const list = (await res.json()) as { Name: string; ItemIds: string[]; Type: number }
		expect(list.Name, query).toBe('')
		expect(list.ItemIds, query).toEqual([])
		expect(list.Type, query).toBe(0)
	}
})

/**
 * Store a player's own list and its items, the way the (not yet written) save-for-later
 * mutation would. Returns the id it was stored under.
 */
async function seedPlayerList(
	list: {
		creatorAccountId: number
		type: number
		name: string
		description?: string | null
		imageName?: string
		accessibility?: number
		createdAt?: string
	},
	itemIds: string[]
): Promise<number> {
	const row = await env.DB.prepare(
		`INSERT INTO list (creator_account_id, list_type, list_name, list_description,
		                   image_name, accessibility, created_at)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
		 RETURNING list_id`
	)
		.bind(
			list.creatorAccountId,
			list.type,
			list.name,
			list.description ?? null,
			list.imageName ?? 'DefaultRoomImage.jpg',
			list.accessibility ?? 1,
			list.createdAt ?? '2025-04-23T18:27:03.2643786Z'
		)
		.first<{ list_id: number }>()
	const listId = row!.list_id
	for (const itemId of itemIds) {
		await env.DB.prepare('INSERT INTO list_item (list_id, item_id) VALUES (?1, ?2)')
			.bind(listId, itemId)
			.run()
	}
	return listId
}

it('serves a player’s own __SavedForLater_Rooms list out of D1', async () => {
	const listId = await seedPlayerList(
		{
			creatorAccountId: 205,
			type: 1,
			name: '__SavedForLater_Rooms',
			description: 'Something',
		},
		['3', '4', '8']
	)

	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=205&type=1&name=__SavedForLater_Rooms`
	)
	expect(res.status).toBe(200)
	const body = await res.text()
	// A stored id reaches the client the same way a captured one does: unquoted.
	expect(body).toContain(`"ListId":${listId},`)

	const { ListId: _id, ...rest } = JSON.parse(body) as Record<string, unknown>
	expect(rest).toEqual({
		CreatorAccountId: 205,
		Name: '__SavedForLater_Rooms',
		Description: 'Something',
		ImageName: 'DefaultRoomImage.jpg',
		// The ListEntityType: 1 = Rooms, so the ItemIds are room ids the client resolves
		// against the rooms worker. ItemIds are STRINGS even here, as in every capture.
		Type: 1,
		ItemIds: ['3', '4', '8'],
		Accessibility: 1,
		CreatedAt: '2025-04-23T18:27:03.2643786Z',
	})
})

it('serves a player list in the order its items were added', async () => {
	await seedPlayerList({ creatorAccountId: 206, type: 1, name: '__SavedForLater_Rooms' }, [
		'8',
		'2',
		'7',
	])
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=206&type=1&name=__SavedForLater_Rooms`
	)
	// Insertion order, not sorted and not the row order D1 happens to return: the ItemIds
	// array IS the display order of the carousel.
	expect(((await res.json()) as { ItemIds: string[] }).ItemIds).toEqual(['8', '2', '7'])
})

it('keeps one player’s list out of another’s, and one list type out of another', async () => {
	await seedPlayerList({ creatorAccountId: 207, type: 1, name: '__SavedForLater_Rooms' }, ['3'])

	// The same name for a different player is a different list — and player 208 has none, so
	// theirs comes back EMPTY rather than 207's.
	const other = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=208&type=1&name=__SavedForLater_Rooms`
	)
	expect((await other.json()) as unknown).toMatchObject({
		CreatorAccountId: 208,
		Name: '__SavedForLater_Rooms',
		ItemIds: [],
	})

	// Same owner and name, different entity type: also a different list. The type says what
	// the ids ARE, so serving room ids to a request for items would resolve them against the
	// wrong service.
	const wrongType = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=207&type=4&name=__SavedForLater_Rooms`
	)
	expect(((await wrongType.json()) as { ItemIds: string[] }).ItemIds).toEqual([])
})

it('matches a player list’s name case-insensitively', async () => {
	await seedPlayerList({ creatorAccountId: 209, type: 1, name: '__SavedForLater_Rooms' }, ['4'])
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=209&type=1&name=__savedforlater_rooms`
	)
	expect(((await res.json()) as { ItemIds: string[] }).ItemIds).toEqual(['4'])
})

it('answers an unowned reserved list EMPTY rather than with the default page', async () => {
	// The bug this replaces: nothing is captured under `__SavedForLater_Rooms` and nothing
	// is captured under type 1 either, so the fallback chain used to end at the default list
	// — and a player who had saved nothing got the Play/Explore rows under a "Saved for
	// Later" heading. A reserved name stops before that fallback.
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=999&type=1&name=__SavedForLater_Rooms`
	)
	expect(res.status).toBe(200)
	const list = (await res.json()) as { Name: string; ItemIds: string[]; ImageName: string }
	expect(list.Name).toBe('__SavedForLater_Rooms')
	expect(list.ItemIds).toEqual([])
	// Still a well-formed list: the client parses ImageName into a non-nullable string.
	expect(typeof list.ImageName).toBe('string')
})

it('keeps the placeholder and the reserved empty list distinct', async () => {
	// Both are "a list with nothing in it", and they are NOT the same answer. Every field they
	// differ in was arrived at against the live client, so they must not be merged on the
	// grounds that they look alike.
	//
	// A reserved name is a REAL list the player simply has not saved into yet.
	const reserved = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=99&type=1&name=__SavedForLater_Rooms`
	)
	expect(reserved.status).toBe(200)
	expect(await reserved.json()).toMatchObject({
		ListId: 0,
		CreatorAccountId: 99,
		Name: '__SavedForLater_Rooms',
		ItemIds: [],
		Accessibility: 1,
		ImageName: 'DefaultRoomImage.jpg',
	})

	// A name nobody reserved and this server has nothing under is not a list at all, and its
	// stand-in says so: a different id, accessibility and image.
	const missing = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=99&type=1&name=NotReserved`
	)
	expect(missing.status).toBe(200)
	expect(await missing.json()).toMatchObject({
		ListId: 1,
		CreatorAccountId: 99,
		Name: 'NotReserved',
		ItemIds: [],
		Accessibility: 0,
		ImageName: 'DefaultListImage.jpg',
	})
})

it('prefers a player’s stored list over a capture of the same name', async () => {
	// The captures are this server's fixtures; a stored list is a player's own data, so D1
	// is asked first.
	await seedPlayerList(
		{ creatorAccountId: 210, type: 7, name: 'Discovery.PageSource.PlayExplore' },
		['Rooms_MostPopular']
	)
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=210&type=7&name=Discovery.PageSource.PlayExplore`
	)
	expect(((await res.json()) as { ItemIds: string[] }).ItemIds).toEqual(['Rooms_MostPopular'])

	// …and the capture still answers for the account that owns it.
	const captured = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=1&type=7&name=Discovery.PageSource.PlayExplore`
	)
	expect(((await captured.json()) as { ItemIds: string[] }).ItemIds.length).toBe(10)
})

/** The client's save-for-later call: PUT the item into the named list, body-encoded. */
async function saveForLater(
	name: string,
	itemId: string,
	headers: Record<string, string>,
	body = 'accessibility=0&type=1'
) {
	return SELF.fetch(`${ORIGIN}/curatedlists/${name}/items/${itemId}/createlistifneeded`, {
		method: 'PUT',
		headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
		body,
	})
}

/** Read a player's list back the way the client does. */
async function readList(accountId: number, type = 1, name = '__SavedForLater_Rooms') {
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists?creatorAccountId=${accountId}&type=${type}&name=${name}`
	)
	expect(res.status).toBe(200)
	return (await res.json()) as {
		CreatorAccountId: number
		Name: string
		Type: number
		ItemIds: string[]
		Accessibility: number
		ImageName: string
	}
}

it('creates the list and adds the item on PUT …/createlistifneeded', async () => {
	const res = await saveForLater('__SavedForLater_Rooms', '953', await bearer('300'))
	expect(res.status).toBe(200)

	// Answers the list as it now stands — the row the client re-renders is the one this call
	// changed — with the id unquoted, as every read of a list serves it.
	const body = await res.text()
	expect(body).toMatch(/"ListId":\d+,/)
	// Wrapped in the write envelope, around the SAVE's projection: every key the read serves
	// EXCEPT `Accessibility`, in the read's order. Compared exactly, not loosely, because the
	// missing key is the point.
	const { Value, ...envelope } = JSON.parse(body) as { Value: Record<string, unknown> }
	expect(envelope).toEqual({ Success: true, Error: null, error_id: null })
	const { ListId: _id, ...rest } = Value
	expect(rest).toEqual({
		CreatorAccountId: 300,
		Name: '__SavedForLater_Rooms',
		Description: null,
		ImageName: 'DefaultRoomImage.jpg',
		Type: 1,
		ItemIds: ['953'],
		CreatedAt: expect.any(String),
	})
	expect(Object.keys(rest)).not.toContain('Accessibility')

	// …and the client's own read finds it under the same three keys — and DOES carry the
	// accessibility the save stored but did not echo.
	expect(await readList(300)).toMatchObject({ ItemIds: ['953'], Accessibility: 0 })
})

it('appends to the list it already created rather than making a second one', async () => {
	const headers = await bearer('301')
	const first = await (await saveForLater('__SavedForLater_Rooms', '953', headers)).text()
	const second = await (await saveForLater('__SavedForLater_Rooms', '641', headers)).text()

	// Same list id both times: the name is the list's identity, so the second save must find
	// the first list rather than create a rival the read can never resolve.
	const idOf = (b: string) => /"ListId":(\d+),/.exec(b)?.[1]
	expect(idOf(second)).toBe(idOf(first))
	expect(await readList(301)).toMatchObject({ ItemIds: ['953', '641'] })
})

it('is idempotent — saving the same room twice shows it once', async () => {
	const headers = await bearer('302')
	await saveForLater('__SavedForLater_Rooms', '953', headers)
	await saveForLater('__SavedForLater_Rooms', '641', headers)
	const again = await saveForLater('__SavedForLater_Rooms', '953', headers)
	expect(again.status).toBe(200)

	// Kept in the position it was FIRST saved into, not moved to the end.
	expect(await readList(302)).toMatchObject({ ItemIds: ['953', '641'] })
})

it('owns the list by the TOKEN, not by anything the caller can name', async () => {
	await saveForLater('__SavedForLater_Rooms', '953', await bearer('303'))
	await saveForLater('__SavedForLater_Rooms', '641', await bearer('304'))

	// Two players, two lists — neither can reach the other's, and the route takes no
	// creatorAccountId at all, so there is nothing to write into someone else's list with.
	expect((await readList(303)).ItemIds).toEqual(['953'])
	expect((await readList(304)).ItemIds).toEqual(['641'])
})

it('refuses an unauthenticated save', async () => {
	const res = await saveForLater('__SavedForLater_Rooms', '953', {})
	expect(res.status).toBe(401)
})

it('creates the list under the type the body names', async () => {
	// `type` is part of a list's identity, so a body naming 4 must not land in the type-1
	// list the client reads back — and must be findable under 4.
	await saveForLater('__SavedForLater_Items', '77', await bearer('305'), 'accessibility=0&type=4')
	expect((await readList(305, 4, '__SavedForLater_Items')).ItemIds).toEqual(['77'])
	expect((await readList(305, 1, '__SavedForLater_Items')).ItemIds).toEqual([])
})

it('defaults a bodiless save to a private room list', async () => {
	// A body that never arrives (or fails to parse) must not strand the list under a type the
	// client's own read can't find.
	const res = await SELF.fetch(
		`${ORIGIN}/curatedlists/__SavedForLater_Rooms/items/953/createlistifneeded`,
		{ method: 'PUT', headers: await bearer('306') }
	)
	expect(res.status).toBe(200)
	expect(await readList(306)).toMatchObject({ Type: 1, Accessibility: 0, ItemIds: ['953'] })
})

it('leaves an existing list’s accessibility alone on a later save', async () => {
	const headers = await bearer('307')
	await saveForLater('__SavedForLater_Rooms', '953', headers, 'accessibility=1&type=1')
	expect((await readList(307)).Accessibility).toBe(1)

	// The client sends accessibility on every add, but this call is "add an item", not
	// "change who can see the list" — one stray add must not flip a list the player made public.
	await saveForLater('__SavedForLater_Rooms', '641', headers, 'accessibility=0&type=1')
	expect(await readList(307)).toMatchObject({ Accessibility: 1, ItemIds: ['953', '641'] })
})

it('serves a discovery row from /algorithmiclists', async () => {
	const res = await SELF.fetch(
		`${ORIGIN}/algorithmiclists/Rooms_Battle_AlgoEndpoint_PlayHighlight_TabsTest_Explore?type=1`
	)
	expect(res.status).toBe(200)
	// `Type` is echoed from the query — it says what the ids ARE (1 = rooms), so the client
	// resolves them against the right service. Nothing ranks this row, so it answers 200 with
	// NO entities: the client hides an empty carousel, where a 404 would show it as one that
	// failed to load.
	expect(await res.json()).toEqual({ Type: 1, Entities: [] })
})

/** A GENERIC (type=5) row's ids, checking the envelope every such row shares. */
async function readGenericRow(slug: string): Promise<string[]> {
	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${slug}?type=5`)
	expect(res.status, slug).toBe(200)
	const body = (await res.json()) as {
		Type: number
		Entities: Array<{ Id: string; Context: null }>
	}
	expect(body.Type, slug).toBe(5)
	// Bare object, no `{ success, error, value }` envelope — the client parses the list itself.
	expect(Object.keys(body).sort(), slug).toEqual(['Entities', 'Type'])
	expect(
		body.Entities.every((e) => e.Context === null),
		slug
	).toBe(true)
	return body.Entities.map((e) => e.Id)
}

/** A GENERIC row's ids with the `1.` prefix checked and stripped: the GUIDs it names. */
async function readGenericGuids(slug: string): Promise<string[]> {
	return (await readGenericRow(slug)).map((id) => {
		// `1.<guid>` — exactly one dot (a GUID has none), `1` for a custom avatar item.
		const parts = id.split('.')
		expect(parts, id).toHaveLength(2)
		expect(parts[0], id).toBe('1')
		expect(parts[1], id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
		return parts[1] as string
	})
}

it('fills a GENERIC (type=5) row with random first-party custom avatar items', async () => {
	// The store's `UnifiedAlgorithmicList` sections ask for their rows by `sourceMetadata` slug
	// and with `?type=5` (Generic). Nothing here RANKS store items, so the row is a random draw
	// from `custom_avatar_item` rather than a ranking or a hand-picked list pretending to be one.
	//
	// A Generic row's ids are `<prefix>.<id>` composites: the client splits each on `.` and
	// needs EXACTLY two halves, reading `0` as a purchasable item and `1` as a custom avatar
	// item. A bare GUID has no dot and is dropped.
	const guids = await readGenericGuids('summerpartycarousel')

	// Capped at the row size even though the table holds more, and full rather than a handful:
	// a row that quietly served three items would still pass a "not empty" check.
	expect(guids).toHaveLength(GENERIC_ROW_SIZE)

	// No duplicates: one draw must not offer the same item twice.
	expect(new Set(guids).size).toBe(guids.length)

	// Only what the store can SELL: none of the draft, the free item, the player's own shirt or
	// the Roomie's cape, each of which is otherwise a perfectly good row.
	const seeded = new Set(CUSTOM_ITEM_SEEDS.map((_, i) => customItemId(i)))
	expect(guids.every((g) => seeded.has(g))).toBe(true)
	for (const excluded of Object.values(CUSTOM_ITEM_EXCLUDED)) {
		expect(guids).not.toContain(excluded)
	}

	// Actually RANDOM, not a fixed slice: two reads of 50 from 61 rows agree only by a
	// vanishing coincidence, so identical draws mean the ORDER BY RANDOM() was lost.
	expect(await readGenericGuids('summerpartycarousel')).not.toEqual(guids)

	// Looked up folded, like every other row key. And Generic is answered by the TYPE, not the
	// slug — an unknown row, and a row with a live RANKING behind it, both answer store items
	// rather than bare room ids the client can't split.
	for (const slug of [
		'SummerPartyCarousel',
		'newitems',
		'Rooms_Battle_AlgoEndpoint_PlayHighlight_TabsTest_Explore',
		'HotList',
	]) {
		expect(await readGenericGuids(slug), slug).toHaveLength(GENERIC_ROW_SIZE)
	}
})

it('filters the GENERIC store category rows by OutfitType', async () => {
	// The `StoreCategories` sections. A custom avatar item records its slot, so each row is a
	// real category rather than a guess from the name — and no item lands in two rows.
	const names = async (slug: string): Promise<string[]> => {
		const guids = await readGenericGuids(slug)
		const rows = await env.DB.prepare(
			`SELECT json_extract(data, '$.Name') AS name FROM custom_avatar_item
			 WHERE custom_avatar_item_id IN (${guids.map(() => '?').join(', ')})`
		)
			.bind(...guids)
			.all<{ name: string }>()
		return rows.results.map((r) => r.name).sort()
	}

	expect(await names('headwearitems')).toEqual(['Top Hat'])
	expect(await names('hairitems')).toEqual(['Angled Bob Hair'])
	expect(await names('facialhairitems')).toEqual(['Wizard Beard'])
	expect(await names('accessoriesitems')).toEqual(['3D Glasses', 'Bow Tie', 'Round Earrings'])
	expect(await names('shoulderitems')).toEqual(['Archer Quiver'])
	expect(await names('waistitems')).toEqual(['Treasure Hunter Belt'])
	expect(await names('handsitems')).toEqual(['Karate Wrist Wrap'])
	expect(await names('bottomsitems')).toEqual(['Barista Pants'])
	expect(await names('footwearitems')).toEqual(['Flower Sandals'])
	// The Roomie's slots, which no other row offers, have a row of their own.
	expect(await names('roomieitems')).toEqual(["Roomie's Cape"])
	expect(await names('HeadwearItems')).toEqual(['Top Hat'])
	// Players' studio items, and none of the Coach's.
	expect(await names('communityitems')).toEqual(['Player Shirt'])
	// Its filter must match the partial index term for term, or every draw reads the table.
	const plan = await env.DB.prepare(
		`EXPLAIN QUERY PLAN SELECT custom_avatar_item_id FROM custom_avatar_item
		 WHERE creator_account_id <> 1 AND accessibility <> 0 AND price > 0
		 AND outfit_type <> 105 AND outfit_type <> 1000 ORDER BY RANDOM() LIMIT ?1`
	)
		.bind(GENERIC_ROW_SIZE)
		.all<{ detail: string }>()
	expect(plan.results.map((r) => r.detail).join('\n')).toContain('idx_custom_avatar_item_community')

	// Tops are shirts AND team jerseys, still under the row size and still without the draft,
	// free and player-made shirts.
	const tops = await names('topsitems')
	expect(tops).toContain('Team Jersey')
	expect(tops).toHaveLength(GENERIC_ROW_SIZE)
	expect(tops.every((n) => n === 'Team Jersey' || n.startsWith('Seeded Shirt'))).toBe(true)
})

it('fills a PURCHASABLE ITEMS (type=4) row with the same draw, but BARE ids', async () => {
	// The store's clothing row (`/algorithmiclists/clothingitems?type=4`). Same random draw from
	// the catalogue as the Generic row — nothing ranks store items here either — but the ids are
	// PLAIN. That difference is the whole distinction between the two types: a typed row's
	// `Type` is what tells the client which service to resolve its ids against, so its ids need
	// say nothing about themselves, where a Generic row can name things of more than one sort
	// and carries the sort inside each id.
	const read = async (slug: string): Promise<string[]> => {
		const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${slug}?type=4`)
		expect(res.status, slug).toBe(200)
		const body = (await res.json()) as {
			Type: number
			Entities: Array<{ Id: string; Context: null }>
		}
		expect(body.Type, slug).toBe(4)
		expect(Object.keys(body).sort(), slug).toEqual(['Entities', 'Type'])
		expect(
			body.Entities.every((e) => e.Context === null),
			slug
		).toBe(true)
		return body.Entities.map((e) => e.Id)
	}

	const ids = await read('clothingitems')
	expect(ids).toHaveLength(GENERIC_ROW_SIZE)

	// Bare integers — NO `0.` prefix. Serving `0.10000` here would have the client look up a
	// purchasable item literally called "0.10000".
	for (const id of ids) {
		expect(id, id).toMatch(/^\d+$/)
		expect(id, id).not.toContain('.')
	}

	// The same pool the Generic row draws from: catalog ids, so sellable avatar items only.
	const numbers = ids.map(Number)
	expect(new Set(numbers).size).toBe(numbers.length)
	expect(numbers).not.toContain(CATALOG_UNSELLABLE_ID)
	expect(numbers.some((n) => n >= CATALOG_SKIN_ID)).toBe(false)
	expect(numbers.every(isSeededAvatarItem)).toBe(true)

	// Random, and answered by the TYPE rather than the slug — like Generic.
	expect(await read('clothingitems')).not.toEqual(ids)
	for (const slug of ['ClothingItems', 'newitems', 'HotList', 'NoSuchRowAnywhere']) {
		const other = await read(slug)
		expect(other, slug).toHaveLength(GENERIC_ROW_SIZE)
		expect(
			other.every((id) => /^\d+$/.test(id)),
			slug
		).toBe(true)
	}

	// The two types stay distinct: asking the SAME slug as 5 gets `1.<guid>` custom avatar items.
	const genericIds = await readGenericRow('clothingitems')
	expect(genericIds.length).toBeGreaterThan(0)
	expect(genericIds.every((id) => id.startsWith('1.'))).toBe(true)
})

it('fills the skinsitems (type=4) row with equipment skins, not avatar items', async () => {
	// `/algorithmiclists/skinsitems?type=4` — the equipment row. Same type and same bare-id
	// shape as every other store row, so the SLUG is the only thing in the request saying it
	// wants something held rather than something worn.
	const read = async (slug: string): Promise<number[]> => {
		const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${slug}?type=4`)
		expect(res.status, slug).toBe(200)
		const body = (await res.json()) as {
			Type: number
			Entities: Array<{ Id: string; Context: null }>
		}
		expect(body.Type, slug).toBe(4)
		expect(
			body.Entities.every((e) => e.Context === null && /^\d+$/.test(e.Id)),
			slug
		).toBe(true)
		return body.Entities.map((e) => Number(e.Id))
	}

	const skins = await read('skinsitems')
	expect(skins).toHaveLength(GENERIC_ROW_SIZE)
	expect(new Set(skins).size).toBe(skins.length)

	// Skins ONLY. Every id is in the seeded skin range, and none is an avatar item — a row that
	// quietly mixed the two would still look plausible.
	expect(
		skins.every((n) => n >= CATALOG_SKIN_ID && n < CATALOG_SKIN_ID + CATALOG_SKINS_SEEDED)
	).toBe(true)
	expect(skins.some((n) => n < CATALOG_SKIN_ID)).toBe(false)

	// Still random, like the other store rows.
	expect(await read('skinsitems')).not.toEqual(skins)

	// Case-folded like every row key.
	const cased = await read('SkinsItems')
	expect(cased.every((n) => n >= CATALOG_SKIN_ID)).toBe(true)

	// And the slug is what decides: every OTHER type=4 row still draws avatar items, so this is
	// a row-specific answer rather than the type changing meaning.
	for (const slug of ['clothingitems', 'newitems', 'HotList', 'NoSuchRowAnywhere']) {
		const others = await read(slug)
		expect(others, slug).toHaveLength(GENERIC_ROW_SIZE)
		expect(others.every(isSeededAvatarItem), slug).toBe(true)
	}

	// `skinsitems` asked for as GENERIC draws custom avatar items instead: a skin is not one,
	// so the Generic rows have no skins row, and the slug draws every player slot.
	const genericIds = await readGenericRow('skinsitems')
	expect(genericIds).toHaveLength(GENERIC_ROW_SIZE)
	expect(genericIds.every((id) => id.startsWith('1.'))).toBe(true)
})

it('filters the category rows by name', async () => {
	// `headwearitems`, `topsitems`, `hairitems` and `waistitems` all draw avatar items, narrowed
	// by a substring of the NAME — the catalog records no slot or category, so the name is the
	// only thing there is to filter on.
	const names = async (slug: string): Promise<string[]> => {
		const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${slug}?type=4`)
		expect(res.status, slug).toBe(200)
		const ids = ((await res.json()) as { Entities: Array<{ Id: string }> }).Entities.map((e) =>
			Number(e.Id)
		)
		// Resolve each id back to the row it names, so the assertions read as item names.
		const rows = await env.DB.prepare(
			`SELECT friendly_name FROM catalog WHERE catalog_id IN (${ids.map(() => '?').join(', ')})`
		)
			.bind(...ids)
			.all<{ friendly_name: string }>()
		return rows.results.map((r) => r.friendly_name).sort()
	}

	expect(await names('headwearitems')).toEqual(['Top Hat', 'Wizard Hat (Blue)'])
	expect(await names('hairitems')).toEqual(['Angled Bob Hair'])

	// Facial hair is its OWN row, and the two do not overlap: no real beard or mustache has
	// "hair" in its name, so `hairitems` does not sweep them up.
	expect(await names('facialhairitems')).toEqual(['Curly Mustache', 'Wizard Beard'])
	expect(await names('hairitems')).not.toContain('Wizard Beard')
	expect(await names('waistitems')).toEqual([
		'Samurai Belt Sword (Jade)',
		'Treasure Hunter Belt (Brown)',
	])

	// A needle may be a PHRASE, not just a word — "hearing aids" has a space in it, and the
	// match is a plain substring, so nothing splits it.
	expect(await names('accessoriesitems')).toEqual([
		'Hearing Aids (BTE Earmold - Red)',
		'Round Earrings',
	])
	expect(await names('footwearitems')).toEqual([
		'Carnival Clown Shoes',
		'Destiny Hunter Boots',
		'Flower Sandals',
		'Pink Pop Idol Sneakers',
	])
	expect(await names('bottomsitems')).toEqual(['Barista Pants', 'Silly Shorts (Donut Dreams)'])
	expect(await names('shoulderitems')).toEqual([
		'Archer Quiver (Green)',
		'Backsword (Wolf Steel)',
		'Plush Bunny Backpack',
		'Samurai Belt Sword (Jade)',
	])

	// The rows OVERLAP, deliberately: a "Samurai Belt Sword" is a belt and a sword, so it is in
	// both rows rather than being claimed by whichever rule ran first. Nothing here assigns an
	// item to one category — the name is all there is to go on.
	expect(await names('waistitems')).toContain('Samurai Belt Sword (Jade)')

	// Several needles are ORed: a "top" is a shirt, a jacket OR a dress, and hands take gloves,
	// hands or wrists. The group is still ANDed with the kind and rarity filters rather than
	// escaping them.
	expect(await names('topsitems')).toEqual([
		'Artist Shirt (Gray)',
		'Captain Jacket (Blue)',
		'Royal Dress (Blue)',
	])
	expect(await names('handsitems')).toEqual([
		'Karate Wrist Wrap',
		'Vampire Hunter Gloves (Red)',
		'Zombie Hands',
	])

	// Case-insensitive on both sides, and matched mid-word: "Wizard Hat" is found by `hat`
	// though the name capitalises it, and the row key folds like every other.
	expect(await names('HeadwearItems')).toEqual(['Top Hat', 'Wizard Hat (Blue)'])

	// The control: nothing in the seeds matches every rule, so a filter that quietly did nothing
	// would show up here as the unrelated items coming back too.
	for (const slug of ['headwearitems', 'topsitems', 'handsitems', 'hairitems', 'waistitems']) {
		const got = await names(slug)
		expect(got, slug).not.toContain('Plain Trousers')
		expect(got, slug).not.toContain('Ordinary Socks')
		// And none of the bulk `Seeded Item N` rows, which no category names.
		expect(
			got.every((n) => !n.startsWith('Seeded Item')),
			slug
		).toBe(true)
	}

	// A row with no rule of its own is unfiltered — it still draws the whole avatar-item catalog.
	const unfiltered = await SELF.fetch(`${ORIGIN}/algorithmiclists/clothingitems?type=4`)
	expect(((await unfiltered.json()) as { Entities: unknown[] }).Entities.length).toBe(
		GENERIC_ROW_SIZE
	)
})

it('serves the live hot-room ranking for /algorithmiclists/HotList', async () => {
	// Two players in room 3, one in room 4 — live player count is what ranks the hot feed,
	// so 3 comes first. Room 2 is busiest of all and still must not appear: the Coach
	// account made it.
	await putInRoom(901, 3)
	await putInRoom(902, 3)
	await putInRoom(903, 4)
	await putInRoom(904, 2)
	await putInRoom(905, 2)
	await putInRoom(906, 2)
	// Room 9 is as busy as the leader and opted out of lists: it must not place.
	await putInRoom(907, 9)
	await putInRoom(908, 9)

	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/HotList?type=1`)
	expect(res.status).toBe(200)
	const body = (await res.json()) as {
		Type: number
		Entities: Array<{ Id: string; Context: null }>
	}
	expect(body.Type).toBe(1)

	// Same entity shape as any other row: ids as STRINGS, `Context` null (nothing attributes
	// a ranking here). Only ids travel — the client resolves each room itself.
	const ids = body.Entities.map((e) => e.Id)
	expect(ids.slice(0, 2)).toEqual(['3', '4'])
	expect(body.Entities.every((e) => e.Context === null)).toBe(true)

	// Room 2 has the most players in it and is still absent: it was created by account 1,
	// the Coach, whose stock rooms the hot row leaves out — a "Hot" row full of Rec Center
	// is a row about the server rather than about what players are doing.
	expect(ids).not.toContain('2')
	// The private room and the dorm are not in it either, nor the public room whose
	// `ExcludeFromLists` is set — busy as it is.
	expect(ids).not.toContain('5')
	expect(ids).not.toContain('6')
	expect(ids).not.toContain('9')

	// The row key is matched case-insensitively — it reaches us from a curated page's
	// ItemIds, whose casing is the reference's.
	const lower = await SELF.fetch(`${ORIGIN}/algorithmiclists/hotlist?type=1`)
	expect(((await lower.json()) as { Entities: unknown[] }).Entities).toEqual(body.Entities)
})

it('serves only the rooms with players in them for /algorithmiclists/activenow', async () => {
	// Storage is shared across this file, so the players the Hot test seated are still here.
	await env.DB.prepare('DELETE FROM presence').run()
	// Nobody anywhere: the row is empty rather than padded with rooms nobody is in.
	expect(await rowIds('activenow')).toEqual([])

	// Three in room 2, two in room 3, one in room 4. Room 2 is the Coach's and still leads:
	// this row is about where players are, not about who built the room.
	await putInRoom(911, 2)
	await putInRoom(912, 2)
	await putInRoom(913, 2)
	await putInRoom(914, 3)
	await putInRoom(915, 3)
	await putInRoom(916, 4)
	// The private room, the dorm and the room opted out of lists are busy and still absent.
	await putInRoom(917, 5)
	await putInRoom(918, 6)
	await putInRoom(919, 9)

	// Exactly the occupied listable rooms, busiest first — every other public room is empty
	// and so is not in the row at all.
	expect(await rowIds('activenow')).toEqual(['2', '3', '4'])
	expect(await rowIds('ActiveNow')).toEqual(['2', '3', '4'])
})

/** Fetch a discovery row and return the room ids it serves, in order. */
async function rowIds(list: string): Promise<string[]> {
	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${list}?type=1`)
	expect(res.status).toBe(200)
	const body = (await res.json()) as {
		Type: number
		Entities: Array<{ Id: string; Context: null }>
	}
	expect(body.Type).toBe(1)
	// Same entity shape as any other row: ids as STRINGS, `Context` null.
	expect(body.Entities.every((e) => e.Context === null)).toBe(true)
	return body.Entities.map((e) => e.Id)
}

it('orders /algorithmiclists/recentlyupdated by when each room last PUBLISHED', async () => {
	// Publish order, newest first — room 7 last because it has never published and falls back
	// to its own creation time. Note this is nearly the reverse of the `new` row below: the
	// two rows read different timestamps, not the same one twice.
	expect(await rowIds('recentlyupdated')).toEqual(['3', '4', '8', '7'])
})

it('does not let a STAGED save float a room up recentlyupdated', async () => {
	// Room 8's staged save is dated December, later than every published save here. It stays
	// third all the same: staging changes nothing another player can load, so a row about
	// updates must not react to it.
	const ids = await rowIds('recentlyupdated')
	expect(ids.indexOf('8')).toBe(2)
})

it('orders /algorithmiclists/new by creation time', async () => {
	expect(await rowIds('new')).toEqual(['7', '4', '8', '3'])
})

it.each(['recentlyupdated', 'new'])(
	'leaves stock, private, dorm and list-excluded rooms out of %s',
	async (list) => {
		const ids = await rowIds(list)
		// Room 2 is the Coach's — this server's stock rooms, which a row about what players have
		// been building must not be full of.
		expect(ids).not.toContain('2')
		// Not public, and a dorm.
		expect(ids).not.toContain('5')
		expect(ids).not.toContain('6')
		// Public and player-made, but `ExcludeFromLists` — and the newest room seeded, so it
		// would head `new` if the flag were ignored.
		expect(ids).not.toContain('9')
	}
)

/** Stamp a visit, the way the `match` heartbeat's interaction write would. */
async function recordVisit(playerId: number, roomId: number, at: string): Promise<void> {
	await env.DB.prepare(
		'INSERT OR REPLACE INTO interaction (player_id, room_id, last_visited_at) VALUES (?1, ?2, ?3)'
	)
		.bind(playerId, roomId, at)
		.run()
}

/** The row ids `list` serves to the caller `headers` authenticate as. */
async function personalRowIds(list: string, headers: Record<string, string>): Promise<string[]> {
	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${list}?type=1`, { headers })
	expect(res.status).toBe(200)
	const body = (await res.json()) as {
		Type: number
		Entities: Array<{ Id: string; Context: null }>
	}
	expect(body.Type).toBe(1)
	expect(body.Entities.every((e) => e.Context === null)).toBe(true)
	return body.Entities.map((e) => e.Id)
}

it('orders /algorithmiclists/recentlyvisited by the caller’s last visit, newest first', async () => {
	// Player 42 (what `bearer()` mints by default) has been in three rooms; the timestamps
	// are deliberately unrelated to creation and publish order, so this row can't pass on
	// either of the orderings `new` and `recentlyupdated` assert.
	await recordVisit(42, 3, '2026-07-01T00:00:00Z')
	await recordVisit(42, 8, '2026-07-03T00:00:00Z')
	await recordVisit(42, 4, '2026-07-02T00:00:00Z')

	expect(await personalRowIds('recentlyvisited', await bearer('42'))).toEqual(['8', '4', '3'])
})

it('keeps one player’s recentlyvisited row out of another’s', async () => {
	// Player 43 has been somewhere else entirely. The slug is the same for everyone, so the
	// row has to be resolved from the TOKEN rather than from the row key.
	await recordVisit(43, 7, '2026-07-04T00:00:00Z')
	expect(await personalRowIds('recentlyvisited', await bearer('43'))).toEqual(['7'])
})

it('serves recentlyvisited every public room, and a private one only to its owner', async () => {
	// Room 2 is the Coach's and room 9 opted out of lists — both are dropped from RANKED rows,
	// and both belong here: this is where the caller has actually been, not a recommendation.
	// Room 5 is private and account 500's, so only 500 keeps it.
	for (const player of [44, 500]) {
		await recordVisit(player, 5, '2026-07-05T00:00:00Z')
		await recordVisit(player, 2, '2026-07-06T00:00:00Z')
		await recordVisit(player, 9, '2026-07-04T00:00:00Z')
	}
	expect(await personalRowIds('recentlyvisited', await bearer('44'))).toEqual(['2', '9'])
	expect(await personalRowIds('recentlyvisited', await bearer('500'))).toEqual(['2', '5', '9'])
})

it('answers recentlyvisited empty for a caller with no history and no token', async () => {
	// A brand-new account has been nowhere, and an untokened caller is nobody — both get an
	// EMPTY row rather than the canned entities, which would claim visits that never happened,
	// and rather than a 401, which the client renders as a row that failed to load.
	expect(await personalRowIds('recentlyvisited', await bearer('999'))).toEqual([])

	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/RecentlyVisited?type=1`)
	expect(res.status).toBe(200)
	expect(await res.json()).toEqual({ Type: 1, Entities: [] })
})

it('serves the rooms tagged `quest` for /algorithmiclists/quests_algoendpoint', async () => {
	const ids = await rowIds('quests_algoendpoint')
	// Ordering is the hot feed's (live players, then engagement), so assert membership.
	// Room 9 carries the tag too and is absent: a category row asks what a room is about,
	// but `ExcludeFromLists` still keeps it out of every row.
	expect([...ids].sort()).toEqual(['2', '3'])

	// Room 2 is the COACH's and belongs here all the same. Every quest-tagged room this
	// server ships with is the Coach's, so applying the player-made filter the Hot/New rows
	// use would leave this carousel empty — a category row asks what a room is about, not
	// who made it.
	expect(ids).toContain('2')

	// Tagged `pvp`, not `quest`.
	expect(ids).not.toContain('4')
	// A category row is still a discovery row: the private room and the dorm stay out.
	expect(ids).not.toContain('5')
	expect(ids).not.toContain('6')
})

// One row per category, each selecting on its own tag. The slugs and tags line up here,
// but the table maps them explicitly — see ROW_FEEDS.
it.each([
	['horror_algoendpoint', ['4']],
	// Nothing carries these tags yet, so the rows are genuinely EMPTY rather than falling
	// back to the canned entities. An empty category is the honest answer; the fallback would
	// show five unrelated rooms under a category heading.
	['battle_algoendpoint', []],
	['roleplay_algoendpoint', []],
	['hangout_algoendpoint', []],
	['casual_algoendpoint', []],
	['explore_algoendpoint', []],
])('serves the %s category row', async (list, expected) => {
	expect(await rowIds(list)).toEqual(expected)
})

it('matches the tag case-insensitively', async () => {
	// Room 2 carries `Quest` capitalised — tags are matched lowercased, so casing a player
	// typed must not decide whether their room is in the category.
	expect(await rowIds('quests_algoendpoint')).toContain('2')
})

it.each([
	['RecentlyUpdated', 'recentlyupdated'],
	['New', 'new'],
	['HOTLIST', 'hotlist'],
	['Quests_AlgoEndpoint', 'quests_algoendpoint'],
])('matches the row key %s case-insensitively', async (asked, canonical) => {
	// The slug reaches us from a curated page's ItemIds or a section's sourceMetadata, whose
	// casing is the reference's rather than ours.
	expect(await rowIds(asked)).toEqual(await rowIds(canonical))
})

it('echoes the requested type and answers an unknown row', async () => {
	// Type 2 (Inventions), deliberately: 4 and 5 are answered BY THE TYPE from the item
	// catalogue, so neither can show what an unranked row does.
	const other = await SELF.fetch(`${ORIGIN}/algorithmiclists/Nothing_Ranks_This_Row?type=2`)
	expect(other.status).toBe(200)
	const body = (await other.json()) as { Type: number; Entities: unknown[] }
	// An unknown row key answers 200 with no entities rather than 404ing: a failed request
	// renders as a row that failed to load, an empty one as a row the client hides.
	expect(body.Type).toBe(2)
	expect(body.Entities).toEqual([])

	// No `type` at all falls back to Rooms (1), the only one the client asks for — falling
	// back to the enum's zero value would have the row resolve room ids as ACCOUNTS.
	const untyped = await SELF.fetch(`${ORIGIN}/algorithmiclists/Rooms_New_TabsTest_Explore`)
	expect(((await untyped.json()) as { Type: number }).Type).toBe(1)

	// `Type` is a byte on the client, so a value that can't round-trip is not echoed back.
	for (const bad of ['256', '-1', 'rooms']) {
		const res = await SELF.fetch(
			`${ORIGIN}/algorithmiclists/Rooms_New_TabsTest_Explore?type=${bad}`
		)
		expect(((await res.json()) as { Type: number }).Type).toBe(1)
	}
	// 0 (Accounts) is a real member, so it IS echoed — it is not treated as "unset".
	const accounts = await SELF.fetch(`${ORIGIN}/algorithmiclists/Accounts_Row?type=0`)
	expect(((await accounts.json()) as { Type: number }).Type).toBe(0)
})

it('acknowledges a contextual-features post', async () => {
	const res = await SELF.fetch(`${ORIGIN}/contextualfeatures`, {
		method: 'POST',
		headers: { ...(await bearer()), 'Content-Type': 'application/json' },
		body: JSON.stringify({}),
	})
	expect(res.status).toBe(200)
	expect(await res.json()).toEqual({ success: true, error_id: null, error: null })
})

it('401s the contextual-features post without a bearer token', async () => {
	const res = await SELF.fetch(`${ORIGIN}/contextualfeatures`, { method: 'POST' })
	expect(res.status).toBe(401)
	expect(await res.text()).toBe('')
})

// D1 caps a statement at 100 bound parameters. The seed above has a handful of rooms, so
// every per-room `IN (…)` list fitted and the cap went unnoticed until a real server
// crossed it: a discovery row reads every room to rank it and attaches tags to all of
// them, so the bind list grew with the database until the query failed with "variable
// number must be between ?1 and ?100". The ranking lives in `@repo/domain`, which this
// worker bundles from source — so this is the same fix the `rooms` worker got, asserted
// again from the worker that reported it.
it('serves the rows when there are more rooms than D1 allows bound parameters', async () => {
	const FIRST = 20000
	const COUNT = 150
	for (let i = 0; i < COUNT; i++) {
		const roomId = FIRST + i
		await env.DB.prepare('INSERT INTO room (data) VALUES (?1)')
			.bind(
				JSON.stringify({
					RoomId: roomId,
					Name: `BulkRoom${i}`,
					CreatorAccountId: 700,
					IsDorm: false,
					Accessibility: 1,
					CreatedAt: '2026-05-01T00:00:00Z',
				})
			)
			.run()
		if (i % 3 === 0) {
			await env.DB.prepare('INSERT INTO room_tag (room_id, tag, type) VALUES (?1, ?2, 0)')
				.bind(roomId, 'quest')
				.run()
		}
	}

	// The row that reported the error, plus the three others that read every room.
	for (const list of ['HotList', 'new', 'recentlyupdated']) {
		const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/${list}?type=1`)
		expect(res.status, `${list} above the bound-parameter cap`).toBe(200)
		const body = (await res.json()) as { Entities: unknown[] }
		expect(body.Entities.length).toBeGreaterThan(0)
	}

	// And a category row, which narrows on the tag index rather than reading every room.
	const quests = await SELF.fetch(`${ORIGIN}/algorithmiclists/quests_algoendpoint?type=1`)
	expect(quests.status).toBe(200)
	expect(((await quests.json()) as { Entities: unknown[] }).Entities.length).toBeGreaterThan(0)

	await env.DB.prepare('DELETE FROM room WHERE room_id >= ?1').bind(FIRST).run()
	await env.DB.prepare('DELETE FROM room_tag WHERE room_id >= ?1').bind(FIRST).run()
})

it('generates a spec with no dangling $refs', async () => {
	const res = await SELF.fetch(`${ORIGIN}/openapi.json`)
	expect(res.status).toBe(200)
	const spec = (await res.json()) as { paths: Record<string, unknown> }
	expect(Object.keys(spec.paths)).toEqual(
		expect.arrayContaining([
			'/curatedlists',
			'/curatedlists/bulk',
			'/curatedlists/{name}/items/{itemId}/createlistifneeded',
			'/curatedlists/{listId}/items/{itemId}',
			'/algorithmiclists/{list}',
			'/contextualfeatures',
		])
	)
	// The spec route keeps itself out of its own output.
	expect(Object.keys(spec.paths)).not.toContain('/openapi.json')
	expect(JSON.stringify(spec).match(/\$ref/g)).toBeNull()
})

it('serves the Coach’s `staffpicks` list for /algorithmiclists/staffpicks', async () => {
	// No list yet: an empty row, not a 404.
	const empty = await SELF.fetch(`${ORIGIN}/algorithmiclists/staffpicks?type=1`)
	expect(await empty.json()).toEqual({ Type: 1, Entities: [] })

	// A player's list of the same name must not fill the row — only the Coach's does.
	await SELF.fetch(`${ORIGIN}/curatedlists/staffpicks/items/9/createlistifneeded`, {
		method: 'PUT',
		headers: await bearer('42'),
		body: new URLSearchParams({ type: '1', accessibility: '1' }),
	})
	const now = new Date().toISOString()
	const { list_id } = (await env.DB.prepare(
		`INSERT INTO list (creator_account_id, list_type, list_name, accessibility, created_at)
		 VALUES (1, 1, 'StaffPicks', 1, ?1) RETURNING list_id`
	)
		.bind(now)
		.first<{ list_id: number }>())!
	for (const id of ['7', '3', '5']) {
		await env.DB.prepare('INSERT INTO list_item (list_id, item_id) VALUES (?1, ?2)')
			.bind(list_id, id)
			.run()
	}

	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/StaffPicks?type=1`)
	expect(res.status).toBe(200)
	expect(await res.json()).toEqual({
		Type: 1,
		Entities: ['7', '3', '5'].map((Id) => ({ Id, Context: null })),
	})
})

// "Ink Showcase" is the same kind of row, from its own list.
it('serves the Coach’s `inkshowcase` list for /algorithmiclists/inkshowcase', async () => {
	const empty = await SELF.fetch(`${ORIGIN}/algorithmiclists/inkshowcase?type=1`)
	expect(await empty.json()).toEqual({ Type: 1, Entities: [] })

	const { list_id } = (await env.DB.prepare(
		`INSERT INTO list (creator_account_id, list_type, list_name, accessibility, created_at)
		 VALUES (1, 1, 'inkshowcase', 1, ?1) RETURNING list_id`
	)
		.bind(new Date().toISOString())
		.first<{ list_id: number }>())!
	await env.DB.prepare('INSERT INTO list_item (list_id, item_id) VALUES (?1, ?2)')
		.bind(list_id, '11')
		.run()

	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/inkshowcase?type=1`)
	expect(await res.json()).toEqual({ Type: 1, Entities: [{ Id: '11', Context: null }] })
})

// "Supporter Showcase": same kind again.
it('serves the Coach’s `supporterpicks` list for /algorithmiclists/supporterpicks', async () => {
	const empty = await SELF.fetch(`${ORIGIN}/algorithmiclists/supporterpicks?type=1`)
	expect(await empty.json()).toEqual({ Type: 1, Entities: [] })

	const { list_id } = (await env.DB.prepare(
		`INSERT INTO list (creator_account_id, list_type, list_name, accessibility, created_at)
		 VALUES (1, 1, 'supporterpicks', 1, ?1) RETURNING list_id`
	)
		.bind(new Date().toISOString())
		.first<{ list_id: number }>())!
	await env.DB.prepare('INSERT INTO list_item (list_id, item_id) VALUES (?1, ?2)')
		.bind(list_id, '13')
		.run()

	const res = await SELF.fetch(`${ORIGIN}/algorithmiclists/supporterpicks?type=1`)
	expect(await res.json()).toEqual({ Type: 1, Entities: [{ Id: '13', Context: null }] })
})

/** The client's un-save call: DELETE the item from the list by id. */
async function removeFromList(listId: string, itemId: string, headers: Record<string, string>) {
	return SELF.fetch(`${ORIGIN}/curatedlists/${listId}/items/${itemId}`, {
		method: 'DELETE',
		headers,
	})
}

it('removes an item from the caller’s list on DELETE …/items/:itemId', async () => {
	const headers = await bearer('320')
	await saveForLater('__SavedForLater_Rooms', '953', headers)
	const saved = await (await saveForLater('__SavedForLater_Rooms', '2576', headers)).text()
	const listId = /"ListId":(\d+),/.exec(saved)![1]

	const res = await removeFromList(listId, '2576', headers)
	expect(res.status).toBe(200)
	const body = await res.text()
	expect(body).toMatch(new RegExp(`"ListId":${listId},`))
	const { Value, ...envelope } = JSON.parse(body) as { Value: Record<string, unknown> }
	expect(envelope).toEqual({ Success: true, Error: null, error_id: null })
	const { ListId: _id, ...rest } = Value
	expect(rest).toEqual({
		CreatorAccountId: 320,
		Name: '__SavedForLater_Rooms',
		Description: null,
		ImageName: 'DefaultRoomImage.jpg',
		Type: 1,
		ItemIds: ['953'],
		CreatedAt: expect.any(String),
	})

	// Removing the last item keeps the list; removing an absent one answers it unchanged.
	await removeFromList(listId, '953', headers)
	const again = await removeFromList(listId, '953', headers)
	expect(again.status).toBe(200)
	expect((await again.json()) as { Value: { ItemIds: string[] } }).toMatchObject({
		Value: { ItemIds: [] },
	})
	expect(await readList(320)).toMatchObject({ ItemIds: [] })
})

it('refuses to remove from another player’s list, or without a token', async () => {
	const saved = await (
		await saveForLater('__SavedForLater_Rooms', '953', await bearer('321'))
	).text()
	const listId = /"ListId":(\d+),/.exec(saved)![1]

	expect((await removeFromList(listId, '953', await bearer('322'))).status).toBe(403)
	expect((await removeFromList(listId, '953', {})).status).toBe(401)
	expect((await removeFromList('999999', '953', await bearer('321'))).status).toBe(404)
	expect((await readList(321)).ItemIds).toEqual(['953'])
})
