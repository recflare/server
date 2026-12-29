import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { buildIcs, foldLine, icsText } from '@/lib/ics'
import { normalTag, richParts } from '@/lib/rich-text'
import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { countdown, durationText, eventState } from './event'
import { matchSiteRoute } from './routes'
import SiteApp from './SiteApp'

import type { Recorded } from '@/test/utils'

const H = 3600_000
const iso = (ms: number) => new Date(Date.now() + ms).toISOString()

function event(over: Record<string, unknown> = {}) {
	return {
		PlayerEventId: 12,
		CreatorPlayerId: 7,
		ImageName: 'party.jpg',
		RoomId: 40,
		SubRoomId: null,
		ClubId: null,
		Name: 'Paintball night',
		Description: 'Bring friends! Rules: https://example.com/rules. #party',
		StartTime: iso(2 * H),
		EndTime: iso(3 * H),
		AttendeeCount: 2,
		Accessibility: 1,
		IsMultiInstance: false,
		BroadcastingRoomInstanceId: null,
		...over,
	}
}

const PEOPLE = [
	{ accountId: 7, username: 'maker', displayName: 'Maker' },
	{ accountId: 8, username: 'quinn', displayName: 'Quinn' },
	{ accountId: 9, username: 'bea', displayName: 'Bea' },
]

/** The public routes the page reads; `ev` is what bulk answers. */
function routes(ev: unknown[], responses: unknown[] = [], extra?: (r: Recorded) => unknown) {
	return mockFetch((req) => {
		const { url } = req
		const more = extra?.(req)
		if (more !== undefined) return { json: more }
		if (url === `${HOSTS.api}/api/playerevents/v1/bulk?id=12`) return { json: ev }
		if (url === `${HOSTS.api}/api/playerevents/v1/12/responses`) return { json: responses }
		if (url === `${HOSTS.api}/api/playerevents/v1/12?includeDetails=true`)
			return { json: { ...event(), tags: [{ tag: 'party', type: 0 }] } }
		if (url === `${HOSTS.rooms}/rooms/bulk?id=40`)
			return {
				json: [
					{
						RoomId: 40,
						Name: 'Paintball',
						ImageName: 'pb.jpg',
						Description: 'Two teams.',
						Stats: { VisitCount: 3 },
					},
				],
			}
		if (url.startsWith(`${HOSTS.accounts}/account/bulk?id=`)) return { json: PEOPLE }
		if (url === `${HOSTS.api}/api/playerevents/v1/room/40`)
			return {
				json: [
					event(),
					event({
						PlayerEventId: 13,
						Name: 'Rematch',
						StartTime: iso(30 * H),
						EndTime: iso(31 * H),
					}),
				],
			}
		return undefined
	})
}

const RESPONSES = [
	{ PlayerId: 7, Type: 0 },
	{ PlayerId: 8, Type: 0 },
	{ PlayerId: 9, Type: 1 },
]

