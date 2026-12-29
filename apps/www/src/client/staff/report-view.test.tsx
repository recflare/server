import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { utcMinute } from '@/lib/format'
import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { matchStaffRoute, pageAvailable, RECORD_NEEDS } from './routes'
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

const banned = {
	...report,
	banned: 1,
	banned_by_player_id: 2,
	banned_at: '2026-09-26T10:00:00Z',
	ban_expires: null,
}

const lifted = {
	...report,
	banned_by_player_id: 2,
	banned_at: '2026-09-26T10:00:00Z',
	unbanned_by_player_id: 2,
	unbanned_at: '2026-09-27T10:00:00Z',
}

type Reply = { status?: number; json?: unknown } | undefined

function api(extra: (url: string, method: string, body: unknown) => Reply = () => undefined) {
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
		if (url.startsWith('/api/staff/reports/top-reported')) return { json: [] }
		if (url === '/api/staff/players/3/linked')
			return { json: { arms: { ip: false, platform: false }, linked: [] } }
		return undefined
	})
}

const session = () => signedIn(['developer'])

describe('staff routes: report', () => {
	it('matches /reports/<id> without disturbing its neighbours', () => {
		expect(matchStaffRoute('/reports/5')).toEqual({ page: 'report', reportId: 5 })
		expect(matchStaffRoute('/reports/5/')).toEqual({ page: 'report', reportId: 5 })
		expect(matchStaffRoute('/reports/5/ban')).toEqual({ page: 'ban', reportId: 5 })
		expect(matchStaffRoute('/reports/all')).toEqual({ page: 'reports', view: 'all' })
		expect(matchStaffRoute('/reports/new')).toEqual({ page: 'reports', view: 'new' })
		expect(matchStaffRoute('/reports/x')).toEqual({ page: 'notFound' })
	})

	it('needs the single-report read, and is open to moderators', () => {
		expect(RECORD_NEEDS.report).toEqual({ staff: ['GET /reports/1'], moderator: true })
		expect(pageAvailable('/reports/5', { developer: false })).toBe(true)
	})
})

