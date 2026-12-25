import { isRealStaffEndpoint } from './real-endpoints'

import type { Session } from '@/lib/session'

/** The staff site's route table, after the gates. */
export type StaffRoute =
	| { page: 'reports'; view: 'players' | 'rooms' | 'all' | 'new' }
	| { page: 'report'; reportId: number }
	| { page: 'ban'; reportId: number }
	| { page: 'bans' }
	| { page: 'players' }
	| { page: 'player'; id: number }
	| { page: 'roomSearch' }
	| { page: 'room'; id: number }
	| { page: 'curatedLists' }
	| { page: 'broadcasts' }
	| { page: 'videos' }
	| { page: 'tokenDrops' }
	| { page: 'staffRoles' }
	| { page: 'programs' }
	| { page: 'studioAccess' }
	| { page: 'broadcastAccess' }
	| { page: 'sandbox' }
	| { page: 'miscAccess' }
	| { page: 'notFound' }

/* ---------- the map of the site ---------- */

/** One section of a place: its own address, and its label in the section bar. */
export interface PlaceSection {
	href: string
	label: string
	route: StaffRoute
}

/**
 * A place in the sidebar: everything about one subject. Its sections are the tabs at the top of the
 * page, the first one at the place's own address.
 */
export interface Place {
	title: string
	sections: PlaceSection[]
}

const place = (
	title: string,
	...sections: Array<[href: string, label: string, route: StaffRoute]>
): Place => ({
	title,
	sections: sections.map(([href, label, route]) => ({ href, label, route })),
})

/**
 * Every place and section of the staff site. The sidebar, the section bars, search and the router
 * all read this, so a page has one name and one address everywhere.
 */
export const PLACES = {
	reports: place(
		'Reports',
		['/reports', 'Players', { page: 'reports', view: 'players' }],
		['/reports/rooms', 'Rooms and content', { page: 'reports', view: 'rooms' }],
		['/reports/all', 'All reports', { page: 'reports', view: 'all' }]
	),
	bans: place('Bans', ['/bans', 'Active', { page: 'bans' }]),

	players: place('Players', ['/players', 'Players', { page: 'players' }]),
	rooms: place('Rooms', ['/rooms', 'All rooms', { page: 'roomSearch' }]),

	lists: place('Curated lists', ['/lists', 'Curated lists', { page: 'curatedLists' }]),
	messages: place('Messages', ['/messages', 'Send now', { page: 'broadcasts' }]),
	videos: place('Videos', ['/videos', 'Videos', { page: 'videos' }]),
	tokens: place('Tokens', ['/tokens', 'Give tokens', { page: 'tokenDrops' }]),

	access: place(
		'Access',
		['/access', 'Staff', { page: 'staffRoles' }],
		['/access/programs', 'Programs', { page: 'programs' }],
		['/access/studio', 'Studio', { page: 'studioAccess' }],
		['/access/broadcasting', 'Event broadcasting', { page: 'broadcastAccess' }],
		['/access/sandbox', 'Sandbox', { page: 'sandbox' }],
		['/access/misc', 'Misc staff perms', { page: 'miscAccess' }]
	),
} satisfies Record<string, Place>

export type PlaceKey = keyof typeof PLACES

/* ---------- what each page needs from the server ---------- */

/**
 * What a page needs: the `/api/staff` calls it makes, as `METHOD /path` with sample ids, and
 * whether a moderator may use it. Calls to the game services ({api}, {accounts}, {rooms}, {match},
 * {notify}, {storage}) need nothing here. Every call must be one the www worker serves
 * (real-endpoints.ts). Moderators get what RecFlare's `/moderation` gives them (@repo/jwt rbac:
 * reports, bans, players, room moderation); the rest is for developers.
 */
export interface PageNeeds {
	staff: string[]
	moderator?: boolean
}

const needs = (staff: string[], moderator = false): PageNeeds => ({ staff, moderator })

