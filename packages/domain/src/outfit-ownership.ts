/**
 * Which of the things an outfit names its wearer owns — the rule `POST /outfits/bulk` strips
 * an outfit by before other players see it, and the one `runx admin outfit-scan` reports by.
 *
 * Split from `outfits-db.ts` because that module types its queries with `D1Database`, a
 * Workers type, and the admin CLI in `@repo/tools` is type-checked with no such types.
 * Nothing here imports anything, so both sides can use it; `outfits-db.ts` re-exports all of
 * it, so the workers keep importing from there.
 */

// ---- Serving an outfit to OTHER players -------------------------------------------------
//
// An outfit is stored exactly as its owner posted it, and `/outfits/me` hands it straight
// back to them. But the bulk read (`POST /outfits/bulk`) is how everyone ELSE's client
// dresses a player, and nothing on the way in checks that the player may wear what they
// saved — an edited save, or a client that skips the store, puts an unbought item on an
// avatar everyone in the room then sees. So the bulk read serves each outfit with the
// selections the wearer does not own taken OUT, and the owner keeps seeing their own
// save untouched.
//
// What a selection names, in each of the forms the two write paths store:
//
// - A legacy descriptor list (`LegacyData.SelectionsV1` in the newer envelope, the flat
//   `OutfitSelections` in econ's) is `;`-delimited, one entry per worn item, each
//   `<AvatarItemDesc>,<extra>,<bodyPart>` — e.g. `40528de7-…,51ef8d39-…,0b2395e1-…,,0`
//   and `5cd08cfb-…,,1`. The `AvatarItemDesc` is `<baseAsset>,<color>,<texture>,` with its
//   empty trailing fields dropped, which is why the entries differ in length.
// - A v2 selection list (`LegacyData.SelectionsV2`, `OutfitSelectionsV2`) is JSON in a
//   string, `{ selections: [ { PrefabGuid, CombinationGuid, BodyPart, UgcOutfitData? } ] }`,
//   where `PrefabGuid` is the base asset and a custom shirt rides in
//   `UgcOutfitData.CustomAvatarItemId`.
// - `CustomizationSettings` is the newer client's own structured document, also JSON in a
//   string. Its `OutfitSelections` is an array of `{ RawBodyPart, AvatarItem: { AvatarItemId,
//   AvatarItemMaterialId, CustomAvatarItemId, … } }` — `AvatarItemId` being the base asset
//   under a third name, null on a custom-only entry. Anything v2-shaped is found wherever
//   it sits.
// - `Selections` is a plain array of `{ CustomAvatarItemId, BodyPart, … }`: the 2025 client's
//   own form, naming EVERY worn item as a custom avatar item — including the counterparts of
//   legacy and free default items, which is why owning either side of a legacy ↔ custom pair
//   counts (`addLegacyEquivalents`). Some of those ids are in no table of this server's (the
//   counterpart of a free default item, say): the walker cannot tell such an id from an
//   unowned one, so a caller that can look ids up should treat one it has no record of as
//   not-for-sale rather than stolen. `CustomAvatarItems` is walked the same way.
//
// Ownership is decided on the BASE ASSET — the first field of the descriptor, which is the
// one identifier every form carries (`PrefabGuid` is nothing else) and the field the client
// decides renderability on (see `baseAsset` in econ's catalog). A player owns a base asset
// when any `inventory` row of theirs starts with it, or when it is in the free default
// catalog (what econ's `GET /api/avatar/v4/items` hands every player) or is one of the base
// items custom clothing is built on. That is coarser than a purchase — a store sells the
// same base in several colours as separate items, and owning one colour lets the others
// through — because the v2 forms record no colour to check, and a rule the three forms
// disagree on would dress a player differently depending on which one the client reads.
// A custom item (`CustomAvatarItemId`) is owned when bought (`inventory_custom`) or made
// (`custom_avatar_item.creator_account_id`), the same pair econ's owned list serves.
//
// An outfit that loses nothing is returned as the very object it came in as, string fields
// byte-for-byte: the JSON-in-a-string documents are re-encoded only when a selection inside
// them was removed, keeping the verbatim round trip the note at the top of `outfits-db.ts`
// asks for in the common case.

/** What one player may wear: base assets and custom item ids, each lower-cased. */
export interface OwnedOutfitItems {
	bases: Set<string>
	customItemIds: Set<string>
}

