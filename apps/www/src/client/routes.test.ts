import { describe, expect, it } from 'vitest'

import { signedIn } from '@/test/utils'

import { isStaffHost, isStaffPath, parseConfig, recflareGaps } from './lib/config'
import { accountSection } from './site/account'
import { matchSiteRoute, staffRedirectTarget } from './site/routes'
import { matchStaffRoute, movedTo, placeOf, staffGate } from './staff/routes'

describe('which site', () => {
	it('is the staff site on admin.*', () => {
		expect(isStaffHost('admin.example.test')).toBe(true)
		expect(isStaffHost('ADMIN.example.org')).toBe(true)
		expect(isStaffHost('www.example.test')).toBe(false)
		expect(isStaffHost('badmin.example.org')).toBe(false)
		expect(isStaffPath('/admin')).toBe(true)
		expect(isStaffPath('/admin/players/2')).toBe(true)
		expect(isStaffPath('/administer')).toBe(false)
	})
})

describe('player site routes', () => {
	const cases: Array<[string, unknown]> = [
		['/', { page: 'home' }],
		['/nowhere', { page: 'home' }],
		['/account', { page: 'account', section: '' }],
		['/account/email', { page: 'account', section: 'email' }],
		['/login', { page: 'login', tab: 'login' }],
		['/signup', { page: 'login', tab: 'signup' }],
		['/device', { page: 'device' }],
		['/claim', { page: 'claim' }],
		['/settings/recroomstudio', { page: 'studioAccess' }],
		['/settings/recroomstudio/', { page: 'studioAccess' }],
		['/rooms', { page: 'rooms' }],
		['/rooms/', { page: 'rooms' }],
		['/events', { page: 'events' }],
		['/events/', { page: 'events' }],
		['/rooms/42', { page: 'room', id: 42 }],
		['/rooms/abc', { page: 'room', id: 0, name: 'abc' }],
		['/events/friday-paintball-12', { page: 'event', id: 12 }],
		['/clubs/7', { page: 'club', id: 7 }],
		['/clubs/x', { page: 'home' }],
		['/stats', { page: 'stats' }],
		['/download', { page: 'download' }],
		['/help', { page: 'help' }],
		['/help/', { page: 'help' }],
		['/support', { page: 'home' }],
		['/secure', { page: 'home' }],
		['/reset', { page: 'home' }],
		['/photos', { page: 'home' }],
		['/studio/request-publishing', { page: 'home' }],
		['/help/install-pc', { page: 'helpArticle', slug: 'install-pc' }],
		['/help/c/start', { page: 'helpCategory', id: 'start' }],
		['/help/Bad_Slug', { page: 'home' }],
		['/u/Some%20One', { page: 'profile', username: 'Some One' }],
		[
			'/D/Store/CustomAvatarItem/0F8E2B7C-1111-4222-8333-444455556666/',
			{ page: 'item', id: '0f8e2b7c-1111-4222-8333-444455556666' },
		],
		['/d/store/customavataritem/not-a-uuid', { page: 'home' }],
	]
	it.each(cases)('%s', (path, want) => {
		expect(matchSiteRoute(path)).toEqual(want)
	})

	it('sends old Create and moved addresses into Account, query kept', () => {
		for (const [from, to] of [
			['/account/profile', '/account'],
			['/account/avatar-upload', '/account/items'],
			['/create/upload', '/account/items'],
			['/create', '/account/rooms'],
			['/create/shirt', '/account/shirt'],
			['/create/studio', '/account/studio'],
		])
			expect(matchSiteRoute(from!)).toEqual({ page: 'redirect', to })
		expect(matchSiteRoute('/create/items', '?x=1')).toEqual({
			page: 'redirect',
			to: '/account/items?x=1',
		})
		expect(matchSiteRoute('/account/inventions')).toEqual({
			page: 'account',
			section: 'inventions',
		})
	})

	it('sends old staff urls to the staff site', () => {
		expect(staffRedirectTarget('/moderation/bans', '?x=1')).toBe('/moderation/bans?x=1')
		expect(staffRedirectTarget('/moderation', '')).toBe('/moderation')
		expect(staffRedirectTarget('/account', '')).toBeNull()
		expect(matchSiteRoute('/moderation/search').page).toBe('staffRedirect')
	})

	it('account sections: unknown → Profile, perks only when enabled', () => {
		expect(accountSection('', true)).toBe('profile')
		expect(accountSection('photos', false)).toBe('photos')
		expect(accountSection('bogus', true)).toBe('profile')
		expect(accountSection('benefits', false)).toBe('profile')
		expect(accountSection('benefits', true)).toBe('benefits')
	})
})

