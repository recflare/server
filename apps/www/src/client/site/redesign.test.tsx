import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { publicRoomNames } from '@/components/photo-feed'
import { matchesFilter } from '@/components/room-card'
import { timeUntil } from '@/lib/format'
import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { activeEvents, eventsTab, soonEvents } from './events'
import { roomTab } from './room'
import { roomsTab } from './rooms'
import SiteApp from './SiteApp'

const room = (id: number, name: string, visits: number) => ({
	RoomId: id,
	Name: name,
	ImageName: '',
	Accessibility: 1,
	CreatorAccountId: 1,
	Stats: { VisitCount: visits, CheerCount: 5, FavoriteCount: 0 },
})

const ev = (id: number, start: number, end: number, accessibility = 1) => ({
	PlayerEventId: id,
	CreatorPlayerId: 2,
	ImageName: '',
	RoomId: 5,
	Name: `Event ${id}`,
	StartTime: new Date(start).toISOString(),
	EndTime: new Date(end).toISOString(),
	AttendeeCount: 3,
	Accessibility: accessibility,
})

describe('header', () => {
	it('links Rooms and Events, marking the current one', async () => {
		mockFetch(() => ({ json: { Results: [], TotalResults: 0 } }))
		renderWith(<SiteApp />, { path: '/rooms' })
		const nav = screen.getByRole('navigation', { name: 'Main' })
		expect(within(nav).getByRole('link', { name: 'Rooms' })).toHaveAttribute('aria-current', 'page')
		expect(within(nav).getByRole('link', { name: 'Events' })).toHaveAttribute('href', '/events')
	})
})

