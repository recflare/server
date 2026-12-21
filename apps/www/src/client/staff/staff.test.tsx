import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, pickOption, renderWith, signedIn } from '@/test/utils'

import { matchStaffRoute, movedTo, PLACES } from './routes'
import StaffApp from './StaffApp'

const report = {
	id: 5,
	reporter_player_id: 2,
	reported_player_id: 3,
	report_category: 2,
	details: 'was rude',
	room_id: null,
	room_instance_type: null,
	created_at: '2026-09-25T13:04:00Z',
	banned: 0,
	ban_expires: null,
	event_id: null,
	invention_id: null,
	custom_avatar_item_id: null,
	banned_by_player_id: null,
	banned_at: null,
	chat_message_id: null,
	image_id: null,
	unbanned_by_player_id: null,
	unbanned_at: null,
}

function staffApi(
	extra: (
		url: string,
		method: string,
		body: unknown
	) => { status?: number; json?: unknown } | undefined = () => undefined
) {
	return mockFetch(({ url, method, body }) => {
		const hit = extra(url, method, body)
		if (hit) return hit
		if (url.startsWith(`${HOSTS.accounts}/account/bulk`)) {
			return {
				json: [
					{ accountId: 3, username: 'bob', displayName: 'Bob' },
					{ accountId: 2, username: 'ann', displayName: 'Ann' },
				],
			}
		}
		if (url.endsWith('/api/staff/reports/top-reported?sinceDays=30&minReports=3'))
			return { json: [] }
		if (url.endsWith('/api/staff/reports/5')) return { json: report }
		if (url.endsWith('/api/staff/players/3/linked'))
			return { json: { arms: { ip: false, platform: false }, linked: [] } }
		return undefined
	})
}

describe('staff site gates', () => {
	it('sends a signed-out visitor to sign in, keeping the path', async () => {
		renderWith(<StaffApp />, { path: '/features?x=1' })
		await waitFor(() => expect(window.location.pathname).toBe('/login'))
		expect(new URLSearchParams(window.location.search).get('next')).toBe('/features?x=1')
		expect(await screen.findByText('RecFlare Staff sign-in')).toBeInTheDocument()
		// signup is forced off on the staff site
		expect(screen.queryByRole('tab', { name: 'Create account' })).not.toBeInTheDocument()
	})

	it('shows a staff-only card to a player without a staff role', () => {
		renderWith(<StaffApp />, {
			path: '/',
			session: signedIn([], { username: 'pat' }),
		})
		expect(screen.getByText('Staff only')).toBeInTheDocument()
		expect(screen.getByText('@pat')).toBeInTheDocument()
		expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument()
		expect(screen.queryByRole('navigation', { name: 'Sections' })).not.toBeInTheDocument()
	})

	it('lets a moderator in, as RecFlare does', async () => {
		mockFetch(() => ({ json: {} }))
		renderWith(<StaffApp />, {
			path: '/bans',
			session: signedIn(['moderator'], { username: 'mo' }),
		})
		expect(await screen.findByRole('navigation', { name: 'Sections' })).toBeInTheDocument()
		expect(screen.queryByText('Staff only')).not.toBeInTheDocument()
	})

	it('gives a developer every section', async () => {
		mockFetch(() => ({ json: {} }))
		renderWith(<StaffApp />, { path: '/', session: signedIn(['developer']) })
		const nav = await screen.findByRole('navigation', { name: 'Sections' })
		// every group starts unfolded
		expect(within(nav).getByRole('button', { name: 'System' })).toHaveAttribute(
			'aria-expanded',
			'true'
		)
		for (const { title, sections } of Object.values(PLACES)) {
			expect(within(nav).getByRole('link', { name: title })).toHaveAttribute(
				'href',
				sections[0]!.href
			)
		}
		await waitFor(() => expect(window.location.pathname).toBe('/reports'))
		expect(within(nav).getByRole('link', { name: 'Reports' })).toHaveAttribute(
			'aria-current',
			'page'
		)
	})
})

