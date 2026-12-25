import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, pickOption, renderWith, signedIn } from '@/test/utils'

import { needsMet, pageAvailable, PLACES, placesFor, RECORD_NEEDS, SECTION_NEEDS } from './routes'
import StaffApp from './StaffApp'

import type { Recorded } from '@/test/utils'
import type { StaffRoute } from './routes'

/**
 * The staff site: only the pages the www worker can back exist, moderators get the
 * moderation places, and every page calls RecFlare's routes.
 */

const dev = () => signedIn(['developer', 'moderator'], { accountId: 7, username: 'dev' })
const mod = () => signedIn(['moderator'], { accountId: 8, username: 'mo' })
const DEV = { developer: true }
const MOD = { developer: false }

const sent = (calls: Recorded[], method: string, url: string) =>
	calls.filter((c) => c.method === method && c.url === url)

type Answer = { status?: number; json?: unknown } | undefined

/** RecFlare's routes, answered the way its handlers do. */
function api(extra: (r: Recorded) => Answer = () => undefined) {
	return mockFetch((r) => {
		const hit = extra(r)
		if (hit) return hit
		const { url, method } = r
		if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
			return { json: [{ accountId: 3, username: 'bob', displayName: 'Bob' }] }
		if (url === `${HOSTS.accounts}/account/3/bio`) return { json: { bio: 'hi' } }
		if (url === '/api/staff/players/3')
			return { json: { playerId: 3, reports: [], warnings: [], activeBan: null, blockedBy: null } }
		if (url === '/api/staff/players/3/linked')
			return { json: { playerId: 3, arms: { ip: false, platform: false }, self: null, linked: [] } }
		if (url.startsWith('/api/staff/reports/top-reported'))
			return {
				json: [
					{
						playerId: 3,
						reports: 5,
						distinctReporters: 4,
						lastReportAt: '2026-12-12T10:00:00Z',
						bannedNow: false,
					},
				],
			}
		if (url.startsWith('/api/staff/reports?')) return { json: { reports: [], total: 0 } }
		if (method === 'POST' && url === '/api/staff/players/3/username-changes')
			return { json: { playerId: 3, availableUsernameChanges: 2 } }
		if (method === 'POST' && url === '/api/staff/players/3/clear-dorm')
			return { json: { playerId: 3, previousSaveId: 10, saveId: 11 } }
		if (method === 'POST' && url === '/api/staff/players/3/clear-ips')
			return { json: { playerId: 3, cleared: 4 } }
		if (method === 'POST' && url === '/api/staff/players/3/mark-images-invisible')
			return { json: { playerId: 3, marked: 6 } }
		if (method === 'POST' && url === '/api/staff/players/3/clear-password')
			return { json: { playerId: 3, hadPassword: true } }
		if (method === 'PUT' && url === `${HOSTS.accounts}/account/3/username`)
			return { json: { value: { username: 'robert' } } }
		return undefined
	})
}

describe('per-page needs (routes.ts)', () => {
	it('names every section of every place, and every record page', () => {
		const hrefs = Object.values(PLACES).flatMap((p) => p.sections.map((s) => s.href))
		expect(Object.keys(SECTION_NEEDS).sort()).toEqual([...hrefs].sort())
		const records: Array<StaffRoute['page']> = ['reports', 'ban', 'player', 'room']
		for (const page of records) expect(RECORD_NEEDS[page]).toBeDefined()
	})

	it('every page calls only routes RecFlare serves', () => {
		for (const n of [...Object.values(SECTION_NEEDS), ...Object.values(RECORD_NEEDS)])
			expect(needsMet(n, DEV)).toBe(true)
		// a page whose route the server lacks would be hidden
		expect(needsMet({ staff: ['GET /no-such-route'], moderator: true }, DEV)).toBe(false)
	})

	it('gives a developer every place and a moderator the moderation places', () => {
		const keys = (a: typeof DEV) => placesFor(a).map(([k]) => k)
		expect(keys(DEV)).toEqual(Object.keys(PLACES))
		expect(keys(MOD)).toEqual(['reports', 'bans', 'players', 'rooms'])
		expect(pageAvailable('/players/3', MOD)).toBe(true)
		expect(pageAvailable('/rooms/9', MOD)).toBe(true)
		expect(pageAvailable('/reports/new', MOD)).toBe(true)
		expect(pageAvailable('/reports/4/ban', MOD)).toBe(true)
		expect(pageAvailable('/access', MOD)).toBe(false)
		expect(pageAvailable('/tokens', MOD)).toBe(false)
		expect(pageAvailable('/access', DEV)).toBe(true)
	})
})

