import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, testConfig } from '@/test/utils'

import SiteApp from './SiteApp'

const WITH_CLUBS = testConfig()
WITH_CLUBS.hosts = { ...WITH_CLUBS.hosts, clubs: 'https://clubs.test' }

const now = Date.now()
const ev = (id: number, roomId: number, accessibility = 1, live = false) => ({
	PlayerEventId: id,
	CreatorPlayerId: 2,
	ImageName: '',
	RoomId: roomId,
	Name: `Event ${id}`,
	Description: `About event ${id}`,
	StartTime: new Date(live ? now - 60_000 : now + 3_600_000).toISOString(),
	EndTime: new Date(now + 7_200_000).toISOString(),
	AttendeeCount: 1,
	Accessibility: accessibility,
})

function api() {
	return mockFetch(({ url }) => {
		if (url.startsWith(`${HOSTS.accounts}/account/search`)) {
			return {
				json: [
					{ accountId: 3, username: 'bob', displayName: 'Bob' },
					{ accountId: 30, username: 'bobby', displayName: 'Bobby' },
				],
			}
		}
		if (url.startsWith(`${HOSTS.api}/api/playerevents/v1/search`)) {
			return { json: [ev(1, 5, 1, true), ev(2, 0), ev(3, 6, 0)] }
		}
		if (url.startsWith(`${HOSTS.rooms}/rooms/search`)) {
			return {
				json: {
					Results: [{ RoomId: 9, Name: 'Lounge', Stats: { VisitCount: 1200 } }],
					TotalResults: 1,
				},
			}
		}
		if (url.startsWith('https://clubs.test/club/search')) {
			return {
				json: {
					Clubs: [{ ClubId: 7, Name: 'Builders', MemberCount: 12 }],
					ContinuationToken: null,
					TotalClubs: 1,
				},
			}
		}
		if (url === 'https://clubs.test/club/7') {
			return {
				json: {
					ClubId: 7,
					Name: 'Builders',
					Description: 'we build',
					Category: 'Creative',
					Visibility: 1,
					CreatorAccountId: 3,
					MemberCount: 12,
					MainImageName: null,
				},
			}
		}
		if (url === 'https://clubs.test/club/8') {
			return { json: { ClubId: 8, Name: 'Secret', Visibility: 0, MemberCount: 2 } }
		}
		if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
			return { json: [{ accountId: 3, username: 'bob' }] }
		return { json: [] }
	})
}