describe('staff navigation (regrouped 2026-10-22)', () => {
	it('groups the sidebar by job, and puts the sections of a place on its page', async () => {
		mockFetch(() => ({ json: {} }))
		renderWith(<StaffApp />, {
			path: '/access/programs',
			session: signedIn(['developer']),
		})
		const nav = await screen.findByRole('navigation', { name: 'Sections' })
		for (const group of ['Review', 'Library', 'In the game', 'System'])
			expect(within(nav).getByRole('heading', { name: group })).toBeInTheDocument()
		expect(within(nav).getByRole('link', { name: 'Access' })).toHaveAttribute(
			'aria-current',
			'page'
		)
		expect(within(nav).queryByRole('link', { name: 'Programs' })).toBeNull()
		expect(screen.getByRole('heading', { level: 1, name: 'Access' })).toBeInTheDocument()
		expect(screen.getByRole('tab', { name: 'Programs' })).toHaveAttribute('aria-selected', 'true')
		await userEvent.click(screen.getByRole('tab', { name: 'Studio' }))
		expect(window.location.pathname).toBe('/access/studio')
	})

	it('every section opens under its place, and no old address is a dead end', () => {
		for (const { sections } of Object.values(PLACES))
			for (const s of sections) {
				expect(matchStaffRoute(s.href)).toEqual(s.route)
				expect(movedTo(s.href, '')).toBeNull()
			}
	})

	it('remembers a group that was opened or closed by hand', async () => {
		mockFetch(() => ({ json: {} }))
		const first = renderWith(<StaffApp />, {
			path: '/',
			session: signedIn(['developer']),
		})
		let nav = await screen.findByRole('navigation', { name: 'Sections' })
		await userEvent.click(within(nav).getByRole('button', { name: 'Review' }))
		first.unmount()
		renderWith(<StaffApp />, { path: '/', session: signedIn(['developer']) })
		nav = await screen.findByRole('navigation', { name: 'Sections' })
		expect(within(nav).queryByRole('link', { name: 'Reports' })).toBeNull()
		localStorage.clear()
	})

	it('hides and shows the sidebar', async () => {
		mockFetch(() => ({ json: {} }))
		renderWith(<StaffApp />, { path: '/', session: signedIn(['developer']) })
		await userEvent.click(await screen.findByRole('button', { name: 'Hide sidebar' }))
		expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeInTheDocument()
		localStorage.clear()
	})
})

