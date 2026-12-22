import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { StudioAccessPage } from '@/site/studio-access'
import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { StudioAccessListPage } from './studio-access'

import type { Recorded } from '@/test/utils'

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
	/** `/api/studio-access` as the www worker answers it: flat, one boolean per kind. */
	const mine = (on: Record<string, boolean> = {}) =>
		mockFetch(({ url }) =>
			url === '/api/studio-access'
				? {
						json: {
							'avatar-items': false,
							'avatar-costumes': false,
							'avatar-badges': false,
							'avatar-consumables': false,
							granted: false,
							avatar: false,
							screenshare: false,
							...on,
						},
					}
				: undefined
		)

	it('shows Studio on with the parts the account has', async () => {
		mine({ granted: true, avatar: true, 'avatar-badges': true })
		renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Studio on')).toBeInTheDocument()
		expect(screen.getByText('Rooms')).toBeInTheDocument()
		expect(screen.getByText('Upload room badges')).toBeInTheDocument()
		// nothing locked: parts the account lacks aren't listed
		expect(screen.queryByText('Avatar items')).not.toBeInTheDocument()
	})

	it('shows screenshare only to an account staff added to it', async () => {
		mine({ granted: true })
		const first = renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Studio on')).toBeInTheDocument()
		expect(screen.queryByText('Screenshare')).not.toBeInTheDocument()
		first.unmount()

		mine({ granted: true, screenshare: true })
		renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Screenshare')).toBeInTheDocument()
	})

	it('says when the account has no Studio access, and still shows its screenshare', async () => {
		mine({ screenshare: true, 'avatar-items': true })
		renderWith(<StudioAccessPage />, { session: signedIn() })
		expect(await screen.findByText('Studio turned off')).toBeInTheDocument()
		expect(screen.getByText('Screenshare')).toBeInTheDocument()
		// an Avatar Studio part does nothing without Studio itself
		expect(screen.queryByText('Rooms')).not.toBeInTheDocument()
		expect(screen.queryByText('Avatar items')).not.toBeInTheDocument()
	})
})