describe('event page helpers', () => {
	it('routes /events/<id> to the event page', () => {
		expect(matchSiteRoute('/events/12')).toEqual({ page: 'event', id: 12 })
		expect(matchSiteRoute('/events/12/')).toEqual({ page: 'event', id: 12 })
		expect(matchSiteRoute('/events')).toEqual({ page: 'events' })
	})

	it('tells upcoming, live and ended apart', () => {
		const now = Date.parse('2026-10-24T20:00:00Z')
		const at = (s: string, e: string) => eventState({ StartTime: s, EndTime: e }, now)
		expect(at('2026-10-24T21:00:00Z', '2026-10-24T22:00:00Z')).toBe('upcoming')
		expect(at('2026-10-24T19:00:00Z', '2026-10-24T21:00:00Z')).toBe('live')
		expect(at('2026-10-24T18:00:00Z', '2026-10-24T20:00:00Z')).toBe('ended')
	})

	it('formats durations and countdowns', () => {
		expect(durationText(45 * 60_000)).toBe('45 min')
		expect(durationText(90 * 60_000)).toBe('1 h 30 min')
		expect(durationText(27 * H)).toBe('1 d 3 h')
		expect(countdown(2 * H + 4 * 60_000 + 5_000)).toBe('02:04:05')
		expect(countdown(3 * 24 * H + 5_000)).toBe('3d 00:00:05')
	})

	it('splits a description into text, links and #tags', () => {
		expect(richParts('See https://example.com/a, then #Party!')).toEqual([
			{ kind: 'text', text: 'See ' },
			{ kind: 'url', text: 'https://example.com/a', href: 'https://example.com/a' },
			{ kind: 'text', text: ', then ' },
			{ kind: 'tag', text: '#Party', tag: 'party' },
			{ kind: 'text', text: '!' },
		])
		// a # inside a word or a link is not a tag
		expect(richParts('a#b https://x.test/#top').map((p) => p.kind)).toEqual(['text', 'url'])
		expect(normalTag('#Game')).toBe('game')
		expect(normalTag('two words')).toBeNull()
	})

	it('writes an iCalendar file with escaped text and folded lines', () => {
		const ics = buildIcs(
			{
				uid: 'event-12@www.test',
				title: 'Party; with, commas',
				start: '2026-10-24T22:00:00Z',
				end: '2026-10-24T23:00:00Z',
				description: 'Line one\nLine two',
				url: 'https://www.test/events/12',
			},
			new Date('2026-10-24T00:00:00Z')
		)
		expect(ics).toContain('DTSTART:20261024T220000Z\r\n')
		expect(ics).toContain('DTEND:20261024T230000Z\r\n')
		expect(ics).toContain('SUMMARY:Party\\; with\\, commas\r\n')
		expect(ics).toContain('URL:https://www.test/events/12\r\n')
		expect(icsText('a\nb')).toBe('a\\nb')
		const long = foldLine('DESCRIPTION:' + 'x'.repeat(200))
		expect(long.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true)
		expect(long.replace(/\r\n /g, '')).toBe('DESCRIPTION:' + 'x'.repeat(200))
	})
})