describe('player history tabs', () => {
	const history = (url: string) => {
		if (url.endsWith('/api/staff/players/3'))
			return {
				json: { playerId: 3, reports: [report], warnings: [], activeBan: null },
			}
		return undefined
	}

	it('shows the reports and a pre-filled File a report link', async () => {
		staffApi(history)
		renderWith(<StaffApp />, {
			path: '/moderation/players/3',
			session: signedIn(['developer']),
		})
		expect(await screen.findByText('was rude')).toBeInTheDocument()
		const fileReport = screen
			.getAllByRole('link', { name: /File a report/ })
			.map((a) => a.getAttribute('href'))
		// the header button pre-fills the player
		expect(fileReport).toEqual(['/reports/new?player=%40bob'])
	})

	it('opens the tab the URL names', async () => {
		staffApi(history)
		const user = userEvent.setup()
		renderWith(<StaffApp />, {
			path: '/moderation/players/3?tab=account',
			session: signedIn(['developer']),
		})
		expect(await screen.findByRole('tab', { name: 'Account' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		expect(window.location.pathname).toBe('/players/3')
		expect(window.location.search).toBe('?tab=account')
		expect(screen.queryByText('was rude')).not.toBeInTheDocument()
		await user.click(screen.getByRole('tab', { name: 'Moderation' }))
		expect(await screen.findByText('was rude')).toBeInTheDocument()
		expect(window.location.search).toBe('?tab=moderation')
	})
})

describe('ban dialog', () => {
	it('validates a custom length and sends hours', async () => {
		const calls = staffApi((url, method) =>
			url.endsWith('/api/staff/reports/5/ban') && method === 'POST'
				? { json: { ...report, banned: 1 } }
				: undefined
		)
		const user = userEvent.setup()
		renderWith(<StaffApp />, {
			path: '/moderation/reports/5/ban',
			session: signedIn(['developer']),
		})
		expect(await screen.findByText('Ban @bob')).toBeInTheDocument()
		await pickOption(user, screen.getByLabelText('Length'), 'Custom…')
		const amount = screen.getByLabelText('Amount')
		await user.type(amount, '0')
		await user.click(screen.getByRole('button', { name: 'Apply ban' }))
		expect(screen.getByRole('alert')).toHaveTextContent(/greater than zero/)
		expect(calls.some((c) => c.method === 'POST')).toBe(false)

		await user.clear(amount)
		await user.type(amount, '2')
		await pickOption(user, screen.getByLabelText('Unit'), 'Days')
		await user.click(screen.getByRole('button', { name: 'Apply ban' }))
		await waitFor(() => expect(window.location.pathname).toBe('/players/3'))
		const post = calls.find((c) => c.method === 'POST')!
		expect(post.url).toBe('/api/staff/reports/5/ban')
		expect(post.body).toEqual({ banned: true, hours: 48 })
	})

	it('defaults to 7 days and sends permanent explicitly', async () => {
		const calls = staffApi((url, method) =>
			url.endsWith('/ban') && method === 'POST' ? { json: report } : undefined
		)
		const user = userEvent.setup()
		renderWith(<StaffApp />, {
			path: '/moderation/reports/5/ban',
			session: signedIn(['developer']),
		})
		const length = await screen.findByLabelText('Length')
		expect(length).toHaveTextContent('7 days')
		await pickOption(user, length, 'Permanent')
		await user.click(screen.getByRole('button', { name: 'Apply ban' }))
		await waitFor(() => expect(calls.some((c) => c.method === 'POST')).toBe(true))
		expect(calls.find((c) => c.method === 'POST')!.body).toEqual({
			banned: true,
			permanent: true,
		})
	})

	it('refuses to re-ban a report that is already banned', async () => {
		staffApi((url) =>
			url.endsWith('/api/staff/reports/5') ? { json: { ...report, banned: 1 } } : undefined
		)
		renderWith(<StaffApp />, {
			path: '/moderation/reports/5/ban',
			session: signedIn(['developer']),
		})
		expect(await screen.findByText('@bob is already banned')).toBeInTheDocument()
		expect(screen.getByText(/permanently/)).toBeInTheDocument()
		expect(screen.queryByLabelText('Length')).not.toBeInTheDocument()
	})
})

describe('ban dialog: report details', () => {
	const botDetails =
		'**Toxic** chat, see:\n\n- first *point*\n- [the log](https://example.com/log)\n\n<script>alert(1)</script>'

	async function open(over: Record<string, unknown>) {
		staffApi((url) =>
			url.endsWith('/api/staff/reports/5') ? { json: { ...report, ...over } } : undefined
		)
		renderWith(<StaffApp />, {
			path: '/moderation/reports/5/ban',
			session: signedIn(['developer']),
		})
		expect(await screen.findByText('Ban @bob')).toBeInTheDocument()
	}

	it('renders the AI moderation bot’s details as formatted markdown', async () => {
		await open({ details: botDetails, details_markdown: true })
		const panel = screen.getByRole('region', { name: 'Report details' })
		expect(within(panel).getByText('Toxic').tagName).toBe('STRONG')
		expect(within(panel).getByText('point').tagName).toBe('EM')
		expect(within(panel).getAllByRole('listitem')).toHaveLength(2)
		const link = within(panel).getByRole('link', { name: 'the log' })
		expect(link).toHaveAttribute('href', 'https://example.com/log')
		expect(link).toHaveAttribute('rel', 'noreferrer noopener')
		// raw HTML in the bot's text stays text, and the raw markers are gone
		expect(panel.querySelector('script')).toBeNull()
		expect(panel).toHaveTextContent('<script>alert(1)</script>')
		expect(panel).not.toHaveTextContent('**Toxic**')
	})

	it('keeps a player’s details literal: no elements, markers still visible', async () => {
		await open({ details: botDetails, details_markdown: false })
		const literal = screen.getByText(/\*\*Toxic\*\* chat/)
		expect(literal).toHaveTextContent('- first *point*')
		expect(literal.children).toHaveLength(0)
		expect(screen.queryByRole('region', { name: 'Report details' })).not.toBeInTheDocument()
		expect(screen.queryByRole('link', { name: 'the log' })).not.toBeInTheDocument()
		expect(document.querySelector('strong, em, script')).toBeNull()
	})

	it('treats a report from an older server (no flag) as plain text', async () => {
		await open({ details: '**x** [y](https://example.com)' })
		expect(screen.getByText(/\*\*x\*\* \[y\]/)).toBeInTheDocument()
		expect(screen.queryByRole('link', { name: 'y' })).not.toBeInTheDocument()
	})

	it('shows no details panel when a flagged report has no details', async () => {
		await open({ details: null, details_markdown: true })
		expect(screen.queryByRole('region', { name: 'Report details' })).not.toBeInTheDocument()
	})
})