describe('search modal', () => {
	it('opens with Ctrl+K, searches people, and Enter opens the highlighted row', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/settings/recroomstudio' })
		await user.keyboard('{Control>}k{/Control}')
		const dialog = await screen.findByRole('dialog')
		expect(within(dialog).getByText('Search players, rooms, events and clubs.')).toBeInTheDocument()
		expect(calls.some((c) => c.url.includes('/account/search'))).toBe(false)
		await user.clear(within(dialog).getByLabelText('Search text'))
		await user.type(within(dialog).getByLabelText('Search text'), 'bob')
		expect(await within(dialog).findByText('@bobby')).toBeInTheDocument()
		await user.keyboard('{ArrowDown}{Enter}')
		await waitFor(() => expect(window.location.pathname).toBe('/u/bobby'))
		expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
	})

	it('All lists every kind under its heading, and arrows cross between them', async () => {
		const calls = api()
		sessionStorage.clear()
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/settings/recroomstudio', config: WITH_CLUBS })
		await user.click(screen.getByRole('button', { name: 'Search' }))
		const dialog = await screen.findByRole('dialog')
		expect(within(dialog).getByRole('tab', { name: 'All' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		await user.clear(within(dialog).getByLabelText('Search text'))
		await user.type(within(dialog).getByLabelText('Search text'), 'bo')
		await within(dialog).findByText('Builders')
		const list = within(dialog).getByRole('listbox')
		expect([...list.children].map((li) => li.textContent)).toEqual([
			'People',
			expect.stringContaining('@bob'),
			expect.stringContaining('@bobby'),
			'Rooms',
			expect.stringContaining('^Lounge'),
			'Events',
			expect.stringContaining('Event 1'),
			expect.stringContaining('Event 2'),
			'Clubs',
			expect.stringContaining('Builders'),
		])
		expect(calls.some((c) => c.url === 'https://clubs.test/club/search?query=bo&count=5')).toBe(
			true
		)
		await user.keyboard('{ArrowUp}{Enter}')
		await waitFor(() => expect(window.location.pathname).toBe('/clubs/7'))
	})

	it('All still lists the rest when one search fails, and names it', async () => {
		sessionStorage.clear()
		mockFetch(({ url }) => {
			if (url.startsWith(`${HOSTS.accounts}/account/search`))
				return { json: [{ accountId: 3, username: 'bob', displayName: 'Bob' }] }
			if (url.startsWith('https://clubs.test/')) return { status: 500, json: {} }
			return { json: [] }
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/settings/recroomstudio', config: WITH_CLUBS })
		await user.click(screen.getByRole('button', { name: 'Search' }))
		const dialog = await screen.findByRole('dialog')
		await user.clear(within(dialog).getByLabelText('Search text'))
		await user.type(within(dialog).getByLabelText('Search text'), 'bob')
		expect(await within(dialog).findByText('@bob')).toBeInTheDocument()
		expect(within(dialog).getByText("Couldn't search clubs.")).toBeInTheDocument()
	})

	it('events: public only, Live badge, room events tab, inline details without a room', async () => {
		api()
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/settings/recroomstudio' })
		await user.click(screen.getByRole('button', { name: 'Search' }))
		const dialog = await screen.findByRole('dialog')
		await user.click(within(dialog).getByRole('tab', { name: 'Events' }))
		await user.clear(within(dialog).getByLabelText('Search text'))
		await user.type(within(dialog).getByLabelText('Search text'), 'event')
		expect(await within(dialog).findByText('Event 1')).toBeInTheDocument()
		expect(within(dialog).getByText('Live')).toBeInTheDocument()
		expect(within(dialog).queryByText('Event 3')).not.toBeInTheDocument()
		await user.click(within(dialog).getByText('Event 2'))
		expect(within(dialog).getByText('About event 2')).toBeInTheDocument()
		await user.click(within(dialog).getByText('Event 1'))
		await waitFor(() =>
			expect(window.location.pathname + window.location.search).toBe('/rooms/5?tab=events')
		)
	})

	it('rooms and clubs tabs, and a remembered text and tab', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/settings/recroomstudio', config: WITH_CLUBS })
		await user.click(screen.getByRole('button', { name: 'Search' }))
		let dialog = await screen.findByRole('dialog')
		await user.click(within(dialog).getByRole('tab', { name: 'Rooms' }))
		await user.clear(within(dialog).getByLabelText('Search text'))
		await user.type(within(dialog).getByLabelText('Search text'), 'lou')
		expect(await within(dialog).findByText('^Lounge')).toBeInTheDocument()
		expect(calls.find((c) => c.url.startsWith(`${HOSTS.rooms}/rooms/search`))!.url).toBe(
			`${HOSTS.rooms}/rooms/search/name?query=lou&take=10`
		)
		await user.click(within(dialog).getByRole('tab', { name: 'Clubs' }))
		expect(await within(dialog).findByText('Builders')).toBeInTheDocument()
		expect(within(dialog).getByText('12 members')).toBeInTheDocument()
		await user.keyboard('{Escape}')
		await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
		await user.keyboard('{Control>}k{/Control}')
		dialog = await screen.findByRole('dialog')
		expect(within(dialog).getByLabelText('Search text')).toHaveValue('lou')
		expect(within(dialog).getByRole('tab', { name: 'Clubs' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		await user.click(await within(dialog).findByText('Builders'))
		await waitFor(() => expect(window.location.pathname).toBe('/clubs/7'))
	})

	it('says so quietly when the server lists no clubs host', async () => {
		api()
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/settings/recroomstudio' })
		await user.click(screen.getByRole('button', { name: 'Search' }))
		const dialog = await screen.findByRole('dialog')
		await user.click(within(dialog).getByRole('tab', { name: 'Clubs' }))
		await user.clear(within(dialog).getByLabelText('Search text'))
		await user.type(within(dialog).getByLabelText('Search text'), 'x')
		expect(await within(dialog).findByText(/isn't available/)).toBeInTheDocument()
	})
})

describe('club page', () => {
	it('shows a public club', async () => {
		api()
		renderWith(<SiteApp />, { path: '/clubs/7', config: WITH_CLUBS })
		expect(await screen.findByRole('heading', { name: 'Builders' })).toBeInTheDocument()
		expect(screen.getAllByText('Creative').length).toBeGreaterThan(0)
		expect(screen.getByText('we build')).toBeInTheDocument()
		expect(screen.getByText('12 members')).toBeInTheDocument()
		expect(await screen.findByRole('link', { name: '@bob' })).toHaveAttribute('href', '/u/bob')
	})

	it('hides a private or missing club', async () => {
		api()
		renderWith(<SiteApp />, { path: '/clubs/8', config: WITH_CLUBS })
		expect(await screen.findByText("This club is private or doesn't exist.")).toBeInTheDocument()
	})
})
