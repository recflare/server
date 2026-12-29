import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn, testConfig, tokenWith } from '@/test/utils'

import {
	cleanCode,
	DISCORD_LOGIN_NEXT_KEY,
	DISCORD_LOGIN_STATE_KEY,
	readPendingEmail,
} from './recover'
import { matchSiteRoute } from './routes'
import SiteApp from './SiteApp'

/** The whole site mounts first, which can take a while when the suite runs in parallel. */
const SLOW = { timeout: 8000 }

afterEach(() => {
	vi.unstubAllGlobals()
	sessionStorage.clear()
})

describe('sign-in side doors ported from RecFlare', () => {
	it('routes the three pages', () => {
		expect(matchSiteRoute('/reset-password').page).toBe('recoverPassword')
		expect(matchSiteRoute('/confirm-email').page).toBe('confirmEmail')
		expect(matchSiteRoute('/login/discord').page).toBe('discordLogin')
	})

	it('reads a waiting email change, and nothing when none is waiting', () => {
		expect(readPendingEmail({ pending: 'new@x.org', sentTo: 'old@x.org' })).toEqual({
			pending: 'new@x.org',
			sentTo: 'old@x.org',
		})
		expect(readPendingEmail({ pending: null, sentTo: null })).toBeNull()
		expect(readPendingEmail(undefined)).toBeNull()
		expect(cleanCode(' 123 456 ')).toBe('123456')
	})

	it('emails a recovery code, then sets the password with it', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.auth}/account/recoverpassword`) return { json: { Success: true } }
			if (url === `${HOSTS.auth}/account/resetpassword`) return { json: { Success: true } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/reset-password' })
		await user.type(await screen.findByLabelText('Email address', undefined, SLOW), 'me@x.org')
		await user.click(screen.getByRole('button', { name: 'Email me a code' }))
		await user.type(await screen.findByLabelText('Code'), '123 456')
		await user.type(screen.getByLabelText('New password'), 'brand-new-pass')
		await user.click(screen.getByRole('button', { name: 'Set password' }))
		expect(await screen.findByText('Your new password is set')).toBeInTheDocument()
		expect(calls.find((c) => c.url.endsWith('/recoverpassword'))?.body).toEqual({
			email: 'me@x.org',
		})
		expect(calls.find((c) => c.url.endsWith('/resetpassword'))?.body).toEqual({
			email: 'me@x.org',
			code: '123456',
			newPassword: 'brand-new-pass',
		})
	})

	it("shows auth's refusal when the recovery email can't be sent", async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.auth}/account/recoverpassword`
				? { json: { Success: false, Error: 'Too many attempts. Try again later.' } }
				: undefined
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/reset-password' })
		await user.type(await screen.findByLabelText('Email address', undefined, SLOW), 'me@x.org')
		await user.click(screen.getByRole('button', { name: 'Email me a code' }))
		expect(await screen.findByText('Too many attempts. Try again later.')).toBeInTheDocument()
		expect(screen.queryByLabelText('Code')).not.toBeInTheDocument()
	})

	it("opens on the password step when the email's link carries a code", async () => {
		mockFetch(() => undefined)
		renderWith(<SiteApp />, { path: '/reset-password?email=me%40x.org&code=654321' })
		expect(await screen.findByLabelText('Code', undefined, SLOW)).toHaveValue('654321')
		expect(screen.getByLabelText('Email address')).toHaveValue('me@x.org')
	})

	it('confirms an email change in two codes', async () => {
		let step = 0
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.accounts}/account/me/email/pending`)
				return { json: { pending: 'new@x.org', sentTo: 'old@x.org' } }
			if (url === `${HOSTS.accounts}/account/me/email/confirm`) {
				step += 1
				return step === 1
					? { json: { pending: 'new@x.org', sentTo: 'new@x.org', applied: false } }
					: { json: { pending: null, sentTo: null, applied: true } }
			}
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/confirm-email?code=111111', session: signedIn([]) })
		const code = await screen.findByLabelText('Code', undefined, SLOW)
		expect(code).toHaveValue('111111')
		await user.click(screen.getByRole('button', { name: 'Confirm' }))
		expect(await screen.findByText(/A second code was emailed to new@x.org/)).toBeInTheDocument()
		await waitFor(() => expect(code).toHaveValue(''))
		await user.type(code, '222222')
		await user.click(screen.getByRole('button', { name: 'Confirm' }))
		expect(await screen.findByText("Your account's email is now new@x.org.")).toBeInTheDocument()
		const sent = calls.filter((c) => c.url.endsWith('/email/confirm')).map((c) => c.body)
		expect(sent).toEqual([{ code: '111111' }, { code: '222222' }])
	})

	it('says so when no email change is waiting', async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.accounts}/account/me/email/pending`
				? { json: { pending: null, sentTo: null } }
				: undefined
		)
		renderWith(<SiteApp />, { path: '/confirm-email', session: signedIn([]) })
		expect(await screen.findByText('No email change is waiting', undefined, SLOW)).toBeVisible()
	})

	it('stages an email change on the dashboard and asks for its code', async () => {
		let staged = false
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.accounts}/account/me/email/pending`)
				return {
					json: staged ? { pending: 'new@x.org', sentTo: 'old@x.org' } : { pending: null },
				}
			if (url === `${HOSTS.accounts}/account/me/email` && method === 'POST') {
				staged = true
				return { json: {} }
			}
			if (url === `${HOSTS.accounts}/account/me/email/confirm`)
				return { json: { pending: null, sentTo: null, applied: true } }
			return { json: [] }
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: '/account/email',
			session: signedIn([], { email: 'old@x.org' }),
		})
		const field = await screen.findByLabelText('Email address', undefined, SLOW)
		expect(screen.queryByLabelText('Code')).not.toBeInTheDocument()
		await user.clear(field)
		await user.type(field, 'new@x.org')
		await user.click(screen.getByRole('button', { name: 'Save email' }))
		expect(await screen.findByText(/A six-digit code was emailed to old@x.org/)).toBeVisible()
		await user.type(screen.getByLabelText('Code'), '123456')
		await user.click(screen.getByRole('button', { name: 'Confirm' }))
		await waitFor(() => expect(screen.queryByRole('region', { name: 'Email' })).toBeNull())
		expect(screen.getByRole('button', { name: /^Email/ })).toHaveTextContent('new@x.org')
		expect(calls.find((c) => c.url.endsWith('/email/confirm'))?.body).toEqual({ code: '123456' })
	})

	it('offers Discord sign-in only when the server names its URL', async () => {
		mockFetch(() => undefined)
		const { unmount } = renderWith(<SiteApp />, { path: '/login' })
		await screen.findByRole('button', { name: 'Sign in' }, SLOW)
		expect(screen.queryByRole('button', { name: /Sign in with Discord/ })).toBeNull()
		unmount()
		renderWith(<SiteApp />, {
			path: '/login',
			config: testConfig({ discordLoginUrl: 'https://discord.test/oauth2/authorize?client_id=1' }),
		})
		expect(
			await screen.findByRole('button', { name: /Sign in with Discord/ }, SLOW)
		).toBeInTheDocument()
	})

	it("redeems Discord's code once the state matches, and signs in", async () => {
		const token = tokenWith([])
		sessionStorage.setItem(DISCORD_LOGIN_STATE_KEY, 'nonce-1')
		sessionStorage.setItem(DISCORD_LOGIN_NEXT_KEY, '/account/email')
		const calls = mockFetch(({ url }) => {
			if (url === '/api/login/discord') return { json: { access_token: token, created: false } }
			if (url === `${HOSTS.accounts}/account/me`)
				return { json: { accountId: 7, username: 'tester' } }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/login/discord?code=abc&state=nonce-1' })
		await waitFor(() => expect(window.location.pathname).toBe('/account/email'), SLOW)
		expect(calls.find((c) => c.url === '/api/login/discord')?.body).toEqual({ code: 'abc' })
		expect(sessionStorage.getItem(DISCORD_LOGIN_STATE_KEY)).toBeNull()
	})

	it("refuses a Discord return that this browser didn't start", async () => {
		sessionStorage.setItem(DISCORD_LOGIN_STATE_KEY, 'nonce-1')
		const calls = mockFetch(() => undefined)
		renderWith(<SiteApp />, { path: '/login/discord?code=other&state=forged' })
		expect(
			await screen.findByText(/didn't start in this browser/, undefined, SLOW)
		).toBeInTheDocument()
		expect(calls.some((c) => c.url === '/api/login/discord')).toBe(false)
		// the code is dropped from the address at once
		expect(window.location.search).toBe('')
	})

	it('tells a player whose account Discord just made to set a password', async () => {
		const token = tokenWith([])
		sessionStorage.setItem(DISCORD_LOGIN_STATE_KEY, 'nonce-2')
		mockFetch(({ url }) => {
			if (url === '/api/login/discord') return { json: { access_token: token, created: true } }
			if (url === `${HOSTS.accounts}/account/me`)
				return { json: { accountId: 7, username: 'fresh' } }
			return { json: [] }
		})
		renderWith(<SiteApp />, { path: '/login/discord?code=new&state=nonce-2' })
		expect(await screen.findByText('Welcome to RecFlare', undefined, SLOW)).toBeInTheDocument()
		expect(screen.getByRole('link', { name: 'Set a password' })).toHaveAttribute(
			'href',
			'/account/password'
		)
	})
})
