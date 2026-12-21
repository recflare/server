/**
 * Page addresses that read as names. A room's address is its name (room names are unique):
 * `/rooms/RunTheBlock`. An event's is its name with its id on the end (event names repeat):
 * `/events/friday-paintball-123`. Both fall back to the bare id, which the routes still accept.
 */

/** `/rooms/<Name>`, or `/rooms/<id>` when the name isn't known (or is all digits, which reads as an id). */
export function roomHref(id: number | null | undefined, name?: string | null) {
	const bare = typeof name === 'string' ? name.replace(/^\^/, '').trim() : ''
	if (bare && !/^\d+$/.test(bare) && !/[/?#]/.test(bare))
		return `/rooms/${encodeURIComponent(bare)}`
	return `/rooms/${id ?? ''}`
}

/** Lower-case words joined by dashes; '' when nothing usable is left. */
export function slug(text: string) {
	return text
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 60)
		.replace(/-+$/, '')
}

/** `/events/<name-slug>-<id>`, or `/events/<id>` when the name gives no slug. */
export function eventHref(id: number, name?: string | null) {
	const s = typeof name === 'string' ? slug(name) : ''
	return s ? `/events/${s}-${id}` : `/events/${id}`
}