describe('event page', () => {
	afterEach(() => vi.restoreAllMocks())

	it('shows an upcoming event: hero chip, host and room, RSVP, calendar, about and who is going', async () => {
		const user = userEvent.setup()
		routes([event()], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 8 }) })
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Paintball night' })
		).toBeInTheDocument()
		expect(screen.getByText(/Starts in 2h|Starts in 1h/)).toBeInTheDocument()
		expect((await screen.findAllByRole('link', { name: '@maker' }))[0]).toHaveAttribute(
			'href',
			'/u/maker'
		)
		expect((await screen.findAllByRole('link', { name: '^Paintball' }))[0]).toHaveAttribute(
			'href',
			'/rooms/Paintball'
		)
		const header = screen.getByRole('heading', { level: 1 }).closest('header')!
		expect(within(header).getByRole('radio', { name: 'Going' })).toBeInTheDocument()
		// the description's link opens a new tab; its #tag and the event's tags go to the filtered list
		const rules = screen.getByRole('link', { name: 'https://example.com/rules' })
		expect(rules).toHaveAttribute('target', '_blank')
		expect(rules.getAttribute('rel')).toContain('noopener')
		const party = await screen.findAllByRole('link', { name: '#party' })
		expect(party[0]).toHaveAttribute('href', '/events?tag=party')
		// who's going: two going, one interested
		expect(screen.getByText('2 players going · 1 interested')).toBeInTheDocument()
		expect(
			within(screen.getByRole('list', { name: 'Going' })).getAllByRole('listitem')
		).toHaveLength(2)
		// more events in the same room, without this one
		expect(await screen.findByRole('heading', { name: 'More in ^Paintball' })).toBeInTheDocument()
		expect(screen.getByRole('link', { name: 'Rematch' })).toHaveAttribute(
			'href',
			'/events/rematch-13'
		)

		const blobs: Blob[] = []
		vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (blobs.push(b as Blob), 'blob:ics'))
		URL.revokeObjectURL = vi.fn()
		await user.click(screen.getByRole('button', { name: /Add to calendar/ }))
		const text = await blobs[0]!.text()
		expect(text).toContain('SUMMARY:Paintball night')
		expect(text).toContain('/events/12')
	})

	it('a signed-out visitor is asked to sign in to RSVP', async () => {
		routes([event()], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByRole('link', { name: 'Sign in to RSVP' })).toHaveAttribute(
			'href',
			'/login?next=%2Fevents%2F12'
		)
	})

	it('a live event offers the join instructions and a link to copy', async () => {
		const user = userEvent.setup()
		routes(
			[
				event({
					StartTime: iso(-H),
					EndTime: iso(H),
					IsMultiInstance: true,
					BroadcastingRoomInstanceId: 5,
				}),
			],
			RESPONSES
		)
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByText('Live now')).toBeInTheDocument()
		expect(screen.getByText('Broadcasting')).toBeInTheDocument()
		expect(screen.getAllByText('Multi-instance').length).toBeGreaterThan(0)
		expect(screen.queryByRole('button', { name: /Add to calendar/ })).toBeNull()
		await user.click(screen.getByRole('button', { name: /Join in Rec Room/ }))
		expect(await screen.findByText(/Open Rec Room → Events →/)).toBeInTheDocument()
		expect(screen.getByRole('button', { name: /Copy event link/ })).toBeInTheDocument()
	})

	it('an ended event only links to its room', async () => {
		routes([event({ StartTime: iso(-3 * H), EndTime: iso(-H) })], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 8 }) })
		expect((await screen.findAllByText('Ended')).length).toBeGreaterThan(0)
		expect(screen.getByRole('link', { name: /View the room/ })).toHaveAttribute('href', '/rooms/40')
		const header = screen.getByRole('heading', { level: 1 }).closest('header')!
		expect(within(header).queryByRole('radio', { name: 'Going' })).toBeNull()
	})

	it('an unknown event, or a private one for a stranger, does not exist', async () => {
		routes([])
		const { unmount } = renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByText("This event doesn't exist or was removed")).toBeInTheDocument()
		unmount()

		routes([event({ Accessibility: 0 })], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 99 }) })
		expect(await screen.findByText("This event doesn't exist or was removed")).toBeInTheDocument()
		expect(screen.getByRole('link', { name: 'See all events' })).toHaveAttribute('href', '/events')
	})

	it('a private event shows to its creator and to players who answered it', async () => {
		routes([event({ Accessibility: 0 })], RESPONSES)
		const { unmount } = renderWith(<SiteApp />, {
			path: '/events/12',
			session: signedIn([], { accountId: 7 }),
		})
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Paintball night' })
		).toBeInTheDocument()
		expect(screen.getByText('Private')).toBeInTheDocument()
		unmount()
		routes([event({ Accessibility: 0 })], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 9 }) })
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Paintball night' })
		).toBeInTheDocument()
	})

	it('an Unlisted event shows to anyone with the link, signed in or not', async () => {
		routes([event({ Accessibility: 2 })], RESPONSES)
		const { unmount } = renderWith(<SiteApp />, { path: '/events/12' })
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Paintball night' })
		).toBeInTheDocument()
		unmount()
		routes([event({ Accessibility: 2 })], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 99 }) })
		expect(
			await screen.findByRole('heading', { level: 1, name: 'Paintball night' })
		).toBeInTheDocument()
		const header = screen.getByRole('heading', { level: 1 }).closest('header')!
		expect(within(header).getByRole('radio', { name: 'Going' })).toBeInTheDocument()
	})

	it('a Private event stays hidden from a signed-out visitor', async () => {
		routes([event({ Accessibility: 0 })], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByText("This event doesn't exist or was removed")).toBeInTheDocument()
	})

	it('a live non-Public event offers the RSVP toggle and says to RSVP first', async () => {
		const user = userEvent.setup()
		const live = { StartTime: iso(-H), EndTime: iso(H) }
		const header = () => screen.getByRole('heading', { level: 1 }).closest('header')!
		const join = async () => {
			await screen.findByRole('heading', { level: 1, name: 'Paintball night' })
			await user.click(screen.getByRole('button', { name: /Join in Rec Room/ }))
		}

		// a stranger without a response row
		routes([event({ ...live, Accessibility: 2 })], RESPONSES)
		let view = renderWith(<SiteApp />, {
			path: '/events/12',
			session: signedIn([], { accountId: 99 }),
		})
		await join()
		expect(
			await screen.findByText(/RSVP Going or Interested here, then open Rec Room → Events →/)
		).toBeInTheDocument()
		expect(within(header()).getByRole('radio', { name: 'Going' })).toBeInTheDocument()
		view.unmount()

		// signed out: a sign-in link in the instruction and on the RSVP control
		routes([event({ ...live, Accessibility: 2 })], RESPONSES)
		view = renderWith(<SiteApp />, { path: '/events/12' })
		await join()
		const howTo = await screen.findByText(/and RSVP here, then open Rec Room → Events →/)
		expect(within(howTo).getByRole('link', { name: 'Sign in' })).toHaveAttribute(
			'href',
			'/login?next=%2Fevents%2F12'
		)
		expect(within(header()).getByRole('link', { name: 'Sign in to RSVP' })).toBeInTheDocument()
		view.unmount()

		// with a response row (Interested): the normal text, the toggle still there
		routes([event({ ...live, Accessibility: 0 })], RESPONSES)
		view = renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 9 }) })
		await join()
		expect(await screen.findByText(/^Open Rec Room → Events →/)).toBeInTheDocument()
		expect(screen.queryByText(/RSVP Going or Interested here/)).toBeNull()
		expect(within(header()).getByRole('radio', { name: 'Interested' })).toBeInTheDocument()
		view.unmount()

		// a live Public event keeps only Join (no toggle)
		routes([event(live)], RESPONSES)
		renderWith(<SiteApp />, { path: '/events/12', session: signedIn([], { accountId: 99 }) })
		await join()
		expect(await screen.findByText(/^Open Rec Room → Events →/)).toBeInTheDocument()
		expect(within(header()).queryByRole('radio', { name: 'Going' })).toBeNull()
	})

	it('a failed load offers a retry', async () => {
		mockFetch(({ url }) => (url.includes('/bulk?id=12') ? { status: 500, json: {} } : undefined))
		renderWith(<SiteApp />, { path: '/events/12' })
		expect(await screen.findByText("Couldn't load this event")).toBeInTheDocument()
		expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument()
	})
})

