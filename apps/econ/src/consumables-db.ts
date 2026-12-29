/**
 * Owned consumables on the shared `recflare` D1 database — the consumable items a
 * player has bought from a storefront (e.g. a "Supreme Pizza"). A row is one client-side
 * consumable INSTANCE: its id is the mapping id the client keys on, its `count` is in the
 * item's own unit (see {@link consumableUnitCount}). Two kinds, by that unit:
 *
 * - STACKED (unit 1: food, grenades, a Room Boost): one row per (account, item), and a
 *   purchase adds to it — migration 0034.
 * - METERED (unit above 1: potions, TLA effects, hair dyes, film, KO items): one row PER
 *   UNIT, each holding one unit's count — migration 0037. The client shows these as the
 *   number of instances, applies a `getUnlocked` element's `Count` to EVERY id in it, and
 *   meters a running one out of its own count by id. So three Ego Potions are three rows of
 *   120, not one of 360 (which showed as "1x" and ran as one six-minute potion).
 *
 * Granted at purchase time (`POST /api/storefronts/v2/buyItem`, when the gift-drop
 * carries a `ConsumableItemDesc`) and read back by `GET /api/consumables/v2/getUnlocked`,
 * which groups rows by item AND count into the client's unlocked-consumable DTO.
 *
 * This worker (`econ`) owns the table and its migrations — see apps/econ/migrations/
 * 0005_consumable.sql, 0034_consumable_one_row.sql, 0036_consumable_unit_counts.sql and
 * 0037_consumable_metered_instances.sql.
 */

import consumableDefinitions from '../static/consumables.json'