/**
 * The base asset of an `AvatarItemDesc` or of a legacy selection entry: the first
 * comma-separated field, lower-cased. The same first field whichever form of the item it is
 * read from — a catalog descriptor (`<base>,<color>,<texture>,`), an inventory key, or a
 * worn selection (`<base>,…,<bodyPart>`).
 */
export function outfitItemBase(desc: string): string {
	return (desc.split(',')[0] ?? '').trim().toLowerCase()
}

/**
 * Fold the legacy ↔ custom pairing into what one player owns. A baked item and the
 * first-party custom avatar item that replaced it are ONE thing to wear: the 2025 client
 * saves an outfit naming both — the custom id in `Selections`, the legacy base asset in every
 * older form — so a player who bought the Bog Monster Hood as a custom item wears, by the
 * legacy forms, a base asset no `inventory` row of theirs holds. Owning either side of a pair
 * is owning both.
 *
 * `pairs` are `[LegacyAvatarItemDesc, CustomAvatarItemId]`, as the storefront dumps pair them
 * (`legacyAvatarItemMap` in econ). The legacy side is reduced to its base asset, like every
 * other ownership decision here. Mutates and returns `owned`.
 */
export function addLegacyEquivalents(
	owned: OwnedOutfitItems,
	pairs: Iterable<readonly [legacyDesc: string, customItemId: string]>
): OwnedOutfitItems {
	const list = [...pairs].map(
		([desc, id]) => [outfitItemBase(desc), id.trim().toLowerCase()] as const
	)
	// Custom → base first, so a base earned through one colour's custom item then carries
	// the base's other custom items with it, the way owning any colour carries the base.
	for (const [base, id] of list) if (owned.customItemIds.has(id)) owned.bases.add(base)
	for (const [base, id] of list) if (owned.bases.has(base)) owned.customItemIds.add(id)
	return owned
}

/** A JSON object, as the walkers below see one. */
type JsonObject = Record<string, unknown>

