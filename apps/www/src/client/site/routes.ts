/** The player site's route table, first match wins. */

export type SiteRoute =
	| { page: 'staffRedirect'; target: string }
	| {
			page: 'account'
			section: string
			threadId?: number | null
			inventionId?: number | null
			/** the Events section: `'new'` is the create form, a number one event's edit page */
			eventRef?: 'new' | number | null
	  }
	| { page: 'redirect'; to: string }
	| { page: 'login'; tab: 'login' | 'signup' }
	| { page: 'device' }
	| { page: 'claim' }
	| { page: 'recoverPassword' }
	| { page: 'confirmEmail' }
	| { page: 'discordLogin' }
	| { page: 'studioAccess' }
	| { page: 'rooms' }
	| { page: 'download' }
	| { page: 'events' }
	| { page: 'stats' }
	| { page: 'item'; id: string }
	| { page: 'invention'; id: number }
	| { page: 'image'; id: number }
	| { page: 'help' }
	| { page: 'helpCategory'; id: string }
	| { page: 'helpArticle'; slug: string }
	| { page: 'profile'; username: string }
	| { page: 'room'; id: number; name?: string }
	| { page: 'event'; id: number }
	| { page: 'club'; id: number }
	| { page: 'home' }

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'

/** Where an old www staff URL goes on the staff site: path + query. */
export function staffRedirectTarget(pathname: string, search: string): string | null {
	if (pathname === '/moderation' || pathname.startsWith('/moderation/')) return pathname + search
	return null
}

function safeDecode(s: string) {
	try {
		return decodeURIComponent(s)
	} catch {
		return s
	}
}

/** Account sections that moved: the profile is Account's first page. */
const ACCOUNT_MOVED: Record<string, string> = {
	profile: '/account',
	'avatar-upload': '/account/items',
}

/** The share links the game hands out (RecFlare's own addresses) → this site's address for them. */
export function gameLinkTarget(pathname: string): string | null {
	let m = /^\/d\/room\/([^/]+)\/?$/i.exec(pathname)
	if (m) return `/rooms/${m[1]}`
	m = /^\/user\/([^/]+)\/?$/i.exec(pathname)
	if (m) return `/u/${m[1]}`
	m = /^\/(?:d\/)?event\/(\d+)\/?$/i.exec(pathname)
	if (m) return `/events/${m[1]}`
	return null
}

export function matchSiteRoute(pathname: string, search = ''): SiteRoute {
	const target = staffRedirectTarget(pathname, search)
	if (target !== null) return { page: 'staffRedirect', target }
	const game = gameLinkTarget(pathname)
	if (game !== null) return { page: 'redirect', to: game + search }
	// the dashboard's inbox, and one conversation in it
	let m = /^\/account\/messages(?:\/(\d+))?\/?$/.exec(pathname)
	if (m) return { page: 'account', section: 'messages', threadId: m[1] ? Number(m[1]) : null }
	// the Events section: the list, the create form (`new`) and one event's edit page
	m = /^\/account\/events(?:\/(new|\d+))?\/?$/.exec(pathname)
	if (m)
		return {
			page: 'account',
			section: 'events',
			eventRef: m[1] === 'new' ? 'new' : m[1] ? Number(m[1]) : null,
		}
	// one invention's edit page
	m = /^\/account\/inventions\/(\d+)\/?$/.exec(pathname)
	if (m) return { page: 'account', section: 'inventions', inventionId: Number(m[1]) }
	m = /^\/account(?:\/([^/]*))?\/?$/.exec(pathname)
	if (m) {
		const moved = ACCOUNT_MOVED[m[1] ?? '']
		return moved
			? { page: 'redirect', to: moved + search }
			: { page: 'account', section: m[1] ?? '' }
	}
	// Create is part of Account now: old /create links land on the same section there
	m = /^\/create(?:\/([^/]*))?\/?$/.exec(pathname)
	if (m) {
		// uploading a finished item left the website; its old address shows the item makers
		const section = !m[1] ? 'rooms' : m[1] === 'upload' ? 'items' : m[1]
		return { page: 'redirect', to: `/account/${section}${search}` }
	}
	if (pathname === '/login') return { page: 'login', tab: 'login' }
	if (/^\/login\/discord\/?$/.test(pathname)) return { page: 'discordLogin' }
	if (/^\/reset-password\/?$/.test(pathname)) return { page: 'recoverPassword' }
	if (/^\/confirm-email\/?$/.test(pathname)) return { page: 'confirmEmail' }
	if (pathname === '/signup') return { page: 'login', tab: 'signup' }
	if (pathname === '/device') return { page: 'device' }
	if (pathname === '/claim') return { page: 'claim' }
	if (/^\/settings\/recroomstudio\/?$/.test(pathname)) return { page: 'studioAccess' }
	if (/^\/rooms\/?$/.test(pathname)) return { page: 'rooms' }
	if (/^\/download\/?$/.test(pathname)) return { page: 'download' }
	if (/^\/events\/?$/.test(pathname)) return { page: 'events' }
	// `/events/<id>` or `/events/<name-slug>-<id>` (lib/links.ts): the id is the trailing number
	m = /^\/events\/(?:[^/]*-)?(\d+)\/?$/.exec(pathname)
	if (m) return { page: 'event', id: Number(m[1]) }
	if (pathname === '/stats') return { page: 'stats' }
	if (/^\/help\/?$/.test(pathname)) return { page: 'help' }
	m = /^\/help\/c\/([a-z0-9-]+)\/?$/.exec(pathname)
	if (m) return { page: 'helpCategory', id: m[1]! }
	m = /^\/help\/([a-z0-9-]+)\/?$/.exec(pathname)
	if (m) return { page: 'helpArticle', slug: m[1]! }
	m = new RegExp(`^/d/store/customavataritem/(${UUID})/?$`, 'i').exec(pathname)
	if (m) return { page: 'item', id: m[1]!.toLowerCase() }
	m = /^\/d\/store\/invention\/(\d+)\/?$/i.exec(pathname)
	if (m) return { page: 'invention', id: Number(m[1]) }
	m = /^\/image\/(\d+)\/?$/.exec(pathname)
	if (m) return { page: 'image', id: Number(m[1]) }
	m = /^\/u\/([^/]+)\/?$/.exec(pathname)
	if (m) return { page: 'profile', username: safeDecode(m[1]!) }
	m = /^\/rooms\/(\d+)\/?$/.exec(pathname)
	if (m) return { page: 'room', id: Number(m[1]) }
	// `/rooms/<Name>`: the room's unique name (lib/links.ts)
	m = /^\/rooms\/([^/]+)\/?$/.exec(pathname)
	if (m) return { page: 'room', id: 0, name: safeDecode(m[1]!).replace(/^\^/, '') }
	m = /^\/messages(?:\/(\d+))?\/?$/.exec(pathname)
	// where Messages used to live
	if (m) return { page: 'redirect', to: `/account/messages${m[1] ? `/${m[1]}` : ''}` }
	m = /^\/clubs\/(\d+)\/?$/.exec(pathname)
	if (m) return { page: 'club', id: Number(m[1]) }
	return { page: 'home' }
}
