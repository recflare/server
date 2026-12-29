import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import StaffApp from './StaffApp'

import type { Recorded } from '@/test/utils'

/**
 * The staff panel's forms: these drive the controls and check they send exactly what RecFlare's
 * routes take.
 */

const dev = () => signedIn(['developer'])

function api(
	extra: (r: Recorded) => { status?: number; json?: unknown } | undefined = () => undefined
) {
	return mockFetch((r) => {
		const hit = extra(r)
		if (hit) return hit
		const { url } = r
		if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
			return { json: [{ accountId: 3, username: 'bob', displayName: 'Bob' }] }
		if (url.startsWith(`${HOSTS.accounts}/account/search`))
			return { json: [{ accountId: 3, username: 'bob' }] }
		if (url === `${HOSTS.notify}/internal/broadcast`) return { json: { delivered: 4 } }
		if (url === `${HOSTS.notify}/internal/coach-message`)
			return { json: { delivered: 0, queued: true } }
		if (url === '/api/staff/online/gift-tokens') return { json: { paid: [1, 2] } }
		if (url === '/api/staff/players/3')
			return {
				json: { playerId: 3, reports: [], warnings: [], activeBan: null },
			}
		if (url === '/api/staff/players/3/gift-tokens') return { json: { balance: 900 } }
		return undefined
	})
}

const posts = (calls: Recorded[], url: string) =>
	calls.filter((c) => c.url === url && c.method !== 'GET')

describe('dashboard after the redesign', () => {
	it('sends the maintenance notice and a named coach message from Broadcasts', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/messages', session: dev() })
		const minutes = await screen.findByLabelText('Minutes until maintenance')
		await user.clear(minutes)
		await user.type(minutes, '10')
		await user.click(screen.getByRole('button', { name: 'Send maintenance notice' }))
		expect(await screen.findByText('Notified 4 connected clients.')).toBeInTheDocument()
		expect(posts(calls, `${HOSTS.notify}/internal/broadcast`)[0]!.body).toEqual({
			notificationType: 25,
			data: { StartsInMinutes: 10 },
		})

		await user.type(screen.getByLabelText('Recipient (optional)'), '@bob')
		await user.type(screen.getByLabelText('Message'), ' hi there ')
		await user.click(screen.getByRole('button', { name: 'Send to @bob' }))
		expect(
			await screen.findByText('@bob is offline; it will arrive when they next connect.')
		).toBeInTheDocument()
		expect(posts(calls, `${HOSTS.notify}/internal/coach-message`)[0]!.body).toEqual({
			playerId: 3,
			messageContent: 'hi there',
		})
	})

	it('drops tokens from Token drops', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/tokens', session: dev() })
		const online = (await screen.findByText('Online drop')).closest('form')!
		await user.type(within(online).getByLabelText('Gift box message'), 'Thanks!')
		await user.type(within(online).getByLabelText('Tokens per player'), '50')
		await user.click(within(online).getByRole('button', { name: 'Drop tokens' }))
		expect(await screen.findByText('Sent 50 tokens to 2 online players.')).toBeInTheDocument()
		expect(posts(calls, '/api/staff/online/gift-tokens')[0]!.body).toEqual({
			amount: 50,
			message: 'Thanks!',
		})
	})
})

describe('player history tabs after the redesign', () => {
	it('sends a token gift from the Gifts tab with the shared message', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, {
			path: '/players/3?tab=gifts',
			session: dev(),
		})
		await user.type(await screen.findByLabelText('Gift box message (optional)'), 'From staff')
		await user.type(screen.getByLabelText('Gift tokens'), '-25')
		await user.click(screen.getByRole('button', { name: 'Send tokens' }))
		expect(await screen.findByText('Took 25 tokens back. New balance: 900.')).toBeInTheDocument()
		expect(posts(calls, '/api/staff/players/3/gift-tokens')[0]!.body).toEqual({
			amount: -25,
			message: 'From staff',
		})
	})

	it('clears a password only after the confirmation, from the Account tab', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, {
			path: '/players/3?tab=account',
			session: dev(),
		})
		// RecFlare has no set-password: Clear password (clear-password) is the one control
		await user.click(await screen.findByRole('button', { name: 'Clear password' }))
		const confirm = await screen.findByRole('alertdialog')
		expect(posts(calls, '/api/staff/players/3/clear-password')).toHaveLength(0)
		await user.click(within(confirm).getByRole('button', { name: 'Clear password' }))
		await waitFor(() => expect(posts(calls, '/api/staff/players/3/clear-password')).toHaveLength(1))
	})
})
