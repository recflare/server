import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import SiteApp from './SiteApp'

/** Dashboard → Password. RecFlare's `auth` checks the current password when the account has one. */

afterEach(() => vi.unstubAllGlobals())

const SLOW = { timeout: 8000 }

describe('Password section', () => {
	it('sends the current and the new password', async () => {
		const calls = mockFetch((r) =>
			r.url === `${HOSTS.auth}/account/me/changepassword` ? { json: { success: true } } : undefined
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/account/password', session: signedIn([]) })
		const input = await screen.findByLabelText('New password', undefined, SLOW)
		await user.type(screen.getByLabelText('Current password'), 'old-pass')
		await user.type(input, 'brand-new-pass')
		await user.click(screen.getByRole('button', { name: 'Change password' }))
		// a save collapses the row, taking the form with it
		await waitFor(() => expect(input).not.toBeInTheDocument())
		const sent = calls.find((c) => c.url === `${HOSTS.auth}/account/me/changepassword`)
		expect(sent?.method).toBe('POST')
		expect(sent?.body).toStrictEqual({ oldPassword: 'old-pass', newPassword: 'brand-new-pass' })
	})

	it('lets an account with no password yet leave the current one empty', async () => {
		const calls = mockFetch((r) =>
			r.url === `${HOSTS.auth}/account/me/changepassword` ? { json: { success: true } } : undefined
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/account/password', session: signedIn([]) })
		await user.type(await screen.findByLabelText('New password', undefined, SLOW), 'first-pass')
		await user.click(screen.getByRole('button', { name: 'Change password' }))
		await waitFor(() => expect(screen.queryByLabelText('New password')).not.toBeInTheDocument())
		const sent = calls.find((c) => c.url === `${HOSTS.auth}/account/me/changepassword`)
		expect(sent?.body).toStrictEqual({ oldPassword: '', newPassword: 'first-pass' })
	})
})