describe('report page', () => {
	async function open(row: Record<string, unknown> = report) {
		const calls = api((url, method) =>
			url === '/api/staff/reports/5' && method === 'GET' ? { json: row } : undefined
		)
		renderWith(<StaffApp />, { path: '/reports/5', session: session() })
		expect(await screen.findByRole('heading', { name: 'Report #5' })).toBeInTheDocument()
		return calls
	}

	it('shows who, what and when in one column', async () => {
		await open()
		expect(screen.getByText('Harassment')).toBeInTheDocument()
		expect(screen.getByText('Open')).toBeInTheDocument()
		const reporter = await screen.findByRole('link', { name: '@ann' })
		expect(reporter).toHaveAttribute('href', '/players/2?tab=moderation')
		const reported = screen.getAllByRole('link', { name: '@bob' })[0]!
		expect(reported).toHaveAttribute('href', '/players/3?tab=moderation')
		expect(screen.getByText(`${utcMinute(report.created_at)} UTC`)).toBeInTheDocument()
		expect(screen.getByText('Who a ban would also reach')).toBeInTheDocument()
	})

	it('shows a player’s own details as plain text', async () => {
		await open({ ...report, details: '**not bold**' })
		expect(screen.getByText('**not bold**')).toBeInTheDocument()
		expect(screen.queryByRole('region', { name: 'Report details' })).not.toBeInTheDocument()
	})

	it('renders the bot’s details as markdown', async () => {
		await open({ ...report, details: '**Toxic** chat\n\n- one\n- two', details_markdown: true })
		const panel = screen.getByRole('region', { name: 'Report details' })
		expect(within(panel).getByText('Toxic').tagName).toBe('STRONG')
		expect(within(panel).getAllByRole('listitem')).toHaveLength(2)
	})

	it('names the target and links a room', async () => {
		await open({ ...report, room_id: 40, target_room_id: 41, event_id: 9 })
		expect(screen.getByText('Event')).toBeInTheDocument()
		const rooms = screen.getAllByRole('link', { name: /^Room #4[01]$/ })
		expect(rooms.map((a) => a.getAttribute('href'))).toEqual(['/rooms/40', '/rooms/41'])
		expect(screen.getByText('Event #9')).toBeInTheDocument()
	})

	it.each(['moderator', 'developer'])('lets a %s view and delete an invention', async (role) => {
		const user = userEvent.setup()
		let deleted = false
		const calls = api((url, method) => {
			if (url === '/api/staff/reports/5' && method === 'GET')
				return { json: { ...report, invention_id: 9 } }
			if (url === `${HOSTS.api}/api/inventions/v2/batch?id=9`)
				return {
					json: deleted
						? []
						: [{ InventionId: 9, CreatorPlayerId: 3, Name: 'Bad Pad', IsPublished: false }],
				}
			if (url === `${HOSTS.api}/api/inventions/v2/delete`) {
				deleted = true
				return { json: { Success: true } }
			}
			return undefined
		})
		renderWith(<StaffApp />, { path: '/reports/5', session: signedIn([role]) })
		expect(await screen.findByText('Bad Pad')).toBeInTheDocument()
		expect(screen.getByText('Unpublished')).toBeInTheDocument()
		expect(screen.getByRole('link', { name: /View invention/ })).toHaveAttribute(
			'href',
			`${HOSTS.www}/d/store/invention/9`
		)
		expect(
			calls.find((c) => c.url.includes('/inventions/v2/batch'))!.headers.Authorization
		).toMatch(/^Bearer /)
		await user.click(screen.getByRole('button', { name: 'Delete invention' }))
		const dialog = await screen.findByRole('alertdialog')
		expect(deleted).toBe(false)
		await user.click(within(dialog).getByRole('button', { name: 'Delete invention' }))
		expect(await screen.findByText('Invention #9 no longer exists.')).toBeInTheDocument()
		expect(calls.find((c) => c.url.endsWith('/inventions/v2/delete'))!.body).toEqual({
			InventionId: 9,
		})
	})

	it.each(['moderator', 'developer'])('lets a %s open and delete a photo', async (role) => {
		const user = userEvent.setup()
		const calls = api((url, method) => {
			if (url === '/api/staff/reports/5' && method === 'GET')
				return { json: { ...report, image_id: 12, image_name: 'bad.jpg' } }
			if (url === `${HOSTS.api}/api/images/v1/deletesaved`) return { json: { success: true } }
			return undefined
		})
		renderWith(<StaffApp />, { path: '/reports/5', session: signedIn([role]) })
		const page = `${HOSTS.www}/image/12`
		expect(await screen.findByRole('link', { name: 'Photo #12' })).toHaveAttribute('href', page)
		expect(screen.getByRole('link', { name: 'Reported photo #12' })).toHaveAttribute('href', page)
		await user.click(screen.getByRole('button', { name: 'Delete photo' }))
		const dialog = await screen.findByRole('alertdialog')
		expect(calls.some((c) => c.url.endsWith('/deletesaved'))).toBe(false)
		await user.click(within(dialog).getByRole('button', { name: 'Delete photo' }))
		expect(await screen.findByText('Photo #12 no longer exists.')).toBeInTheDocument()
		expect(calls.find((c) => c.url.endsWith('/deletesaved'))!.body).toEqual({
			ImageName: 'bad.jpg',
		})
	})

	it('shows the reported message', async () => {
		await open({
			...report,
			chat_message_id: 77,
			chat_message: { text: 'hello there', time_sent: '2026-09-25T13:00:00Z', chat_thread_id: 4 },
		})
		expect(screen.getByText('hello there')).toBeInTheDocument()
		expect(screen.getByText('Chat message')).toBeInTheDocument()
	})

	it('open report: offers Ban…, not Lift ban', async () => {
		await open()
		expect(screen.getByRole('link', { name: /Ban…/ })).toHaveAttribute('href', '/reports/5/ban')
		expect(screen.queryByRole('button', { name: 'Lift ban' })).not.toBeInTheDocument()
		expect(screen.queryByText('Banned by')).not.toBeInTheDocument()
		expect(screen.getByRole('link', { name: /history/i })).toHaveAttribute(
			'href',
			'/players/3?tab=moderation'
		)
		expect(screen.getByRole('button', { name: 'More actions for report #5' })).toBeInTheDocument()
	})

	it('banned report: who, when and until, with Lift ban', async () => {
		const calls = await open(banned)
		expect(screen.getByText('Banned')).toBeInTheDocument()
		expect(screen.getByText('Banned by')).toBeInTheDocument()
		expect(screen.getByText(`${utcMinute(banned.banned_at)} UTC`)).toBeInTheDocument()
		expect(screen.getByText(/permanently/)).toBeInTheDocument()
		expect(screen.queryByRole('link', { name: /Ban…|Ban again…/ })).not.toBeInTheDocument()

		const user = userEvent.setup()
		await user.click(screen.getByRole('button', { name: 'Lift ban' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Lift ban' }))
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ banned: false })
		)
		expect(calls.find((c) => c.method === 'POST')!.url).toBe('/api/staff/reports/5/ban')
	})

	it('lifted report: who lifted it, and Ban again…', async () => {
		await open(lifted)
		expect(screen.getByText('Ban lifted')).toBeInTheDocument()
		expect(screen.getByText('Lifted by')).toBeInTheDocument()
		expect(screen.getByRole('link', { name: /Ban again…/ })).toHaveAttribute(
			'href',
			'/reports/5/ban'
		)
		expect(screen.queryByRole('button', { name: 'Lift ban' })).not.toBeInTheDocument()
	})

	it('deleting from the menu leaves for the reports list', async () => {
		const calls = api((url, method) => {
			if (url === '/api/staff/reports/5' && method === 'GET') return { json: report }
			if (url === '/api/staff/reports/5' && method === 'DELETE')
				return { json: { deleted: true, hadBan: false } }
			return undefined
		})
		renderWith(<StaffApp />, { path: '/reports/5', session: session() })
		const user = userEvent.setup()
		await user.click(await screen.findByRole('button', { name: 'More actions for report #5' }))
		await user.click(await screen.findByRole('menuitem', { name: /Delete report/ }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Delete report' }))
		await waitFor(() => expect(window.location.pathname).toBe('/reports'))
		expect(calls.some((c) => c.method === 'DELETE')).toBe(true)
	})

	it('Back goes to the reports list', async () => {
		await open()
		const user = userEvent.setup()
		await user.click(screen.getByRole('button', { name: 'Back' }))
		expect(window.location.pathname).toBe('/reports')
	})

	it('shows a skeleton while loading', async () => {
		api()
		const real = globalThis.fetch
		vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) =>
			String(input).endsWith('/api/staff/reports/5') ? new Promise(() => {}) : real(input, init)
		)
		renderWith(<StaffApp />, { path: '/reports/5', session: session() })
		expect(await screen.findByRole('heading', { name: 'Report #5' })).toBeInTheDocument()
		expect(screen.getAllByRole('status', { name: 'Loading' }).length).toBeGreaterThan(0)
	})

	it('says so when the report does not exist', async () => {
		api((url) =>
			url === '/api/staff/reports/5'
				? { status: 404, json: { error: 'No such report' } }
				: undefined
		)
		renderWith(<StaffApp />, { path: '/reports/5', session: session() })
		expect(await screen.findByText('Report #5 not found')).toBeInTheDocument()
		expect(screen.getByRole('link', { name: 'All reports' })).toHaveAttribute(
			'href',
			'/reports/all'
		)
		expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
	})

	it('shows an error with a retry', async () => {
		let n = 0
		api((url) => {
			if (url !== '/api/staff/reports/5') return undefined
			n += 1
			return n === 1 ? { status: 500, json: { error: 'boom' } } : { json: report }
		})
		renderWith(<StaffApp />, { path: '/reports/5', session: session() })
		expect(await screen.findByText("Couldn't load this report")).toBeInTheDocument()
		expect(screen.getByText('boom')).toBeInTheDocument()
		await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
		expect(await screen.findByText('Harassment')).toBeInTheDocument()
	})

	it('keeps /reports/5/ban as the decision form', async () => {
		api((url) => (url === '/api/staff/reports/5' ? { json: report } : undefined))
		renderWith(<StaffApp />, { path: '/reports/5/ban', session: session() })
		expect(await screen.findByText('Ban @bob')).toBeInTheDocument()
	})
})

/* ---------- clickable rows ---------- */

const tables = [
	{
		name: 'report table',
		path: '/reports/all',
		row: banned,
		serve: (url: string): Reply =>
			url.startsWith('/api/staff/reports?') ? { json: { reports: [banned], total: 1 } } : undefined,
	},
	{
		name: 'bans table',
		path: '/bans',
		row: banned,
		serve: (url: string): Reply => (url === '/api/staff/bans' ? { json: [banned] } : undefined),
	},
	{
		name: 'report table, open report',
		path: '/reports/all',
		row: report,
		serve: (url: string): Reply =>
			url.startsWith('/api/staff/reports?') ? { json: { reports: [report], total: 1 } } : undefined,
	},
]

describe.each(tables)('clickable rows: $name', ({ path, serve }) => {
	async function load() {
		api((url) => serve(url))
		renderWith(<StaffApp />, { path, session: session() })
		const number = await screen.findByRole('link', { name: 'Open report #5' })
		return { number, row: number.closest('tr')! }
	}

	it('gives the row a pointer and a real link to the report', async () => {
		const { number, row } = await load()
		expect(number).toHaveAttribute('href', '/reports/5')
		expect(row).toHaveClass('cursor-pointer')
	})

	it('opens the report when a plain cell is clicked', async () => {
		const { row } = await load()
		const user = userEvent.setup()
		await user.click(within(row).getAllByRole('cell')[1]!)
		expect(window.location.pathname).toBe('/reports/5')
	})

	it('opens the report from the keyboard through the number link', async () => {
		const { number } = await load()
		const user = userEvent.setup()
		number.focus()
		await user.keyboard('{Enter}')
		expect(window.location.pathname).toBe('/reports/5')
	})

	it('leaves a player link alone', async () => {
		const { row } = await load()
		const user = userEvent.setup()
		await user.click(within(row).getAllByRole('link', { name: '@bob' })[0]!)
		expect(window.location.pathname).toBe('/players/3')
	})

	it('does not open the report from the row menu or its dialog', async () => {
		const { row } = await load()
		const user = userEvent.setup()
		await user.click(within(row).getByRole('button', { name: 'More actions for report #5' }))
		await user.click(await screen.findByRole('menuitem', { name: /Delete report/ }))
		const dialog = await screen.findByRole('alertdialog')
		expect(window.location.pathname).toBe(path)
		await user.click(within(dialog).getByText('Delete this report?'))
		await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))
		expect(window.location.pathname).toBe(path)
	})

	it('does not open the report when a button in the row is pressed', async () => {
		const { row } = await load()
		const user = userEvent.setup()
		const lift = within(row).queryByRole('button', { name: 'Lift ban' })
		if (lift) {
			await user.click(lift)
			expect(await screen.findByRole('alertdialog')).toBeInTheDocument()
		} else {
			await user.click(within(row).getByRole('link', { name: /Ban…/ }))
			expect(window.location.pathname).toBe('/reports/5/ban')
			return
		}
		expect(window.location.pathname).toBe(path)
	})

	it('does not open the report when the click ended a text selection', async () => {
		const { row } = await load()
		const cell = within(row).getAllByRole('cell')[1]!
		window.getSelection()!.selectAllChildren(cell)
		expect(window.getSelection()!.toString()).not.toBe('')
		fireEvent.click(cell)
		expect(window.location.pathname).toBe(path)
		window.getSelection()!.removeAllRanges()
		fireEvent.click(cell)
		expect(window.location.pathname).toBe('/reports/5')
	})

	it('leaves ctrl, meta, shift and middle clicks to the browser', async () => {
		const { number, row } = await load()
		const cell = within(row).getAllByRole('cell')[1]!
		fireEvent.click(cell, { ctrlKey: true })
		fireEvent.click(cell, { metaKey: true })
		fireEvent.click(cell, { shiftKey: true })
		fireEvent.click(cell, { button: 1 })
		fireEvent.click(number, { ctrlKey: true })
		fireEvent.click(number, { metaKey: true })
		expect(window.location.pathname).toBe(path)
	})
})

describe('clickable rows: a player’s history', () => {
	it('opens a report from the moderation tab', async () => {
		api((url) => {
			if (url === '/api/staff/players/3')
				return { json: { playerId: 3, reports: [report], warnings: [], activeBan: null } }
			return undefined
		})
		renderWith(<StaffApp />, { path: '/players/3?tab=moderation', session: session() })
		const number = await screen.findByRole('link', { name: 'Open report #5' })
		const user = userEvent.setup()
		await user.click(within(number.closest('tr')!).getAllByRole('cell')[1]!)
		expect(window.location.pathname).toBe('/reports/5')
	})
})