/** Per section address (the key is the section's `href` in PLACES). */
export const SECTION_NEEDS: Record<string, PageNeeds> = {
	'/reports': needs(['GET /reports', 'GET /reports/top-reported'], true),
	'/reports/rooms': needs(['GET /reports'], true),
	'/reports/all': needs(['GET /reports'], true),
	'/bans': needs(['GET /bans'], true),
	// {accounts} and {rooms} name search (search.tsx)
	'/players': needs([], true),
	'/rooms': needs([], true),
	'/lists': needs(['GET /lists', 'GET /lists/staffpicks', 'PUT /lists/staffpicks']),
	// {notify} only
	'/messages': needs([]),
	// {storage} only
	'/videos': needs([]),
	'/tokens': needs([
		'POST /online/gift-tokens',
		'POST /discord-roles/1/gift-tokens',
		'POST /discord-roles/supporter-gift',
		'POST /discord-roles/sync',
	]),
	'/access': needs(['GET /staff-roles', 'PUT /players/1/staff-role']),
	'/access/programs': needs(['GET /account-flags', 'PUT /account-flags']),
	'/access/studio': needs(['GET /studio-access', 'POST /studio-access', 'DELETE /studio-access/1']),
	'/access/broadcasting': needs(['GET /account-flags', 'PUT /account-flags']),
	'/access/sandbox': needs([
		'GET /account-flags',
		'PUT /account-flags',
		'GET /sandbox',
		'PUT /sandbox',
	]),
	'/access/misc': needs(['GET /account-flags', 'PUT /account-flags']),
}

/** Per record page (pages below a place that are not one of its sections). */
export const RECORD_NEEDS: Partial<Record<StaffRoute['page'], PageNeeds>> = {
	// `/reports/new` files through {api} `PlayerReporting/v3/create`
	reports: needs([], true),
	report: needs(['GET /reports/1'], true),
	ban: needs(['GET /reports/1', 'POST /reports/1/ban'], true),
	// player.tsx (history, linked accounts, {accounts})
	player: needs(['GET /players/1', 'GET /players/1/linked'], true),
	// room.tsx ({rooms}, {match})
	room: needs([], true),
}

/** Who is looking: whether they're a developer. */
export interface StaffAccess {
	developer: boolean
}

/** Whether a page with these needs shows for this viewer. */
export function needsMet(n: PageNeeds | undefined, access: StaffAccess): boolean {
	if (!n) return false
	if (!access.developer && !n.moderator) return false
	return n.staff.every((call) => {
		const [method = 'GET', path = '/'] = call.split(' ')
		return isRealStaffEndpoint(method, `/api/staff${path}`)
	})
}

/** A place with only the sections this viewer can use (null when none is left). */
export function placeFor(place: Place, access: StaffAccess): Place | null {
	const sections = place.sections.filter((s) => needsMet(SECTION_NEEDS[s.href], access))
	return sections.length ? { ...place, sections } : null
}

/** Every place this viewer can use, each with its usable sections, in PLACES order. */
export function placesFor(access: StaffAccess): Array<[PlaceKey, Place]> {
	return (Object.entries(PLACES) as Array<[PlaceKey, Place]>).flatMap(([key, p]) => {
		const kept = placeFor(p, access)
		return kept ? [[key, kept] as [PlaceKey, Place]] : []
	})
}

/** Whether the page at this address is there for this viewer ("Page not found" counts as there). */
export function pageAvailable(pathname: string, access: StaffAccess): boolean {
	const at = sectionAt(pathname)
	if (at) return needsMet(SECTION_NEEDS[at.section.href], access)
	const route = matchStaffRoute(pathname)
	if (route.page === 'notFound') return true
	return needsMet(RECORD_NEEDS[route.page], access)
}

const ALL_PLACES = Object.entries(PLACES) as Array<[PlaceKey, Place]>
const SECTIONS = new Map(
	ALL_PLACES.flatMap(([, p]) => p.sections.map((s) => [s.href, { place: p, section: s }] as const))
)