describe('the staff shell', () => {
	it('starts on the first place and lists every place', async () => {
		api()
		renderWith(<StaffApp />, { path: '/', session: dev() })
		const nav = await screen.findByRole('navigation', { name: 'Sections' })
		await waitFor(() => expect(window.location.pathname).toBe('/reports'))
		for (const name of [
			'Reports',
			'Bans',
			'Players',
			'Rooms',
			'Curated lists',
			'Messages',
			'Videos',
			'Tokens',
		])
			expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
		// System (Access) starts folded
		expect(within(nav).getByRole('button', { name: /System/ })).toBeInTheDocument()
	})

	it('shows a short note instead of errors on a page this viewer cannot use', async () => {
		const calls = api()
		renderWith(<StaffApp />, { path: '/access', session: mod() })
		expect(await screen.findByText('Not available on this server')).toBeInTheDocument()
		expect(calls.some((c) => c.url.startsWith('/api/staff/staff-roles'))).toBe(false)
	})

	it('lets a moderator in to the moderation places only', async () => {
		api()
		renderWith(<StaffApp />, { path: '/reports', session: mod() })
		const nav = await screen.findByRole('navigation', { name: 'Sections' })
		for (const name of ['Reports', 'Bans', 'Players', 'Rooms'])
			expect(within(nav).getByRole('link', { name })).toBeInTheDocument()
		expect(within(nav).queryByRole('link', { name: 'Tokens' })).not.toBeInTheDocument()
		expect(within(nav).queryByRole('link', { name: 'Access' })).not.toBeInTheDocument()
	})

	it("sends the previous client's /moderation addresses on to their pages", async () => {
		api()
		renderWith(<StaffApp />, { path: '/moderation/search', session: mod() })
		await waitFor(() => expect(window.location.pathname).toBe('/reports/all'))
	})
})

describe('reports', () => {
	it('lists the most reported players from top-reported', async () => {
		const calls = api()
		renderWith(<StaffApp />, { path: '/reports', session: mod() })
		expect(await screen.findByRole('link', { name: '@bob' })).toBeInTheDocument()
		expect(
			sent(calls, 'GET', '/api/staff/reports/top-reported?sinceDays=3&minReports=3')
		).toHaveLength(1)
		expect(calls.some((c) => c.url.startsWith('/api/staff/cases'))).toBe(false)
		expect(calls.some((c) => c.url === '/api/staff/reports?kind=player&take=25&skip=0')).toBe(true)
	})

	it("files a report through the game's own endpoint, then opens its ban page", async () => {
		const calls = api((r) =>
			r.url === `${HOSTS.api}/api/PlayerReporting/v3/create`
				? { json: { value: { id: 77 } } }
				: r.url === '/api/staff/reports/77'
					? { status: 404, json: {} }
					: undefined
		)
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/reports/new', session: mod() })
		await user.type(await screen.findByLabelText('Player'), '3')
		await user.type(screen.getByLabelText('What happened'), 'Spawn camping')
		await user.click(screen.getByRole('button', { name: /File and continue/ }))
		await waitFor(() => expect(window.location.pathname).toBe('/reports/77/ban'))
		const filed = sent(calls, 'POST', `${HOSTS.api}/api/PlayerReporting/v3/create`)[0]!
		expect(filed.body).toEqual({
			PlayerIdReported: '3',
			ReportCategory: '6',
			Details: 'Spawn camping',
		})
		expect(sent(calls, 'POST', '/api/staff/reports')).toHaveLength(0)
	})
})

