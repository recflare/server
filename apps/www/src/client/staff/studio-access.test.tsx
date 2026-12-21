import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { StudioAccessPage } from '@/site/studio-access'
import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { StudioAccessListPage } from './studio-access'

import type { Recorded } from '@/test/utils'

/** Every account has Studio and screenshare; the list is only the extras. */

const none = {
	avatars: false,
	badges: false,
	roomie: false,
	consumables: false,
}

function api(extras = { ...none, badges: true }) {
	return mockFetch(({ url, method }) => {
		if (url === '/api/studio-access') return { json: { granted: true, extras } }
		if (url === '/api/staff/studio-access' && method === 'GET')
			return {
				json: {
					accounts: [
						{
							accountId: 3,
							username: 'bob',
							displayName: 'Bob',
							isDeveloper: false,
							permissions: { ...none, roomie: true },
						},
					],
					restricted: [
						{
							accountId: 9,
							username: 'zed',
							displayName: 'Zed',
							studio: false,
							screenshare: true,
						},
					],
				},
			}
		if (url === '/api/staff/studio-access/3' && method === 'GET')
			return {
				json: {
					accountId: 3,
					username: 'bob',
					granted: true,
					isDeveloper: false,
					permissions: { ...none, screenshare: true },
				},
			}
		if (url.startsWith('/api/staff/studio-access/3/') && method === 'PUT') return { json: {} }
		if (url === '/api/staff/studio-access' && method === 'POST')
			return {
				json: {
					accountId: 4,
					username: 'amy',
					permissions: [],
					alreadyGranted: false,
				},
			}
		return undefined
	})
}

const sent = (calls: Recorded[], url: string, method: string) =>
	calls.filter((c) => c.url === url && c.method === method)

/** The staff tab, matching the www worker's logic: one access kind at a time, server-whitelisted. */
function staffApi() {
	return mockFetch(({ url, method }) => {
		if (url.startsWith('/api/staff/studio-access?kind=') && method === 'GET') {
			const kind = new URL('http://x' + url).searchParams.get('kind')
			if (kind === 'studio')
				return {
					json: {
						accounts: [
							{
								accountId: 3,
								username: 'bob',
								displayName: 'Bob',
								enabled: true,
							},
						],
					},
				}
			return { json: { accounts: [] } }
		}
		if (url === '/api/staff/studio-access' && method === 'POST')
			return {
				json: {
					accountId: 4,
					username: 'amy',
					granted: true,
					alreadyGranted: false,
				},
			}
		if (url.startsWith('/api/staff/studio-access/') && method === 'DELETE')
			return { json: { granted: false, removed: true } }
		// the list has no pictures: they come from one bulk account lookup
		if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
			return { json: [{ accountId: 3, username: 'bob', profileImage: 'bob-pic' }] }
		return undefined
	})
}

describe('staff Studio access list', () => {
	it('lists the players who have the chosen kind, with a tab per kind', async () => {
		staffApi()
		renderWith(<StudioAccessListPage />, { session: signedIn(['developer']) })
		expect(await screen.findByRole('link', { name: 'Bob' })).toHaveAttribute(
			'href',
			'/players/3?tab=access'
		)
		expect(screen.getByText('@bob')).toBeInTheDocument()
		// custom scripting is not offered
		expect(screen.queryByRole('tab', { name: /scripting/i })).toBeNull()
		expect(screen.getByRole('tab', { name: 'Room uploads' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		expect(screen.getByRole('tab', { name: 'Badges' })).toBeInTheDocument()
		expect(screen.getByRole('tab', { name: 'Screen sharing' })).toBeInTheDocument()
	})

	it('adds a player to the chosen kind by username', async () => {
		const calls = staffApi()
		const user = userEvent.setup()
		renderWith(<StudioAccessListPage />, { session: signedIn(['developer']) })
		await user.type(await screen.findByLabelText('Username to add'), '@amy')
		await user.click(screen.getByRole('button', { name: 'Add' }))
		await waitFor(() =>
			expect(sent(calls, '/api/staff/studio-access', 'POST')[0]?.body).toStrictEqual({
				username: 'amy',
				kind: 'studio',
			})
		)
	})

	it('removes a player from the chosen kind with the kind in the query', async () => {
		const calls = staffApi()
		const user = userEvent.setup()
		renderWith(<StudioAccessListPage />, { session: signedIn(['developer']) })
		await user.click(await screen.findByRole('button', { name: 'Remove' }))
		await waitFor(() =>
			expect(sent(calls, '/api/staff/studio-access/3?kind=studio', 'DELETE')).toHaveLength(1)
		)
	})

	it('switches kind and loads that whitelist', async () => {
		staffApi()
		const user = userEvent.setup()
		renderWith(<StudioAccessListPage />, { session: signedIn(['developer']) })
		await screen.findByRole('link', { name: 'Bob' })
		await user.click(screen.getByRole('tab', { name: 'Screen sharing' }))
		expect(await screen.findByText('Nobody has Screen sharing access yet.')).toBeInTheDocument()
	})
})

describe('www Studio access page', () => {
	it('shows Studio and screenshare on, with the account’s extras', async () => {
		api()
		renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Studio on')).toBeInTheDocument()
		expect(screen.getByText('Upload room badges')).toBeInTheDocument()
		expect(screen.queryByText(/can't upload/i)).toBeNull()
	})

	it('says when there are no extras', async () => {
		api(none)
		renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Studio on')).toBeInTheDocument()
		// only what the account has: Rooms and Screenshare, no locked extras
		expect(screen.getByText('Rooms')).toBeInTheDocument()
		expect(screen.getByText('Screenshare')).toBeInTheDocument()
		expect(screen.queryByText('Avatar items')).not.toBeInTheDocument()
	})

	it('says when staff turned Studio off', async () => {
		mockFetch(({ url }) =>
			url === '/api/studio-access' ? { json: { granted: false, extras: none } } : undefined
		)
		renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Studio turned off')).toBeInTheDocument()
	})
})
