import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { isBroadcastEvent } from '@/components/broadcast'
import { HOSTS, mockFetch, renderWith } from '@/test/utils'

import { broadcastEvents } from './events'
import SiteApp from './SiteApp'

const H = 3600_000
const iso = (ms: number) => new Date(Date.now() + ms).toISOString()

function event(over: Record<string, unknown> = {}) {
	return {
		PlayerEventId: 12,
		CreatorPlayerId: 7,
		ImageName: '',
		RoomId: 40,
		SubRoomId: null,
		ClubId: null,
		Name: 'Paintball night',
		Description: 'Bring friends',
		StartTime: iso(2 * H),
		EndTime: iso(3 * H),
		AttendeeCount: 2,
		Accessibility: 1,
		IsMultiInstance: true,
		DefaultBroadcastPermissions: 256,
		CanRequestBroadcastPermissions: 0,
		BroadcastingRoomInstanceId: null,
		...over,
	}
}

describe('isBroadcastEvent', () => {
	it('needs multi-instance and a broadcast setting or a running broadcast', () => {
		expect(isBroadcastEvent(event())).toBe(true)
		expect(isBroadcastEvent(event({ DefaultBroadcastPermissions: 2147483647 }))).toBe(true)
		expect(
			isBroadcastEvent(
				event({ DefaultBroadcastPermissions: 0, CanRequestBroadcastPermissions: 256 })
			)
		).toBe(true)
		expect(
			isBroadcastEvent(event({ DefaultBroadcastPermissions: 0, BroadcastingRoomInstanceId: 5 }))
		).toBe(true)
		expect(isBroadcastEvent(event({ DefaultBroadcastPermissions: 0 }))).toBe(false)
		expect(isBroadcastEvent(event({ IsMultiInstance: false }))).toBe(false)
		expect(isBroadcastEvent({})).toBe(false)
	})
})

describe('broadcastEvents', () => {
	it('keeps public, unended broadcast events once each, live first', () => {
		const now = Date.now()
		const list = [
			event({ PlayerEventId: 1, StartTime: iso(5 * H), EndTime: iso(6 * H) }),
			event({ PlayerEventId: 2, StartTime: iso(-H), EndTime: iso(H) }),
			event({ PlayerEventId: 2, StartTime: iso(-H), EndTime: iso(H) }),
			event({ PlayerEventId: 3, IsMultiInstance: false }),
			event({ PlayerEventId: 4, Accessibility: 0 }),
			event({ PlayerEventId: 5, StartTime: iso(-3 * H), EndTime: iso(-2 * H) }),
		]
		expect(broadcastEvents(list, now).map((e) => e.PlayerEventId)).toEqual([2, 1])
	})
})

const people = (url: string) =>
	url.startsWith(`${HOSTS.accounts}/account/bulk`)
		? { json: [{ accountId: 7, username: 'maker' }] }
		: url.startsWith(`${HOSTS.rooms}/rooms/bulk`)
			? { json: [{ RoomId: 40, Name: 'Paintball' }] }
			: undefined

describe('broadcast tab', () => {
	it('lists only broadcast events, each with the badge', async () => {
		mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/playerevents/v1/searchlive`)
				return { json: [event({ PlayerEventId: 1, Name: 'Plain', IsMultiInstance: false })] }
			if (url === `${HOSTS.api}/api/playerevents/v1?skip=0&take=100`)
				return { json: [event({ PlayerEventId: 2, Name: 'Big show' })] }
			return people(url)
		})
		renderWith(<SiteApp />, { path: '/events?tab=broadcast' })
		expect(await screen.findByRole('link', { name: 'Big show' })).toBeInTheDocument()
		expect(screen.queryByRole('link', { name: 'Plain' })).toBeNull()
		expect(screen.getByRole('tab', { name: 'Broadcast' })).toHaveAttribute('aria-selected', 'true')
		expect(screen.getAllByText('Broadcast').length).toBeGreaterThan(1)
	})

	it('says when there are none', async () => {
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/events?tab=broadcast' })
		expect(await screen.findByText(/No broadcast events right now/)).toBeInTheDocument()
	})

	it('other tabs show the badge on a broadcast card and none on a plain one', async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/playerevents/v1/searchlive`
				? {
						json: [
							event({
								PlayerEventId: 1,
								Name: 'Plain',
								IsMultiInstance: false,
								StartTime: iso(-H),
								EndTime: iso(H),
							}),
							event({ PlayerEventId: 2, Name: 'Big show', StartTime: iso(-H), EndTime: iso(H) }),
						],
					}
				: people(url)
		)
		renderWith(<SiteApp />, { path: '/events' })
		const cards = await screen.findAllByRole('article')
		expect(cards).toHaveLength(2)
		const [plain, big] = cards
		expect(plain!.querySelector('[title="Broadcast event"]')).toBeNull()
		expect(big!.querySelector('[title="Broadcast event"]')).not.toBeNull()
	})
})

describe('event page banner', () => {
	const page = (ev: unknown) =>
		mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/playerevents/v1/bulk?id=12`) return { json: [ev] }
			if (url === `${HOSTS.api}/api/playerevents/v1/12/responses`) return { json: [] }
			return people(url) ?? { json: [] }
		})

	it('shows the banner on a broadcast event', async () => {
		page(event())
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(
			await screen.findByRole('complementary', { name: 'Broadcast event' })
		).toBeInTheDocument()
		expect(screen.getByText(/the host can broadcast to all of them/)).toBeInTheDocument()
		// one tag, not two: a broadcast event does not also say Multi-instance
		expect(screen.queryByText('Multi-instance', { selector: 'span' })).toBeNull()
	})

	it('still tags a multi-instance event that is not a broadcast', async () => {
		page(event({ DefaultBroadcastPermissions: 0, CanRequestBroadcastPermissions: 0 }))
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByRole('heading', { name: 'Paintball night' })).toBeInTheDocument()
		expect(screen.getByText('Multi-instance', { selector: 'span' })).toBeInTheDocument()
		expect(screen.queryByRole('complementary', { name: 'Broadcast event' })).toBeNull()
	})

	it('has no banner on a plain event', async () => {
		page(event({ IsMultiInstance: false }))
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByRole('heading', { name: 'Paintball night' })).toBeInTheDocument()
		expect(screen.queryByRole('complementary', { name: 'Broadcast event' })).toBeNull()
	})
})
