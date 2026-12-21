import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import SiteApp from './SiteApp'

import type { Recorded } from '@/test/utils'

function api(
	extra: (r: Recorded) => { status?: number; json?: unknown } | undefined = () => undefined
) {
	return mockFetch((r) => {
		const hit = extra(r)
		if (hit) return hit
		if (r.url.startsWith(`${HOSTS.api}/api/playerevents/v1/searchlive`)) return { json: [] }
		if (r.url.startsWith(`${HOSTS.rooms}/`)) return { json: [] }
		if (r.url.startsWith(`${HOSTS.accounts}/`)) return { json: [] }
		return undefined
	})
}

describe('RSVP on event cards', () => {
	const event = {
		PlayerEventId: 12,
		CreatorPlayerId: 3,
		RoomId: 2,
		Name: 'Build night',
		StartTime: new Date(Date.now() - 600_000).toISOString(),
		EndTime: new Date(Date.now() + 3_600_000).toISOString(),
		AttendeeCount: 4,
		Accessibility: 1,
	}

	it('reads the current answer and changes it', async () => {
		const calls = api((r) => {
			if (r.url.startsWith(`${HOSTS.api}/api/playerevents/v1/searchlive`)) return { json: [event] }
			if (r.url === `${HOSTS.api}/api/playerevents/v1/12/responses`)
				return { json: [{ PlayerEventResponseId: 1, PlayerEventId: 12, PlayerId: 7, Type: 1 }] }
			if (r.url === `${HOSTS.api}/api/playerevents/v1/respond`)
				return { json: { PlayerEvent: { ...event, AttendeeCount: 5 }, Result: 0 } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/events', session: signedIn([]) })
		const interested = await screen.findByRole('radio', { name: 'Interested' })
		await waitFor(() => expect(interested).toHaveAttribute('aria-checked', 'true'))
		expect(screen.getByText('4 going')).toBeInTheDocument()
		await user.click(screen.getByRole('radio', { name: 'Going' }))
		expect(await screen.findByText('5 going')).toBeInTheDocument()
		const post = calls.find((c) => c.url.endsWith('/respond'))!
		expect(post.method).toBe('POST')
		expect(post.body).toEqual({ PlayerEventId: 12, Type: 0 })
		expect(post.headers.Authorization).toMatch(/^Bearer /)
	})

	it('asks a signed-out visitor to sign in', async () => {
		api((r) =>
			r.url.startsWith(`${HOSTS.api}/api/playerevents/v1/searchlive`)
				? { json: [event] }
				: undefined
		)
		renderWith(<SiteApp />, { path: '/events' })
		expect(await screen.findByRole('link', { name: 'Sign in to RSVP' })).toHaveAttribute(
			'href',
			'/login?next=%2Fevents'
		)
	})
})