describe('the player page', () => {
	it("builds the page from RecFlare's routes, not the record editor", async () => {
		const calls = api()
		renderWith(<StaffApp />, { path: '/players/3', session: mod() })
		expect(await screen.findByRole('heading', { name: 'Bob' })).toBeInTheDocument()
		expect(await screen.findByText('Not banned.')).toBeInTheDocument()
		expect(calls.some((c) => c.url.startsWith('/api/staff/records/'))).toBe(false)
		// a moderator doesn't get the developer tabs
		expect(screen.queryByRole('tab', { name: 'Gifts' })).not.toBeInTheDocument()
		expect(screen.getByRole('tab', { name: 'Account' })).toBeInTheDocument()
	})

	it('runs the account fixes, the destructive ones after a confirm', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/players/3?tab=account', session: mod() })
		await user.click(await screen.findByRole('button', { name: 'Add one' }))
		await waitFor(() =>
			expect(sent(calls, 'POST', '/api/staff/players/3/username-changes')).toHaveLength(1)
		)
		for (const [button, url] of [
			['Clear dorm', '/api/staff/players/3/clear-dorm'],
			['Clear IPs', '/api/staff/players/3/clear-ips'],
			['Hide all images', '/api/staff/players/3/mark-images-invisible'],
			['Clear password', '/api/staff/players/3/clear-password'],
		] as const) {
			await user.click(screen.getByRole('button', { name: button }))
			const confirm = await screen.findByRole('alertdialog')
			expect(sent(calls, 'POST', url)).toHaveLength(0)
			await user.click(within(confirm).getByRole('button', { name: button }))
			await waitFor(() => expect(sent(calls, 'POST', url)).toHaveLength(1))
			await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
		}
	})

	it('renames through {accounts}, addressed by id', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/players/3?tab=account', session: mod() })
		const field = await screen.findByLabelText('Username')
		await user.clear(field)
		await user.type(field, 'robert')
		await user.click(screen.getByRole('button', { name: 'Save names' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', `${HOSTS.accounts}/account/3/username`)[0]?.body).toEqual({
				username: 'robert',
			})
		)
		expect(calls.some((c) => c.url.endsWith('/names'))).toBe(false)
	})

	it("shows a refused rename's sentence", async () => {
		api((r) =>
			r.method === 'PUT' && r.url === `${HOSTS.accounts}/account/3/username`
				? { json: { error: 'That username is taken.' } }
				: undefined
		)
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/players/3?tab=account', session: mod() })
		const field = await screen.findByLabelText('Username')
		await user.clear(field)
		await user.type(field, 'alice')
		await user.click(screen.getByRole('button', { name: 'Save names' }))
		expect(await screen.findByText('That username is taken.')).toBeInTheDocument()
	})

	it("sets a developer's view: staff role, sandbox and Studio access", async () => {
		const calls = api((r) => {
			if (r.url === '/api/staff/staff-roles')
				return { json: { accounts: [{ accountId: 3, username: 'bob', role: 'moderator' }] } }
			if (r.url === '/api/staff/account-flags?flag=isSandbox') return { json: { accounts: [] } }
			if (r.url.startsWith('/api/staff/studio-access?kind=')) return { json: { accounts: [] } }
			if (r.method === 'PUT' && r.url === '/api/staff/account-flags')
				return { json: { accountId: 3, isSandbox: true, changed: ['isSandbox'] } }
			if (r.method === 'PUT' && r.url === '/api/staff/players/3/staff-role')
				return { json: { accountId: 3, role: null } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/players/3?tab=access', session: dev() })
		await user.click(await screen.findByRole('switch', { name: 'Sandbox account' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', '/api/staff/account-flags')[0]?.body).toEqual({
				accountId: 3,
				isSandbox: true,
			})
		)
		await pickOption(user, screen.getByLabelText('Staff role'), 'Not staff')
		await user.click(screen.getByRole('button', { name: 'Save role' }))
		const confirm = await screen.findByRole('alertdialog')
		await user.click(within(confirm).getByRole('button', { name: 'Save role' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', '/api/staff/players/3/staff-role')[0]?.body).toEqual({
				role: null,
			})
		)
		expect(calls.some((c) => /\/studio-access\/3\/(access|permissions)/.test(c.url))).toBe(false)
	})
})

describe('the room page', () => {
	const room = {
		RoomId: 9,
		Name: 'Orbit',
		CreatorAccountId: 3,
		Accessibility: 1,
		ExcludeFromLists: false,
		ExcludeFromSearch: false,
	}
	function roomApi() {
		return api((r) => {
			if (r.url === `${HOSTS.rooms}/rooms?id=9`) return { json: room }
			if (r.method === 'PUT' && r.url === `${HOSTS.rooms}/rooms/9/exclude`)
				return {
					json: {
						success: true,
						error: '',
						value: { ...room, ExcludeFromLists: true, ExcludeFromSearch: true },
					},
				}
			if (r.method === 'PUT' && r.url === `${HOSTS.rooms}/rooms/9/accessibility`)
				return { json: { success: true, error: '', value: { ...room, Accessibility: 0 } } }
			if (r.method === 'POST' && r.url === 'https://match.test/room/9/instances/clear')
				return { json: { deleted: [1, 2], players: [{ playerId: 3, roomInstanceId: 5 }] } }
			return undefined
		})
	}

	it('unlists, unpublishes and clears instances on the game services', async () => {
		const calls = roomApi()
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/rooms/9', session: mod() })
		await user.click(await screen.findByRole('switch', { name: 'Listed' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', `${HOSTS.rooms}/rooms/9/exclude`)[0]?.body).toEqual({
				excluded: 'true',
			})
		)
		await user.click(screen.getByRole('button', { name: 'Unpublish' }))
		await user.click(
			within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Unpublish' })
		)
		await waitFor(() =>
			expect(sent(calls, 'PUT', `${HOSTS.rooms}/rooms/9/accessibility`)[0]?.body).toEqual({
				accessibility: '0',
			})
		)
		await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
		await user.click(screen.getByRole('button', { name: 'Clear instances' }))
		await user.click(
			within(await screen.findByRole('alertdialog')).getByRole('button', {
				name: 'Clear instances',
			})
		)
		await waitFor(() =>
			expect(sent(calls, 'POST', 'https://match.test/room/9/instances/clear')).toHaveLength(1)
		)
		// a moderator can't delete a room
		expect(screen.queryByRole('button', { name: /Delete room/ })).not.toBeInTheDocument()
		expect(calls.some((c) => c.url.includes('/moderation'))).toBe(false)
	})

	it('gives a developer the delete, behind a confirm', async () => {
		const calls = roomApi()
		renderWith(<StaffApp />, { path: '/rooms/9', session: dev() })
		expect(await screen.findByRole('button', { name: /Delete room/ })).toBeInTheDocument()
		expect(sent(calls, 'DELETE', `${HOSTS.rooms}/rooms/9`)).toHaveLength(0)
	})
})

describe('developer pages', () => {
	it('edits a curated list: rooms and style in one PUT', async () => {
		const calls = api((r) => {
			if (r.url === '/api/staff/lists')
				return { json: { rows: [{ slug: 'staffpicks', title: 'Featured This Week' }] } }
			if (r.url === '/api/staff/lists/staffpicks' && r.method === 'GET')
				return {
					json: {
						rooms: [
							{ roomId: 1, name: 'One', imageName: null, accessibility: 1, missing: false },
							{ roomId: 2, name: 'Two', imageName: null, accessibility: 1, missing: false },
						],
						style: 'standard',
					},
				}
			if (r.url === '/api/staff/lists/staffpicks' && r.method === 'PUT')
				return { json: { rooms: [], style: 'large' } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/lists', session: dev() })
		await user.click(await screen.findByRole('button', { name: 'Move room #2 up' }))
		await pickOption(user, screen.getByLabelText('Style'), 'Large cards')
		await user.click(screen.getByRole('button', { name: 'Save' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', '/api/staff/lists/staffpicks')[0]?.body).toEqual({
				roomIds: [2, 1],
				style: 'large',
			})
		)
		expect(calls.some((c) => c.url.startsWith('/api/staff/discovery'))).toBe(false)
	})

	it('switches your own sandbox and lists sandbox accounts', async () => {
		const calls = api((r) => {
			if (r.url === '/api/staff/sandbox' && r.method === 'GET') return { json: { sandbox: false } }
			if (r.url === '/api/staff/sandbox' && r.method === 'PUT')
				return { json: { sandbox: true, changed: true } }
			if (r.url.startsWith('/api/staff/account-flags?flag=')) return { json: { accounts: [] } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/access/sandbox', session: dev() })
		expect(await screen.findByRole('tab', { name: 'Sandbox' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		await waitFor(() =>
			expect(sent(calls, 'GET', '/api/staff/account-flags?flag=isSandbox')).toHaveLength(1)
		)
		await user.click(await screen.findByRole('switch', { name: 'Use the sandbox servers' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', '/api/staff/sandbox')[0]?.body).toEqual({ sandbox: true })
		)
	})

	/** The titled card a list sits in. */
	const panel = (title: string) =>
		screen
			.getByText(title, { selector: '[data-slot="card-title"]' })
			.closest<HTMLElement>('[data-slot="card"]')!

	it('keeps each access list on its own tab', async () => {
		const flagsAsked = (calls: Recorded[]) =>
			calls
				.filter((c) => c.url.startsWith('/api/staff/account-flags?flag='))
				.map((c) => c.url.split('=')[1])
		const lists = () =>
			api((r) => (r.url.startsWith('/api/staff/') ? { json: { accounts: [] } } : undefined))

		// Programs is the partner list alone now.
		let calls = lists()
		let view = renderWith(<StaffApp />, { path: '/access/programs', session: dev() })
		await waitFor(() => expect(flagsAsked(calls)).toEqual(['isInfluencer']))
		expect(panel('Influencers')).toBeInTheDocument()
		expect(screen.queryByText('Art Team')).toBeNull()
		expect(screen.queryByRole('switch', { name: 'Use the sandbox servers' })).toBeNull()
		view.unmount()

		calls = lists()
		view = renderWith(<StaffApp />, { path: '/access/misc', session: dev() })
		expect(await screen.findByRole('tab', { name: 'Misc staff perms' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		await waitFor(() => expect(flagsAsked(calls)).toEqual(['isArtTeam']))
		expect(panel('Art Team')).toBeInTheDocument()
		view.unmount()

		// A moderator gets none of them.
		for (const path of ['/access/broadcasting', '/access/sandbox', '/access/misc'])
			expect(pageAvailable(path, MOD)).toBe(false)
	})

	it('grants the two event-broadcasting roles from their own tab', async () => {
		const calls = api((r) => {
			if (r.url.startsWith('/api/staff/account-flags?flag=')) return { json: { accounts: [] } }
			if (r.url === `${HOSTS.accounts}/account/username/caster`) return { json: { accountId: 31 } }
			if (r.url === '/api/staff/account-flags' && r.method === 'PUT') return { json: {} }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/access/broadcasting', session: dev() })
		expect(await screen.findByRole('tab', { name: 'Event broadcasting' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		await waitFor(() =>
			expect(sent(calls, 'GET', '/api/staff/account-flags?flag=isGuestBroadcaster')).toHaveLength(1)
		)
		const host = panel('Broadcast events')
		const guest = panel('Guest broadcasters')

		await user.type(within(host).getByLabelText('Add a person'), '@caster')
		await user.click(within(host).getByRole('button', { name: 'Add' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', '/api/staff/account-flags')[0]?.body).toEqual({
				accountId: 31,
				isEventBroadcaster: true,
			})
		)
		await user.type(within(guest).getByLabelText('Add a person'), 'caster')
		await user.click(within(guest).getByRole('button', { name: 'Add' }))
		await waitFor(() =>
			expect(sent(calls, 'PUT', '/api/staff/account-flags')[1]?.body).toEqual({
				accountId: 31,
				isGuestBroadcaster: true,
			})
		)
		expect(await within(guest).findByText('@caster is now a guest broadcaster.')).toBeVisible()
	})

	it('runs the supporter bonus after a confirm, and the role sync', async () => {
		const calls = api((r) => {
			if (r.url === '/api/staff/discord-roles/supporter-gift')
				return { json: { skipped: false, roles: 2, links: 5, granted: 5, tokens: 2500, failed: 0 } }
			if (r.url === '/api/staff/discord-roles/sync')
				return {
					json: { skipped: false, refreshed: 9, changed: 1, gone: 0, failed: 0, halted: null },
				}
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/tokens', session: dev() })
		await user.click(await screen.findByRole('button', { name: 'Pay supporters now' }))
		const confirm = await screen.findByRole('alertdialog')
		expect(sent(calls, 'POST', '/api/staff/discord-roles/supporter-gift')).toHaveLength(0)
		await user.click(within(confirm).getByRole('button', { name: 'Pay supporters' }))
		expect(
			(await screen.findAllByText(/Sent 5 gift boxes for 2,500 tokens/)).length
		).toBeGreaterThan(0)
		await user.click(screen.getByRole('button', { name: 'Refresh roles now' }))
		expect(
			await screen.findByText(/Refreshed 9 links, 1 changed, 0 left the server/)
		).toBeInTheDocument()
		expect(sent(calls, 'POST', '/api/staff/discord-roles/sync')).toHaveLength(1)
	})
})