describe('event cards and the tag filter', () => {
	it('every card opens its event page; RSVP stays its own control', async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/playerevents/v1/searchlive`
				? { json: [event({ StartTime: iso(-H), EndTime: iso(H) })] }
				: undefined
		)
		renderWith(<SiteApp />, { path: '/events', session: signedIn([], { accountId: 8 }) })
		expect(await screen.findByRole('link', { name: 'Paintball night' })).toHaveAttribute(
			'href',
			'/events/paintball-night-12'
		)
		expect(await screen.findByRole('radio', { name: 'Going' })).toBeInTheDocument()
	})

	it('?tag= lists events with that tag from the search', async () => {
		const calls = mockFetch(({ url }) =>
			url.startsWith(`${HOSTS.api}/api/playerevents/v1/search?`)
				? { json: [event({ StartTime: iso(H), EndTime: iso(2 * H) })] }
				: undefined
		)
		renderWith(<SiteApp />, { path: '/events?tab=soon&tag=Party' })
		expect(await screen.findByRole('link', { name: 'Paintball night' })).toBeInTheDocument()
		expect(
			calls.some((c) => c.url === `${HOSTS.api}/api/playerevents/v1/search?query=%23party&take=100`)
		).toBe(true)
		expect(screen.getByRole('link', { name: 'Clear the #party filter' })).toHaveAttribute(
			'href',
			'/events?tab=soon'
		)
		await waitFor(() =>
			expect(screen.getByRole('tab', { name: /Active/ })).toHaveAttribute(
				'href',
				'/events?tag=party'
			)
		)
	})
})