function isObject(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * One thing an outfit names that its wearer does not own: a baked item by its base asset
 * (`item`) or a custom avatar item by its id (`custom`), lower-cased either way.
 */
export interface UnownedOutfitItem {
	kind: 'item' | 'custom'
	id: string
}

/** Told about each unowned thing a walker finds, as it removes the selection naming it. */
type ReportUnowned = (item: UnownedOutfitItem) => void

/**
 * Whether one selection object names only owned things. Two shapes name things: the v2
 * selection (`PrefabGuid`, with a custom item in `UgcOutfitData.CustomAvatarItemId` or flat
 * beside it), and the entry `CustomizationSettings.OutfitSelections` holds, whose ids sit one
 * level down in `AvatarItem` (`AvatarItemId` — the base asset again — and
 * `CustomAvatarItemId`). An object naming nothing is not a selection and is always kept;
 * an id that is null or empty (the client writes both for "none") names nothing. Everything
 * unowned is reported, not just the first.
 */
function selectionOwned(
	selection: JsonObject,
	owned: OwnedOutfitItems,
	report?: ReportUnowned
): boolean {
	const ugc = isObject(selection.UgcOutfitData) ? selection.UgcOutfitData : undefined
	const item = isObject(selection.AvatarItem) ? selection.AvatarItem : undefined
	const named = (values: unknown[], normalize: (value: string) => string) =>
		new Set(
			values
				.filter((value): value is string => typeof value === 'string')
				.map(normalize)
				.filter((value) => value !== '')
		)

	let ok = true
	for (const id of named([selection.PrefabGuid, item?.AvatarItemId], outfitItemBase)) {
		if (!owned.bases.has(id)) {
			report?.({ kind: 'item', id })
			ok = false
		}
	}
	const customIds = [
		selection.CustomAvatarItemId,
		ugc?.CustomAvatarItemId,
		item?.CustomAvatarItemId,
	]
	for (const id of named(customIds, (value) => value.trim().toLowerCase())) {
		if (!owned.customItemIds.has(id)) {
			report?.({ kind: 'custom', id })
			ok = false
		}
	}
	return ok
}

/**
 * Walk a parsed JSON value and drop, from every array in it, the selection objects the
 * player does not own. Returns the (possibly new) value and whether anything was dropped;
 * an untouched subtree is returned as the same reference.
 */
function pruneSelections(
	value: unknown,
	owned: OwnedOutfitItems,
	report?: ReportUnowned
): [unknown, boolean] {
	if (Array.isArray(value)) {
		let changed = false
		const kept: unknown[] = []
		for (const entry of value) {
			if (isObject(entry) && !selectionOwned(entry, owned, report)) {
				changed = true
				continue
			}
			const [pruned, entryChanged] = pruneSelections(entry, owned, report)
			changed ||= entryChanged
			kept.push(pruned)
		}
		return changed ? [kept, true] : [value, false]
	}
	if (isObject(value)) {
		let changed = false
		const out: JsonObject = {}
		for (const [key, entry] of Object.entries(value)) {
			const [pruned, entryChanged] = pruneSelections(entry, owned, report)
			changed ||= entryChanged
			out[key] = pruned
		}
		return changed ? [out, true] : [value, false]
	}
	return [value, false]
}

/**
 * The legacy `;`-delimited descriptor list with the unowned entries removed. Returned as
 * the same string when nothing was removed; a string that is not a list (empty, or
 * carrying no `;`-separated descriptors) is returned as it is.
 */
function pruneLegacySelections(
	list: string,
	owned: OwnedOutfitItems,
	report?: ReportUnowned
): string {
	const entries = list.split(';')
	const kept = entries.filter((entry) => {
		// An entry with no base asset (`,,0`) is the slot a custom-only item occupies in the
		// other forms: it names no baked item, so there is nothing to own.
		const base = outfitItemBase(entry)
		if (base === '' || owned.bases.has(base)) return true
		report?.({ kind: 'item', id: base })
		return false
	})
	return kept.length === entries.length ? list : kept.join(';')
}

/**
 * A JSON-in-a-string document with the unowned selections removed. The original string is
 * returned when nothing was removed — or when it does not parse, which is the client's own
 * document to make sense of, not this server's.
 */
function pruneJsonDocument(
	document: string,
	owned: OwnedOutfitItems,
	report?: ReportUnowned
): string {
	let parsed: unknown
	try {
		parsed = JSON.parse(document)
	} catch {
		return document
	}
	const [pruned, changed] = pruneSelections(parsed, owned, report)
	return changed ? JSON.stringify(pruned) : document
}

/**
 * An outfit as other players should see it: every selection naming something the wearer
 * does not own is removed from each form the outfit carries (see the section note above).
 * The outfit is returned as the same object when it loses nothing.
 *
 * `report` hears about each unowned thing as its selection is removed — once per form that
 * names it, so the same item usually arrives more than once. {@link unownedOutfitItems} is
 * the de-duplicated list.
 */
export function restrictOutfitToOwned<T extends Record<string, unknown>>(
	outfit: T,
	owned: OwnedOutfitItems,
	report?: (item: UnownedOutfitItem) => void
): T {
	let changed = false
	const out: JsonObject = { ...outfit }

	const pruneString = (
		target: JsonObject,
		key: string,
		prune: (value: string, owned: OwnedOutfitItems, report?: ReportUnowned) => string
	) => {
		const value = target[key]
		if (typeof value !== 'string') return
		const pruned = prune(value, owned, report)
		if (pruned !== value) {
			target[key] = pruned
			changed = true
		}
	}
	const pruneArray = (target: JsonObject, key: string) => {
		const [pruned, arrayChanged] = pruneSelections(target[key], owned, report)
		if (arrayChanged) {
			target[key] = pruned
			changed = true
		}
	}

	// The newer envelope's legacy block, copied so the stored object is not written to.
	if (isObject(outfit.LegacyData)) {
		const legacy: JsonObject = { ...outfit.LegacyData }
		pruneString(legacy, 'SelectionsV1', pruneLegacySelections)
		pruneString(legacy, 'SelectionsV2', pruneJsonDocument)
		out.LegacyData = legacy
	}
	pruneString(out, 'CustomizationSettings', pruneJsonDocument)
	pruneArray(out, 'Selections')

	// Econ's flat shape.
	pruneString(out, 'OutfitSelections', pruneLegacySelections)
	pruneString(out, 'OutfitSelectionsV2', pruneJsonDocument)
	pruneArray(out, 'CustomAvatarItems')

	return changed ? (out as T) : outfit
}

/**
 * What an outfit names that its wearer does not own — exactly the things
 * {@link restrictOutfitToOwned} would strip, each listed once however many of the outfit's
 * forms name it. It IS that function, listening instead of keeping the result, so a scan of
 * stored outfits and the bulk read cannot come to disagree about what is unowned.
 */
export function unownedOutfitItems(
	outfit: Record<string, unknown>,
	owned: OwnedOutfitItems
): UnownedOutfitItem[] {
	const found = new Map<string, UnownedOutfitItem>()
	restrictOutfitToOwned(outfit, owned, (item) => found.set(`${item.kind}:${item.id}`, item))
	return [...found.values()]
}