describe('staff site routes', () => {
	const cases: Array<[string, unknown]> = [
		['/reports', { page: 'reports', view: 'players' }],
		['/reports/rooms', { page: 'reports', view: 'rooms' }],
		['/reports/all', { page: 'reports', view: 'all' }],
		['/reports/new', { page: 'reports', view: 'new' }],
		['/reports/5/ban', { page: 'ban', reportId: 5 }],
		['/bans', { page: 'bans' }],
		['/players', { page: 'players' }],
		['/players/3', { page: 'player', id: 3 }],
		['/rooms', { page: 'roomSearch' }],
		['/rooms/77/', { page: 'room', id: 77 }],
		['/lists', { page: 'curatedLists' }],
		['/messages', { page: 'broadcasts' }],
		['/videos', { page: 'videos' }],
		['/tokens', { page: 'tokenDrops' }],
		['/access', { page: 'staffRoles' }],
		['/access/programs', { page: 'programs' }],
		['/access/studio', { page: 'studioAccess' }],
		['/', { page: 'notFound' }],
		['/nope', { page: 'notFound' }],
	]
	it.each(cases)('%s', (path, want) => {
		expect(matchStaffRoute(path)).toEqual(want)
	})

	it('lights the place a record belongs to', () => {
		expect(placeOf('/reports/5/ban')).toBe('reports')
		expect(placeOf('/players/3')).toBe('players')
		expect(placeOf('/access/studio')).toBe('access')
		expect(placeOf('/')).toBeNull()
		expect(placeOf('/nope')).toBeNull()
	})

	// The previous client's staff addresses, which saved links and the game still use.
	const moves: Array<[string, string]> = [
		['/moderation', '/reports'],
		['/moderation/room', '/reports/rooms'],
		['/moderation/search?banned=1&skip=25', '/reports/all?banned=1&skip=25'],
		['/moderation/new?player=%40bob', '/reports/new?player=%40bob'],
		['/moderation/bans', '/bans'],
		['/moderation/whatever', '/reports'],
		['/moderation/reports/5/ban', '/reports/5/ban'],
		['/moderation/players/12', '/players/12?tab=moderation'],
		['/moderation/players/12?tab=gifts', '/players/12?tab=gifts'],
	]
	it.each(moves)('moved: %s', (from, to) => {
		const [path, search] = from.split('?')
		expect(movedTo(path!, search ? `?${search}` : '')).toBe(to)
		// and where it goes is a real page that doesn't move again
		const [p, q] = to.split('?')
		expect(matchStaffRoute(p!).page).not.toBe('notFound')
		expect(movedTo(p!, q ? `?${q}` : '')).toBeNull()
	})

	it('gates in order: login, loading, sign-in, staff only', () => {
		expect(staffGate({ status: 'unknown' }, '/login', '')).toEqual({ kind: 'login' })
		expect(staffGate({ status: 'unknown' }, '/tokens', '')).toEqual({ kind: 'loading' })
		expect(staffGate({ status: 'signedOut' }, '/rooms/3', '?a=1')).toEqual({
			kind: 'toLogin',
			next: '/rooms/3?a=1',
		})
		expect(staffGate(signedIn([]), '/moderation', '')).toEqual({ kind: 'notStaff' })
		// moderators get in, as the previous client's /moderation let them in; each page decides the rest
		for (const path of ['/tokens', '/', '/moderation', '/moderation/players/3'])
			expect(staffGate(signedIn(['moderator']), path, '')).toEqual({ kind: 'ok' })
		expect(staffGate(signedIn(['developer']), '/tokens', '')).toEqual({ kind: 'ok' })
	})
})

describe('recflareGaps', () => {
	const base = (api: string) => parseConfig({ hosts: { api } })
	it('puts the staff site under /admin on a stack with no admin host', () => {
		const c = base('https://beta.api.example.net')
		expect(recflareGaps(c, 'https://beta.example.net', false).hosts).toMatchObject({
			www: 'https://beta.example.net',
			admin: 'https://beta.example.net/admin',
			clubs: 'https://beta.clubs.example.net',
		})
	})
	it('keeps an admin. host and the hosts the server sent', () => {
		const c = base('https://api.recflare.net')
		expect(recflareGaps(c, 'https://admin.recflare.net', true).hosts).toMatchObject({
			www: 'https://recflare.net',
			admin: 'https://admin.recflare.net',
		})
		const given = parseConfig({ hosts: { api: 'https://api.x.test', www: 'https://w.x.test' } })
		expect(recflareGaps(given, 'https://elsewhere.test', false).hosts.www).toBe('https://w.x.test')
	})
})

describe('invention edit route', () => {
	it('opens one invention under the Inventions section', () => {
		expect(matchSiteRoute('/account/inventions/12')).toEqual({
			page: 'account',
			section: 'inventions',
			inventionId: 12,
		})
		expect(matchSiteRoute('/account/inventions')).toEqual({
			page: 'account',
			section: 'inventions',
		})
	})
})