const trimmed = (pathname: string) => pathname.replace(/\/+$/, '') || '/'

/** The place and section at exactly this address (null on a record's own page). */
export function sectionAt(pathname: string) {
	return SECTIONS.get(trimmed(pathname)) ?? null
}

/** The place an address belongs to, its records included (lights the sidebar). */
export function placeOf(pathname: string): PlaceKey | null {
	const root = `/${trimmed(pathname).split('/')[1]}`
	return ALL_PLACES.find(([, x]) => x.sections[0]!.href === root)?.[0] ?? null
}

/** Records and forms: pages below a place that are not one of its sections. */
const RECORDS: Array<[pattern: RegExp, route: (id: string) => StaffRoute]> = [
	[/^\/reports\/new$/, () => ({ page: 'reports', view: 'new' })],
	[/^\/reports\/(\d+)$/, (id) => ({ page: 'report', reportId: Number(id) })],
	[/^\/reports\/(\d+)\/ban$/, (id) => ({ page: 'ban', reportId: Number(id) })],
	[/^\/players\/(\d+)$/, (id) => ({ page: 'player', id: Number(id) })],
	[/^\/rooms\/(\d+)$/, (id) => ({ page: 'room', id: Number(id) })],
]

export function matchStaffRoute(pathname: string): StaffRoute {
	const at = sectionAt(pathname)
	if (at) return at.section.route
	const p = trimmed(pathname)
	for (const [pattern, route] of RECORDS) {
		const m = pattern.exec(p)
		if (m) return route(decodeURIComponent(m[1] ?? ''))
	}
	return { page: 'notFound' }
}

/* ---------- old addresses ---------- */

/**
 * The previous client's staff addresses (`/moderation`, `/moderation/search`), which saved links and the
 * game still use. `$1` is the record's id.
 */
const MOVED: Array<[pattern: RegExp, to: string]> = [
	[/^\/moderation\/players\/(\d+)$/, '/players/$1?tab=moderation'],
	[/^\/moderation\/reports\/(\d+)\/ban$/, '/reports/$1/ban'],
	[/^\/moderation\/(?:room|content)$/, '/reports/rooms'],
	[/^\/moderation\/search$/, '/reports/all'],
	[/^\/moderation\/new$/, '/reports/new'],
	[/^\/moderation\/bans$/, '/bans'],
	[/^\/moderation(?:\/.*)?$/, '/reports'],
]

/** Where an old staff address goes now (query kept), or null when the address is current. */
export function movedTo(pathname: string, search: string): string | null {
	const p = trimmed(pathname)
	const query = new URLSearchParams(search)
	const withQuery = (to: string) => {
		const [path, own] = to.split('?')
		const q = new URLSearchParams(query)
		for (const [k, v] of new URLSearchParams(own)) if (!q.has(k)) q.set(k, v)
		const str = q.toString()
		return `${path}${str ? `?${str}` : ''}`
	}
	for (const [pattern, to] of MOVED) {
		const m = pattern.exec(p)
		if (m) return withQuery(to.replace('$1', m[1] ?? ''))
	}
	return null
}

export type StaffGate =
	| { kind: 'login' }
	| { kind: 'loading' }
	| { kind: 'toLogin'; next: string }
	| { kind: 'notStaff' }
	| { kind: 'ok' }

/**
 * The access gates, in order. Any staff role gets in, as the previous client's `/moderation` let
 * moderators in (@repo/jwt: admin > developer > moderator); which places a moderator sees is
 * decided per page (`SECTION_NEEDS`).
 */
export function staffGate(session: Session, pathname: string, search: string): StaffGate {
	if (pathname === '/login') return { kind: 'login' }
	if (session.status === 'unknown') return { kind: 'loading' }
	if (session.status === 'signedOut') return { kind: 'toLogin', next: pathname + search }
	if (!session.roles.staff) return { kind: 'notStaff' }
	return { kind: 'ok' }
}
