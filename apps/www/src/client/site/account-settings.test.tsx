import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { accountSection, resolveSection, spaceSection } from './account'
import { groupSecret, moveItem } from './account-settings'
import { secondFactorAsked } from './login'
import SiteApp from './SiteApp'

const toasted = vi.hoisted(() => ({ success: vi.fn() }))
vi.mock('sonner', async (original) => ({
	...(await original<Record<string, unknown>>()),
	toast: Object.assign(vi.fn(), toasted),
}))

/** The whole site mounts first, which can take a while when the suite runs in parallel. */
const SLOW = { timeout: 8000 }

describe('dashboard sections ported from RecFlare', () => {
	it('reorders a showcase without stepping off either end', () => {
		expect(moveItem([1, 2, 3], 0, 1)).toEqual([2, 1, 3])
		expect(moveItem([1, 2, 3], 2, -1)).toEqual([1, 3, 2])
		expect(moveItem([1, 2, 3], 0, -1)).toEqual([1, 2, 3])
		expect(moveItem([1, 2, 3], 2, 1)).toEqual([1, 2, 3])
	})

	it('shows the authenticator key in groups of four', () => {
		expect(groupSecret('ABCDEFGHIJKL')).toBe('ABCD EFGH IJKL')
		expect(groupSecret('ABCDEF')).toBe('ABCD EF')
	})

	it("reads which second factor auth's refusal asks for", () => {
		expect(secondFactorAsked('continue_2fa')).toBe('totp')
		expect(secondFactorAsked('security_code required')).toBe('email')
		expect(secondFactorAsked('invalid_grant')).toBeNull()
		expect(secondFactorAsked(undefined)).toBeNull()
	})

	it('finds a section by its path, including the ones whose path is not their key', () => {
		// a setting's address shows its page, with the row to open
		expect(accountSection('showcase', false)).toBe('profile')
		expect(accountSection('display-name', false)).toBe('profile')
		expect(accountSection('two-factor', false)).toBe('security')
		expect(accountSection('delete', false)).toBe('security')
		expect(accountSection('nonsense', false)).toBe('profile')
		expect(resolveSection('account', 'display-name', false)).toEqual({
			section: 'profile',
			open: 'displayname',
		})
		expect(resolveSection('account', 'displayname', false).open).toBe('displayname')
		expect(resolveSection('account', 'two-factor', false)).toEqual({
			section: 'security',
			open: 'twofactor',
		})
		expect(resolveSection('account', 'twofactor', false).open).toBe('twofactor')
		expect(resolveSection('account', 'security', false)).toEqual({
			section: 'security',
			open: null,
		})
		expect(resolveSection('account', 'nonsense', false)).toEqual({ section: 'profile', open: null })
		// what you make lives in Account too
		expect(spaceSection('account', 'shirt', false)).toBe('shirt')
		expect(spaceSection('account', 'rooms', false)).toBe('rooms')
		expect(spaceSection('account', 'inventions', false)).toBe('inventions')
	})

	it('lists sign-in settings as rows that open in place, Delete account apart and last', async () => {
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/account/security', session: signedIn([]) })
		const nav = await screen.findByRole('navigation', { name: 'Account dashboard' }, SLOW)
		expect(within(nav).getByRole('link', { name: 'Sign-in and security' })).toHaveAttribute(
			'aria-current',
			'page'
		)
		// single settings are rows on the page, not entries in the menu
		expect(within(nav).queryByRole('link', { name: 'Password' })).toBeNull()
		const main = screen.getByRole('main')
		const rows = within(main)
			.getAllByRole('button', { expanded: false })
			.map((b) => b.textContent)
		expect(rows).toEqual([
			expect.stringMatching(/^Username/),
			expect.stringMatching(/^Email/),
			expect.stringMatching(/^Password/),
			expect.stringMatching(/^Two-factor sign-in/),
			expect.stringMatching(/^Delete account/),
		])
		// no row leads away to a page of its own
		for (const h of ['username', 'email', 'password', 'two-factor', 'delete'])
			expect(main.querySelector(`a[href="/account/${h}"]`)).toBeNull()
		const lists = main.querySelectorAll('ul')
		expect(lists[lists.length - 1]!.textContent).toMatch(/^Delete account/)
	})

	it('puts every section in one menu, with a divider before the Creator entries', async () => {
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/account/inventions', session: signedIn([]) })
		const main = await screen.findByRole('main')
		const navs = await screen.findAllByRole('navigation', { name: 'Account dashboard' }, SLOW)
		expect(navs).toHaveLength(1)
		const nav = navs[0]!
		// no tab row, and each section is titled by its own name
		expect(within(main).queryByRole('tab')).toBeNull()
		expect(within(main).getByRole('heading', { level: 1, name: 'Inventions' })).toBeInTheDocument()
		const order = Array.from(nav.querySelectorAll('a,[role=separator]')).map((n) =>
			n.getAttribute('role') === 'separator' ? '|' : n.textContent!.trim()
		)
		const sep = order.indexOf('|')
		expect(sep).toBeGreaterThan(0)
		expect(order.slice(0, sep)).toEqual(
			expect.arrayContaining(['Profile', 'My photos', 'Messages', 'Sign-in and security'])
		)
		expect(order.slice(0, sep)).not.toContain('Rooms')
		expect(order.slice(sep + 1)).toEqual([
			'Rooms',
			'Events',
			'Avatar items',
			'Inventions',
			'Studio access',
		])
		expect(within(nav).getByText('Creator')).toBeInTheDocument()
		expect(within(nav).getByRole('link', { name: 'Inventions' })).toHaveAttribute(
			'aria-current',
			'page'
		)
		for (const h of ['rooms', 'items', 'inventions', 'studio'])
			expect(nav.querySelector(`a[href="/account/${h}"]`)).not.toBeNull()
	})

	it('opens a row in place, one at a time, and closes it with Cancel or Esc', async () => {
		mockFetch(() => ({ json: [] }))
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/account/security', session: signedIn([]) })
		const main = await screen.findByRole('main')
		const password = await within(main).findByRole('button', { name: /^Password/ }, SLOW)
		const username = within(main).getByRole('button', { name: /^Username/ })
		expect(password).toHaveAttribute('aria-expanded', 'false')
		await user.click(password)
		expect(password).toHaveAttribute('aria-expanded', 'true')
		const region = within(main).getByRole('region', { name: 'Password' })
		expect(password).toHaveAttribute('aria-controls', region.id)
		// the form sits inside the same list as its row, and takes focus
		expect(password.closest('ul')).toContainElement(region)
		expect(within(region).getByLabelText('New password')).toBeVisible()
		await waitFor(() => expect(within(region).getByLabelText('Current password')).toHaveFocus())
		// opening another closes it
		await user.click(username)
		expect(username).toHaveAttribute('aria-expanded', 'true')
		expect(password).toHaveAttribute('aria-expanded', 'false')
		expect(within(main).queryByRole('region', { name: 'Password' })).toBeNull()
		expect(within(main).getByRole('region', { name: 'Username' })).toBeInTheDocument()
		// Cancel closes and hands focus back to the row
		await user.click(within(main).getByRole('button', { name: 'Cancel' }))
		expect(username).toHaveAttribute('aria-expanded', 'false')
		expect(username).toHaveFocus()
		// so does Esc, from inside the form
		await user.click(username)
		await user.keyboard('{Escape}')
		expect(username).toHaveAttribute('aria-expanded', 'false')
		expect(username).toHaveFocus()
		// and clicking the open row again
		await user.click(password)
		await user.click(password)
		expect(password).toHaveAttribute('aria-expanded', 'false')
	})

	it('collapses after a save and shows the new value on the row', async () => {
		toasted.success.mockClear()
		const calls = mockFetch(({ url, method }) =>
			url === `${HOSTS.accounts}/account/me/displayname` && method === 'PUT'
				? { json: {} }
				: { json: [] }
		)
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: '/account',
			session: signedIn([], { displayName: 'Old name' }),
		})
		const main = await screen.findByRole('main')
		const row = await within(main).findByRole('button', { name: /^Display name/ }, SLOW)
		expect(row).toHaveTextContent('Old name')
		await user.click(row)
		const box = within(within(main).getByRole('region', { name: 'Display name' })).getByLabelText(
			'Display name'
		)
		await user.clear(box)
		await user.type(box, 'New name')
		await user.click(within(main).getByRole('button', { name: 'Save display name' }))
		await waitFor(() => expect(row).toHaveAttribute('aria-expanded', 'false'))
		expect(row).toHaveTextContent('New name')
		expect(toasted.success).toHaveBeenCalledWith('Display name saved.')
		expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ displayName: 'New name' })
	})

	it('opens the row a setting address names, on its parent page', async () => {
		const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/account/two-factor', session: signedIn([]) })
		const main = await screen.findByRole('main')
		const row = await within(main).findByRole('button', { name: /^Two-factor sign-in/ }, SLOW)
		expect(row).toHaveAttribute('aria-expanded', 'true')
		expect(
			within(main).getByRole('heading', { level: 1, name: 'Sign-in and security' })
		).toBeVisible()
		expect(within(main).getByRole('button', { name: /^Password/ })).toHaveAttribute(
			'aria-expanded',
			'false'
		)
		expect(scrolled).toHaveBeenCalled()
		scrolled.mockRestore()
	})

	it('showcases a room the player made and saves the list', async () => {
		const mine = [
			{ RoomId: 7, Name: 'TreeHouse', Accessibility: 1, CreatorAccountId: 1 },
			{ RoomId: 8, Name: 'SecretLab', Accessibility: 0, CreatorAccountId: 1 },
			{ RoomId: 9, Name: 'CoOwned', Accessibility: 1, CreatorAccountId: 55 },
		]
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: mine }
			if (url.startsWith(`${HOSTS.rooms}/showcase/`)) return { json: [] }
			if (url === '/api/account/showcase' && method === 'PUT') return { json: { roomIds: [7] } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: '/account/showcase',
			session: signedIn([], { accountId: 1, username: 'tester' }),
		})
		const save = await screen.findByRole('button', { name: 'Save showcase' }, SLOW)
		expect(save).toBeDisabled()
		await user.click(screen.getByRole('combobox', { name: 'Add a room' }))
		// only the public room this player created is offered
		expect(screen.queryByRole('option', { name: 'SecretLab' })).not.toBeInTheDocument()
		expect(screen.queryByRole('option', { name: 'CoOwned' })).not.toBeInTheDocument()
		await user.click(await screen.findByRole('option', { name: /TreeHouse/ }))
		await user.click(save)
		await waitFor(() => expect(toasted.success).toHaveBeenCalledWith('Showcasing 1 room.'))
		expect(screen.getByRole('button', { name: /^Showcased rooms/ })).toHaveAttribute(
			'aria-expanded',
			'false'
		)
		const put = calls.find((c) => c.url === '/api/account/showcase')
		expect(put?.body).toEqual({ roomIds: [7] })
	})

	it('asks for the username before marking the account for deletion', async () => {
		mockFetch(() => ({ json: [] }))
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: '/account/delete',
			session: signedIn([], { username: 'tester' }),
		})
		const region = await screen.findByRole('region', { name: 'Delete account' }, SLOW)
		const button = within(region).getByRole('button', { name: 'Delete account' })
		expect(button).toBeDisabled()
		await user.type(screen.getByLabelText(/Type your username/), 'TESTER')
		expect(button).toBeEnabled()
	})
})
