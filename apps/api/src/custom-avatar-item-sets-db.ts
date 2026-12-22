/**
 * Creators' item sets on the shared `recflare` D1 database: groups of avatar items (recolours,
 * matching pieces) the store's item page shows as cards. The game only reads the set an item is
 * in; the website's My Items page builds them.
 *
 * An item is in at most one set (`item_id` is the primary key), because the client asks for
 * "the set containing this item". Adding an item to a second set moves it.
 */

import { parseCustomAvatarItem, TOKEN_PURCHASABLE } from './custom-avatar-items-db'

import type { CustomAvatarItem } from './custom-avatar-items-db'

/** Schema DDL (mirror of migrations/0044_custom_avatar_item_set.sql). */
export const ITEM_SET_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS custom_avatar_item_set (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		creator_account_id INTEGER NOT NULL,
		name TEXT NOT NULL,
		created_at TEXT NOT NULL,
		modified_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_custom_avatar_item_set_creator ON custom_avatar_item_set (creator_account_id, id)`,
	`CREATE TABLE IF NOT EXISTS custom_avatar_item_set_item (
		item_id TEXT PRIMARY KEY,
		set_id INTEGER NOT NULL,
		position INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_custom_avatar_item_set_item_set ON custom_avatar_item_set_item (set_id, position)`,
]

export const MAX_ITEM_SET_ITEMS = 20
export const MAX_ITEM_SETS = 200
export const MAX_ITEM_SET_NAME = 64

/** The client's `RecNet.CustomAvatarItemSet`, served bare (no envelope). */
export interface CustomAvatarItemSet {
	Name: string
	CreatorAccountId: number
	CustomAvatarItems: CustomAvatarItem[]
}

/** A set as its creator edits it. */
export interface OwnedItemSet {
	Id: number
	Name: string
	ItemIds: string[]
}

/**
 * The set holding `itemId`, the item itself included (the client drops it from the cards). Only
 * items the token store sells, so an unpublished recolour does not leak. An item in no set gets
 * an empty one, which is what makes the client hide the panel.
 */
export async function getItemSetContaining(
	db: D1Database,
	itemId: string
): Promise<CustomAvatarItemSet> {
	const { results } = await db
		.prepare(
			`SELECT s.name, s.creator_account_id, i.data, member.item_id
			 FROM custom_avatar_item_set_item asked
			 JOIN custom_avatar_item_set s ON s.id = asked.set_id
			 JOIN custom_avatar_item_set_item member ON member.set_id = s.id
			 JOIN custom_avatar_item i ON i.custom_avatar_item_id = member.item_id
			 WHERE asked.item_id = ?1 AND i.creator_account_id = s.creator_account_id
			   AND i.accessibility != 0 AND ${TOKEN_PURCHASABLE}
			 ORDER BY member.position`
		)
		.bind(itemId.toLowerCase())
		.all<{ name: string; creator_account_id: number; data: string; item_id: string }>()
	// A private or deleted item must not reveal the set it belonged to.
	const asked = results.find((row) => row.item_id === itemId.toLowerCase())
	if (!asked || results.length < 2) return { Name: '', CreatorAccountId: 0, CustomAvatarItems: [] }
	return {
		Name: asked.name,
		CreatorAccountId: asked.creator_account_id,
		CustomAvatarItems: results.map((r) => parseCustomAvatarItem(r.data)),
	}
}

/** Every set an account has made, oldest first. Items deleted since are left out. */
export async function listItemSets(db: D1Database, creatorId: number): Promise<OwnedItemSet[]> {
	const { results } = await db
		.prepare(
			`SELECT s.id, s.name, i.custom_avatar_item_id AS item_id
			 FROM custom_avatar_item_set s
			 LEFT JOIN custom_avatar_item_set_item member ON member.set_id = s.id
			 LEFT JOIN custom_avatar_item i ON i.custom_avatar_item_id = member.item_id AND i.creator_account_id = s.creator_account_id
			 WHERE s.creator_account_id = ?1
			 ORDER BY s.id, member.position`
		)
		.bind(creatorId)
		.all<{ id: number; name: string; item_id: string | null }>()
	const sets = new Map<number, OwnedItemSet>()
	for (const r of results) {
		const set = sets.get(r.id) ?? { Id: r.id, Name: r.name, ItemIds: [] }
		if (r.item_id !== null) set.ItemIds.push(r.item_id)
		sets.set(r.id, set)
	}
	return [...sets.values()]
}

/** Whether every one of `itemIds` exists and was made by `creatorId`. */
export async function ownsAllItems(
	db: D1Database,
	creatorId: number,
	itemIds: string[]
): Promise<boolean> {
	const row = await db
		.prepare(
			`SELECT COUNT(*) AS n FROM custom_avatar_item
			 WHERE custom_avatar_item_id IN (SELECT value FROM json_each(?1)) AND creator_account_id = ?2`
		)
		.bind(JSON.stringify(itemIds), creatorId)
		.first<{ n: number }>()
	return row?.n === itemIds.length
}

/** SQL: set ?1 exists and is account ?2's. Lets a batch do nothing to a set that isn't. */
const IS_THEIRS = `EXISTS (SELECT 1 FROM custom_avatar_item_set WHERE id = ?1 AND creator_account_id = ?2)`

function emptySet(db: D1Database, creatorId: number, setId: number): D1PreparedStatement {
	return db
		.prepare(`DELETE FROM custom_avatar_item_set_item WHERE set_id = ?1 AND ${IS_THEIRS}`)
		.bind(setId, creatorId)
}

/** Statements making `itemIds` exactly the items of a set, moving any that sit in another. */
function fillSet(
	db: D1Database,
	creatorId: number,
	setId: number,
	itemIds: string[]
): D1PreparedStatement[] {
	return [
		emptySet(db, creatorId, setId),
		db
			.prepare(
				`INSERT OR REPLACE INTO custom_avatar_item_set_item (item_id, set_id, position)
				 SELECT value, ?1, key FROM json_each(?3) WHERE ${IS_THEIRS}`
			)
			.bind(setId, creatorId, JSON.stringify(itemIds)),
	]
}

/** Makes a set, or null when the account is at {@link MAX_ITEM_SETS}. */
export async function createItemSet(
	db: D1Database,
	creatorId: number,
	name: string,
	itemIds: string[],
	now: Date = new Date()
): Promise<OwnedItemSet | null> {
	const row = await db
		.prepare(
			`INSERT INTO custom_avatar_item_set (creator_account_id, name, created_at, modified_at)
			 SELECT ?1, ?2, ?3, ?3
			 WHERE (SELECT COUNT(*) FROM custom_avatar_item_set WHERE creator_account_id = ?1) < ?4
			 RETURNING id`
		)
		.bind(creatorId, name, now.toISOString(), MAX_ITEM_SETS)
		.first<{ id: number }>()
	if (!row) return null
	await db.batch(fillSet(db, creatorId, row.id, itemIds))
	return { Id: row.id, Name: name, ItemIds: itemIds }
}

/** Renames a set and replaces its items. Null when the account has no such set. */
export async function updateItemSet(
	db: D1Database,
	creatorId: number,
	setId: number,
	name: string,
	itemIds: string[],
	now: Date = new Date()
): Promise<OwnedItemSet | null> {
	const [updated] = await db.batch<{ id: number }>([
		db
			.prepare(
				`UPDATE custom_avatar_item_set SET name = ?3, modified_at = ?4
				 WHERE id = ?1 AND creator_account_id = ?2 RETURNING id`
			)
			.bind(setId, creatorId, name, now.toISOString()),
		...fillSet(db, creatorId, setId, itemIds),
	])
	if (!updated?.results.length) return null
	return { Id: setId, Name: name, ItemIds: itemIds }
}

/** Deletes a set; its items stay. False when the account has no such set. */
export async function deleteItemSet(
	db: D1Database,
	creatorId: number,
	setId: number
): Promise<boolean> {
	const [, deleted] = await db.batch<{ id: number }>([
		emptySet(db, creatorId, setId),
		db
			.prepare(
				'DELETE FROM custom_avatar_item_set WHERE id = ?1 AND creator_account_id = ?2 RETURNING id'
			)
			.bind(setId, creatorId),
	])
	return Boolean(deleted?.results.length)
}
