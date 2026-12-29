import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn, testConfig, tokenWith } from '@/test/utils'

import SiteApp from './SiteApp'

/** A Turnstile stand-in that passes at once. */
function stubTurnstile() {
	const reset = vi.fn()
	window.turnstile = {
		render: (_el, opts) => {
			opts.callback('turnstile-ok')
			return 'w1'
		},
		reset,
		remove: vi.fn(),
	}
	return reset
}

const OPEN = testConfig({ signupEnabled: true, turnstileSiteKey: 'site-key' })

describe('create account', () => {
	it('sends username, email, password and the Turnstile token in one call', async () => {
		stubTurnstile()
		const token = tokenWith([])
		const calls = mockFetch(({ url }) => {
			if (url === '/api/signup') return { json: { access_token: token } }
			if (url === `${HOSTS.accounts}/account/me`)
				return { json: { accountId: 9, username: 'Newbie' } }
			return { json: {} }
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/signup?next=%2Frooms', config: OPEN })
		expect(screen.getByText('Letters and digits only, up to 50 characters.')).toBeInTheDocument()
		expect(screen.queryByText(/picked for you/)).not.toBeInTheDocument()
		await user.type(screen.getByLabelText('Username'), ' Newbie ')
		await user.type(screen.getByLabelText('Email'), 'new@example.org')
		await user.type(screen.getByLabelText('Password'), 'hunter22')
		await user.click(screen.getByRole('button', { name: 'Create account' }))
		await waitFor(() => expect(window.location.pathname).toBe('/rooms'))
		const signup = calls.find((c) => c.url === '/api/signup')!
		expect(signup.body).toEqual({
			username: 'Newbie',
			email: 'new@example.org',
			password: 'hunter22',
			turnstileToken: 'turnstile-ok',
		})
		expect(calls.some((c) => c.url.endsWith('/account/me/email'))).toBe(false)
		expect(localStorage.getItem('recflare_token')).toBe(token)
	})

	it('shows the server sentence as is and resets the bot check', async () => {
		const reset = stubTurnstile()
		mockFetch(({ url }) =>
			url === '/api/signup'
				? { status: 409, json: { error: 'That username is already taken.' } }
				: { json: {} }
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/signup', config: OPEN })
		await user.type(screen.getByLabelText('Username'), 'Taken')
		await user.type(screen.getByLabelText('Email'), 'a@example.org')
		await user.type(screen.getByLabelText('Password'), 'pw')
		await user.click(screen.getByRole('button', { name: 'Create account' }))
		expect(await screen.findByRole('alert')).toHaveTextContent('That username is already taken.')
		expect(reset).toHaveBeenCalled()
	})

	it('requires all three fields and refuses a username with other characters', async () => {
		stubTurnstile()
		const calls = mockFetch(() => ({ json: {} }))
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/signup', config: OPEN })
		for (const label of ['Username', 'Email', 'Password']) {
			expect(screen.getByLabelText(label)).toBeRequired()
		}
		await user.type(screen.getByLabelText('Username'), 'two words')
		await user.type(screen.getByLabelText('Email'), 'a@example.org')
		await user.type(screen.getByLabelText('Password'), 'pw')
		await user.click(screen.getByRole('button', { name: 'Create account' }))
		expect(await screen.findByRole('alert')).toHaveTextContent(/letters and digits only/)
		expect(calls.some((c) => c.url === '/api/signup')).toBe(false)
	})
})

describe('sign in', () => {
	it('posts the password grant as a form and goes to next', async () => {
		const token = tokenWith([])
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.auth}/connect/token`)
				return { json: { access_token: token, refresh_token: 'r' } }
			if (url === `${HOSTS.accounts}/account/me`)
				return { json: { accountId: 7, username: 'tester' } }
			return { json: {} }
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/login?next=%2Faccount%2Femail' })
		await user.type(screen.getByLabelText('Username'), 'tester')
		await user.type(screen.getByLabelText('Password'), 'hunter22')
		await user.click(screen.getByRole('button', { name: 'Sign in' }))
		await waitFor(() => expect(window.location.pathname).toBe('/account/email'))
		const grant = calls.find((c) => c.url.endsWith('/connect/token'))!
		expect(grant.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
		expect(grant.headers.Authorization).toBeUndefined()
		expect(grant.body).toEqual({
			grant_type: 'password',
			username: 'tester',
			platform: '4',
			password: 'hunter22',
		})
		expect(localStorage.getItem('recflare_token')).toBe(token)
		expect(calls.find((c) => c.url.endsWith('/account/me'))!.headers.Authorization).toBe(
			`Bearer ${token}`
		)
	})

	it('translates a refusal and ignores an unsafe next', async () => {
		mockFetch(() => ({
			status: 400,
			json: { error: 'invalid_grant', error_description: 'invalid account_id or password' },
		}))
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/login?next=%2F%2Fevil.example' })
		await user.type(screen.getByLabelText('Username'), 'x')
		await user.type(screen.getByLabelText('Password'), 'y')
		await user.click(screen.getByRole('button', { name: 'Sign in' }))
		expect(await screen.findByRole('alert')).toHaveTextContent(
			'That username or password is wrong.'
		)
		expect(screen.queryByText('invalid_grant')).not.toBeInTheDocument()
	})

	it('explains that signup is closed on /signup', () => {
		renderWith(<SiteApp />, { path: '/signup' })
		expect(screen.getByText("New accounts can't be created right now")).toBeInTheDocument()
		expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
		expect(screen.queryByRole('tab')).not.toBeInTheDocument()
	})

	it('shows the tabs when signup is open', () => {
		renderWith(<SiteApp />, {
			path: '/login?next=%2Frooms',
			config: testConfig({ signupEnabled: true, turnstileSiteKey: 'site-key' }),
		})
		expect(screen.getByRole('tab', { name: 'Create account' })).toHaveAttribute(
			'href',
			'/signup?next=%2Frooms'
		)
	})
})

describe('gated player pages', () => {
	it('sends a signed-out visitor from the dashboard to /login', async () => {
		renderWith(<SiteApp />, { path: '/account/email' })
		await waitFor(() => expect(window.location.pathname).toBe('/login'))
		// comes back to the same page after signing in
		expect(new URLSearchParams(window.location.search).get('next')).toBe('/account/email')
	})

	it('sends a signed-out visitor from /device to login with the code kept', async () => {
		renderWith(<SiteApp />, { path: '/device?user_code=ABCD-1234' })
		await waitFor(() => expect(window.location.pathname).toBe('/login'))
		expect(new URLSearchParams(window.location.search).get('next')).toBe(
			'/device?user_code=ABCD-1234'
		)
	})

	it('asks a signed-out visitor to sign in for an item', () => {
		const path = '/d/store/customavataritem/0f8e2b7c-1111-4222-8333-444455556666'
		renderWith(<SiteApp />, { path })
		expect(screen.getByText('Sign in to see this item')).toBeInTheDocument()
		const links = screen
			.getAllByRole('link', { name: 'Sign in' })
			.map((a) => a.getAttribute('href'))
		expect(links).toContain(`/login?next=${encodeURIComponent(path)}`)
	})
})

describe('account dashboard', () => {
	it('disables the username form with no changes left', () => {
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, {
			path: '/account/username',
			session: signedIn([], { username: 'tester', availableUsernameChanges: 0 }),
		})
		expect(screen.getByLabelText('New username')).toBeDisabled()
		expect(screen.getByRole('button', { name: 'Change username' })).toBeDisabled()
	})

	it('only enables the username button when the name changes, and shows a refusal', async () => {
		mockFetch(({ url }) =>
			url.endsWith('/account/me/username')
				? { json: { success: false, error: 'That name is taken.' } }
				: { json: [] }
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: '/account/username',
			session: signedIn([], { username: 'tester', availableUsernameChanges: 2 }),
		})
		expect(screen.getByText('2 changes remaining. A change is permanent.')).toBeInTheDocument()
		const button = screen.getByRole('button', { name: 'Change username' })
		expect(button).toBeDisabled()
		const input = screen.getByLabelText('New username')
		await user.clear(input)
		await user.type(input, ' tester ')
		expect(button).toBeDisabled()
		await user.clear(input)
		await user.type(input, 'newname')
		await user.click(button)
		expect(await screen.findByRole('alert')).toHaveTextContent('That name is taken.')
	})

	it('shows the staff site link to staff, and hides benefits when off', () => {
		mockFetch(() => ({ json: [] }))
		const { unmount } = renderWith(<SiteApp />, {
			path: '/account',
			session: signedIn(['developer']),
		})
		expect(screen.getByRole('link', { name: 'Staff site' })).toHaveAttribute(
			'href',
			`${HOSTS.admin}/`
		)
		expect(screen.queryByRole('link', { name: 'Claim benefits' })).not.toBeInTheDocument()
		unmount()
		// moderators get into the staff site too, so they get the link
		const { unmount: unmount2 } = renderWith(<SiteApp />, {
			path: '/account',
			session: signedIn(['moderator']),
		})
		expect(screen.getByRole('link', { name: 'Staff site' })).toBeInTheDocument()
		unmount2()
		renderWith(<SiteApp />, { path: '/account', session: signedIn([]) })
		expect(screen.queryByRole('link', { name: 'Staff site' })).not.toBeInTheDocument()
	})
})