describe('rooms page', () => {
	it('reads the tab, Hot by default', () => {
		expect(roomsTab(null)).toBe('hot')
		expect(roomsTab('boosted')).toBe('hot')
		expect(roomsTab('rros')).toBe('rros')
		expect(roomsTab('new')).toBe('hot')
	})

	it('filters by name, ignoring a leading ^', () => {
		expect(matchesFilter('RecCenter', '^rec')).toBe(true)
		expect(matchesFilter('Paintball', 'CENTER')).toBe(false)
		expect(matchesFilter('Anything', '  ')).toBe(true)
	})

	it('RROs are the Coach rooms, most visited first, and the filter narrows them', async () => {
		const calls = mockFetch(({ url }) =>
			url === `${HOSTS.rooms}/rooms/ownedby/1`
				? { json: [room(1, 'Paintball', 10), room(2, 'RecCenter', 900), room(3, 'Bowling', 50)] }
				: { json: [] }
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/rooms?tab=rros' })
		expect(screen.getByRole('tab', { name: 'RROs' })).toHaveAttribute('aria-selected', 'true')
		await screen.findByText('^RecCenter')
		const names = screen
			.getAllByRole('link')
			.map((a) => a.textContent)
			.filter((t) => t?.includes('^'))
		// the card shows its counts over the picture, before the name
		expect(
			names.map((n) =>
				n!
					.slice(n!.indexOf('^'))
					.split(/[?#\d]/)[0]!
					.trim()
			)
		).toEqual(['^RecCenter', '^Bowling', '^Paintball'])
		await user.type(screen.getByLabelText('Filters'), 'bowl')
		expect(screen.queryByText('^RecCenter')).not.toBeInTheDocument()
		expect(screen.getByText('^Bowling')).toBeInTheDocument()
		expect(calls.some((c) => c.url.includes('/rooms/hot'))).toBe(false)
	})
})

describe('events page', () => {
	it('reads the tab, Active by default', () => {
		expect(eventsTab(null)).toBe('active')
		expect(eventsTab('soon')).toBe('soon')
		expect(eventsTab('x')).toBe('active')
	})

	it('keeps public events: live soonest-ending first, soon soonest-starting first', () => {
		const now = Date.parse('2026-10-15T12:00:00Z')
		const live = activeEvents([
			ev(1, now - 1, now + 9000),
			ev(2, now - 1, now + 1000),
			ev(3, now - 1, now + 5, 0),
		])
		expect(live.map((e) => e.PlayerEventId)).toEqual([2, 1])
		const soon = soonEvents(
			[
				ev(4, now + 9000, now + 9999),
				ev(5, now + 100, now + 999),
				ev(6, now - 5, now + 50),
				ev(7, now + 50, now + 60, 0),
			],
			now
		)
		expect(soon.map((e) => e.PlayerEventId)).toEqual([5, 4])
	})

	it('says how long until a time', () => {
		const now = Date.parse('2026-10-15T12:00:00Z')
		expect(timeUntil('2026-10-15T12:40:00Z', now)).toBe('40m')
		expect(timeUntil('2026-10-15T14:00:00Z', now)).toBe('2h')
		expect(timeUntil('2026-10-18T12:00:00Z', now)).toBe('3d')
	})

	it('shows live events with room and creator names', async () => {
		const now = Date.now()
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/playerevents/v1/searchlive`)
				return { json: [ev(9, now - 1000, now + 600_000)] }
			if (url.startsWith(`${HOSTS.rooms}/rooms/bulk`))
				return { json: [{ RoomId: 5, Name: 'Lounge' }] }
			if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
				return { json: [{ accountId: 2, username: 'host' }] }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/events' })
		expect(await screen.findByText('Event 9')).toBeInTheDocument()
		expect(screen.getByText('Live')).toBeInTheDocument()
		expect(await screen.findByRole('link', { name: '^Lounge' })).toHaveAttribute(
			'href',
			'/rooms/Lounge'
		)
		expect(await screen.findByRole('link', { name: '@host' })).toHaveAttribute('href', '/u/host')
		expect(screen.getByText(/3 going/)).toBeInTheDocument()
		expect(screen.getByText(/ends in/)).toBeInTheDocument()
		expect(calls.find((c) => c.url.startsWith(`${HOSTS.rooms}/rooms/bulk`))!.url).toBe(
			`${HOSTS.rooms}/rooms/bulk?id=5`
		)
	})

	it('says when nothing is coming up', async () => {
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/events?tab=soon' })
		expect(await screen.findByText('Nothing coming up.')).toBeInTheDocument()
	})
})

const PLAYER = {
	accountId: 7,
	username: 'tester',
	displayName: 'Tester',
	createdAt: '2026-01-02T00:00:00Z',
}

describe('profile', () => {
	it('shows bio and photos as feed cards with share and cheer', async () => {
		const calls = mockFetch(({ url }) => {
			if (url.startsWith(`${HOSTS.accounts}/account/search`)) return { json: [PLAYER] }
			if (url === `${HOSTS.accounts}/account/7/bio`)
				return { json: { accountId: 7, bio: 'I build rooms.' } }
			if (url === `${HOSTS.api}/api/images/v3/feed/player/7?skip=0&take=100`) {
				return {
					json: [
						{
							SavedImageId: 31,
							ImageName: 'a.jpg',
							CreatedAt: '2026-10-14T10:00:00Z',
							CheerCount: 2,
							Accessibility: 1,
							PlayerId: 7,
							RoomId: 5,
						},
					],
				}
			}
			if (url.startsWith(`${HOSTS.rooms}/rooms/bulk`))
				return { json: [{ RoomId: 5, Name: 'Lounge', Accessibility: 1, IsDorm: false }] }
			if (url.startsWith(`${HOSTS.accounts}/account/bulk`)) return { json: [PLAYER] }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/u/tester', session: signedIn([]) })
		expect(await screen.findByText('I build rooms.')).toBeInTheDocument()
		expect(screen.getByText(/Joined/)).toBeInTheDocument()
		expect(await screen.findByRole('button', { name: 'Cheer' })).toHaveTextContent('2')
		expect(screen.getByRole('button', { name: 'Copy photo link' })).toBeInTheDocument()
		expect(await screen.findByRole('link', { name: '^Lounge' })).toHaveAttribute(
			'href',
			'/rooms/Lounge'
		)
		expect(
			calls.find((c) => c.url === `${HOSTS.api}/api/images/v3/feed/player/7?skip=0&take=100`)!
				.headers.Authorization
		).toMatch(/^Bearer /)
	})

	it('never names a private, unlisted, dorm or unreadable room on a photo card', async () => {
		const shot = (id: number, RoomId: number) => ({
			SavedImageId: id,
			ImageName: `${id}.jpg`,
			CreatedAt: '2026-10-14T10:00:00Z',
			CheerCount: 0,
			Accessibility: 1,
			PlayerId: 7,
			RoomId,
		})
		mockFetch(({ url }) => {
			if (url.startsWith(`${HOSTS.accounts}/account/search`)) return { json: [PLAYER] }
			if (url === `${HOSTS.api}/api/images/v3/feed/player/7?skip=0&take=100`)
				return { json: [shot(1, 5), shot(2, 6), shot(3, 7), shot(4, 8), shot(5, 9)] }
			if (url.startsWith(`${HOSTS.rooms}/rooms/bulk`)) {
				return {
					json: [
						{ RoomId: 5, Name: 'Plaza', Accessibility: 1, IsDorm: false },
						{ RoomId: 6, Name: 'SecretBase', Accessibility: 0, IsDorm: false },
						{ RoomId: 7, Name: 'HiddenNook', Accessibility: 2, IsDorm: false },
						{ RoomId: 8, Name: 'DormRoom', Accessibility: 1, IsDorm: true },
						// room 9 can't be read: not in the answer
					],
				}
			}
			if (url.startsWith(`${HOSTS.accounts}/account/bulk`)) return { json: [PLAYER] }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/u/tester' })
		expect(await screen.findByRole('link', { name: '^Plaza' })).toHaveAttribute(
			'href',
			'/rooms/Plaza'
		)
		expect(screen.getAllByRole('button', { name: 'Copy photo link' })).toHaveLength(5)
		for (const hidden of ['SecretBase', 'HiddenNook', 'DormRoom', '#9', '/rooms/6', '/rooms/9']) {
			expect(document.body.innerHTML).not.toContain(hidden)
		}
		expect(screen.getAllByText(/^in$/).length).toBe(1)
	})

	it('keeps only public, non-dorm rooms from a rooms/bulk answer', () => {
		expect(
			publicRoomNames([
				{ RoomId: 1, Name: 'A', Accessibility: 1, IsDorm: false },
				{ RoomId: 2, Name: 'B', Accessibility: 0 },
				{ RoomId: 3, Name: 'C', Accessibility: 1, IsDorm: true },
				{ RoomId: 4, Name: 'D' },
				null,
			])
		).toEqual(new Map([[1, 'A']]))
		expect(publicRoomNames({})).toEqual(new Map())
	})

	it('a signed-out cheer on a profile returns to that profile after sign-in', async () => {
		mockFetch(({ url }) => {
			if (url.startsWith(`${HOSTS.accounts}/account/search`)) return { json: [PLAYER] }
			if (url === `${HOSTS.api}/api/images/v3/feed/player/7?skip=0&take=100`) {
				return {
					json: [
						{
							SavedImageId: 31,
							ImageName: 'a.jpg',
							CreatedAt: '2026-10-14T10:00:00Z',
							CheerCount: 0,
							Accessibility: 1,
							PlayerId: 7,
						},
					],
				}
			}
			return { json: [] }
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/u/tester' })
		await user.click(await screen.findByRole('button', { name: 'Cheer' }))
		expect(window.location.pathname).toBe('/login')
		expect(new URLSearchParams(window.location.search).get('next')).toBe('/u/tester')
	})
})

describe('room page', () => {
	it('reads the tab, Photos by default', () => {
		expect(roomTab(null)).toBe('photos')
		expect(roomTab('events')).toBe('events')
	})

	it('shows the events tab from the room shelf', async () => {
		const now = Date.now()
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: room(5, 'Lounge', 3) }
			if (url === `${HOSTS.api}/api/playerevents/v1/room/5`)
				return { json: [ev(12, now + 3_600_000, now + 7_200_000)] }
			if (url.startsWith(`${HOSTS.rooms}/rooms/bulk`))
				return { json: [{ RoomId: 5, Name: 'Lounge' }] }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/rooms/5?tab=events' })
		expect(await screen.findByText('Event 12')).toBeInTheDocument()
		expect(screen.getByRole('tab', { name: 'Events' })).toHaveAttribute('aria-selected', 'true')
		expect(screen.getByText(/starts in/)).toBeInTheDocument()
		expect(screen.getByText('3 visits')).toBeInTheDocument()
		await waitFor(() =>
			expect(calls.some((c) => c.url.includes('/api/images/v4/room/'))).toBe(false)
		)
	})

	it('the events tab lists Public events only', async () => {
		const now = Date.now()
		mockFetch(({ url }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: room(5, 'Lounge', 3) }
			if (url === `${HOSTS.api}/api/playerevents/v1/room/5`)
				return {
					json: [
						ev(12, now + 3_600_000, now + 7_200_000, 2),
						ev(13, now + 3_600_000, now + 7_200_000, 0),
						ev(14, now + 3_600_000, now + 7_200_000, 1),
					],
				}
			if (url.startsWith(`${HOSTS.rooms}/rooms/bulk`))
				return { json: [{ RoomId: 5, Name: 'Lounge' }] }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/rooms/5?tab=events', session: signedIn([]) })
		expect(await screen.findByText('Event 14')).toBeInTheDocument()
		expect(screen.queryByText('Event 12')).toBeNull()
		expect(screen.queryByText('Event 13')).toBeNull()
	})
})