/** Schema DDL (mirror of migrations 0005 and 0037) — also builds the table in tests. */
export const CONSUMABLE_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS consumable (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		account_id INTEGER NOT NULL,
		consumable_item_desc TEXT NOT NULL,
		count INTEGER NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_consumable_account ON consumable (account_id)`,
	`CREATE INDEX IF NOT EXISTS idx_consumable_account_item
		ON consumable (account_id, consumable_item_desc)`,
]

/**
 * An unlocked consumable as `/api/consumables/v2/getUnlocked` serves it: one entry per
 * distinct (`ConsumableItemDesc`, count). `Ids` and `CreatedAts` line up per instance, and
 * `Count` is EACH instance's count, not their sum: the client gives every id in the entry
 * that count. The activation fields are inert defaults.
 */
export interface UnlockedConsumable {
	Ids: number[]
	CreatedAts: string[]
	ConsumableItemDesc: string
	Count: number
	InitialCount: number
	IsActive: boolean
	ActiveDurationMinutes: number
	IsTransferable: boolean
}

/**
 * How much ONE unit of a consumable puts in its row: the definition's `Count` in
 * static/consumables.json (what `/api/consumables/v1/all` serves), in the item's own unit.
 * Seconds for anything timed: a potion is 120 or 300, a TLA effect 30–600, a hair dye 259200
 * (3 days). Film is 3 shots and a KO item 100. Food, grenades and a Room Boost are 1, which is
 * also the answer for a desc the catalog doesn't list.
 *
 * The client METERS a running consumable out of this count. A ConsumableManager coroutine posts
 * `consume { DeltaCount: 60 }` once a minute while it is active, and ends it (`Count is 0`) once
 * the count is spent. So a potion granted 1 instead of 120 lasted one second.
 */
const UNIT_COUNT = new Map(
	(consumableDefinitions as Array<{ ConsumableItemDesc: string; Count?: number }>)
		.filter((d) => typeof d.Count === 'number' && d.Count > 1)
		.map((d) => [d.ConsumableItemDesc, d.Count as number])
)
export const consumableUnitCount = (consumableItemDesc: string): number =>
	UNIT_COUNT.get(consumableItemDesc) ?? 1

/** True for an item held one row per unit (see the file header), false for a stacked one. */
export const isMeteredConsumable = (consumableItemDesc: string): boolean =>
	consumableUnitCount(consumableItemDesc) > 1

/**
 * The statements that grant `units` of a consumable, for callers that batch the grant with
 * their own writes. METERED: one new row per unit, each holding one unit's count, so the
 * newest row of the item is the last one granted. STACKED: create the player's row if they
 * hold none, then add `units` to it; batched, so two grants racing cannot split the stack.
 */
export function grantConsumableStatements(
	db: D1Database,
	accountId: number,
	consumableItemDesc: string,
	units: number,
	createdAt: string
): D1PreparedStatement[] {
	const unit = consumableUnitCount(consumableItemDesc)
	if (unit > 1) {
		return Array.from({ length: Math.max(units, 0) }, () =>
			db
				.prepare(
					`INSERT INTO consumable (account_id, consumable_item_desc, count, created_at)
					 VALUES (?1, ?2, ?3, ?4) RETURNING id`
				)
				.bind(accountId, consumableItemDesc, unit, createdAt)
		)
	}
	return [
		db
			.prepare(
				`INSERT INTO consumable (account_id, consumable_item_desc, count, created_at)
				 SELECT ?1, ?2, 0, ?3
				 WHERE NOT EXISTS (
					SELECT 1 FROM consumable WHERE account_id = ?1 AND consumable_item_desc = ?2
				 )`
			)
			.bind(accountId, consumableItemDesc, createdAt),
		db
			.prepare(
				`UPDATE consumable SET count = count + ?3
				 WHERE id = (
					SELECT MIN(id) FROM consumable WHERE account_id = ?1 AND consumable_item_desc = ?2
				 )
				 RETURNING id`
			)
			.bind(accountId, consumableItemDesc, units),
	]
}

/**
 * Grant `units` of a consumable to a player (see {@link grantConsumableStatements}).
 * Returns `id`, the row the grant landed on (the FIRST new row of a metered item); the
 * player's resulting `total` of the item, summed over its rows in its own unit; and how
 * much this grant `added`, so the total before it was `total - added`.
 */
export async function grantConsumable(
	db: D1Database,
	accountId: number,
	consumableItemDesc: string,
	units: number
): Promise<{ id: number; total: number; added: number }> {
	const added = Math.max(units, 0) * consumableUnitCount(consumableItemDesc)
	const results = await db.batch<{ id?: number; total?: number }>([
		...grantConsumableStatements(
			db,
			accountId,
			consumableItemDesc,
			units,
			new Date().toISOString()
		),
		db
			.prepare(
				`SELECT COALESCE(SUM(count), 0) AS total FROM consumable
				 WHERE account_id = ?1 AND consumable_item_desc = ?2`
			)
			.bind(accountId, consumableItemDesc),
	])
	const id = results.flatMap((r) => r.results).find((row) => row.id !== undefined)?.id ?? 0
	const total = results.at(-1)?.results[0]?.total ?? 0
	return { id, total, added }
}

/**
 * A player's rows of one item from `fromId` on, oldest first: what a grant whose first row
 * was `fromId` created (and any grant since). How a gift box announces every instance it
 * brought, one `ConsumableMappingAdded` each.
 */
export async function consumableRowsFrom(
	db: D1Database,
	accountId: number,
	consumableItemDesc: string,
	fromId: number
): Promise<Array<{ id: number; count: number }>> {
	const { results } = await db
		.prepare(
			`SELECT id, count FROM consumable
			 WHERE account_id = ?1 AND consumable_item_desc = ?2 AND id >= ?3 AND count > 0
			 ORDER BY id`
		)
		.bind(accountId, consumableItemDesc, fromId)
		.all<{ id: number; count: number }>()
	return results
}

/** A player's total owned count of a consumable, summed across its stacked instances. */
export async function countConsumable(
	db: D1Database,
	accountId: number,
	consumableItemDesc: string
): Promise<number> {
	const row = await db
		.prepare(
			'SELECT COALESCE(SUM(count), 0) AS total FROM consumable WHERE account_id = ?1 AND consumable_item_desc = ?2'
		)
		.bind(accountId, consumableItemDesc)
		.first<{ total: number }>()
	return row?.total ?? 0
}

/** The outcome of consuming an instance — its identity plus the resulting count. */
export interface ConsumeResult {
	id: number
	consumableItemDesc: string
	createdAt: string
	/** The instance's count before this consumption. */
	previousCount: number
	/** The count left after consuming (0 when the row was deleted). */
	remaining: number
}

/**
 * Consume `deltaCount` from one owned consumable instance, by row `id` and scoped to
 * its owner (so a player can only consume their own). Reduces that instance's `count`;
 * once it would reach zero (or below) the row is deleted entirely. Returns the
 * instance's details plus the resulting count, or null when the row didn't exist /
 * isn't the caller's.
 */
/** The `ConsumableItemDesc` of a consumable instance the account owns, or null. */
export async function getOwnedConsumableDesc(
	db: D1Database,
	accountId: number,
	id: number
): Promise<string | null> {
	const row = await db
		.prepare('SELECT consumable_item_desc FROM consumable WHERE id = ?1 AND account_id = ?2')
		.bind(id, accountId)
		.first<{ consumable_item_desc: string }>()
	return row?.consumable_item_desc ?? null
}

export async function consumeConsumable(
	db: D1Database,
	accountId: number,
	id: number,
	deltaCount: number
): Promise<ConsumeResult | null> {
	const row = await db
		.prepare(
			'SELECT consumable_item_desc, count, created_at FROM consumable WHERE id = ?1 AND account_id = ?2'
		)
		.bind(id, accountId)
		.first<{ consumable_item_desc: string; count: number; created_at: string }>()
	if (row === null) return null

	const remaining = row.count - deltaCount
	if (remaining > 0) {
		await db.prepare('UPDATE consumable SET count = ?2 WHERE id = ?1').bind(id, remaining).run()
	} else {
		await db
			.prepare('DELETE FROM consumable WHERE id = ?1 AND account_id = ?2')
			.bind(id, accountId)
			.run()
	}
	return {
		id,
		consumableItemDesc: row.consumable_item_desc,
		createdAt: row.created_at,
		previousCount: row.count,
		remaining: Math.max(remaining, 0),
	}
}

interface ConsumableRow {
	id: number
	consumable_item_desc: string
	count: number
	created_at: string
}

/**
 * Every consumable a player owns, grouped into the unlocked-consumable DTO by item AND count:
 * the client applies an entry's `Count` to each of its ids, so instances holding different
 * counts (a half-used potion beside full ones) need entries of their own. Rows are read
 * oldest-first so each entry's `Ids`/`CreatedAts` are in purchase order.
 */
export async function getConsumables(
	db: D1Database,
	accountId: number
): Promise<UnlockedConsumable[]> {
	const { results } = await db
		.prepare(
			`SELECT id, consumable_item_desc, count, created_at
			 FROM consumable WHERE account_id = ?1 ORDER BY id`
		)
		.bind(accountId)
		.all<ConsumableRow>()

	const groups = new Map<string, UnlockedConsumable>()
	for (const r of results) {
		const key = `${r.consumable_item_desc}\u0000${r.count}`
		const existing = groups.get(key)
		if (existing === undefined) {
			groups.set(key, {
				Ids: [r.id],
				CreatedAts: [r.created_at],
				ConsumableItemDesc: r.consumable_item_desc,
				Count: r.count,
				InitialCount: r.count,
				IsActive: false,
				ActiveDurationMinutes: 0,
				IsTransferable: false,
			})
		} else {
			existing.Ids.push(r.id)
			existing.CreatedAts.push(r.created_at)
		}
	}
	return [...groups.values()]
}
