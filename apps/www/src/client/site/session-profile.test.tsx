import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { ConfigProvider } from '@/lib/config'
import { SessionProvider, useSession } from '@/lib/session'
import { HOSTS, mockFetch, renderWith, signedIn, testConfig, tokenWith } from '@/test/utils'

import { profileTab } from './profile'
import SiteApp from './SiteApp'

function Status() {
	const { session } = useSession()
	return <output>{session.status}</output>
}

/** Real startup: no initial session, a stored token. */
function startWith(token: string) {
	localStorage.setItem('recflare_token', token)
	render(
		<ConfigProvider initial={testConfig()}>
			<SessionProvider>
				<Status />
			</SessionProvider>
		</ConfigProvider>
	)
}

describe('startup with a stored token', () => {
	it('is signed in only once account/me answers with an account', async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.accounts}/account/me`
				? { json: { accountId: 7, username: 'tester' } }
				: undefined
		)
		startWith(tokenWith([]))
		expect(screen.getByRole('status')).toHaveTextContent('unknown')
		await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('signedIn'))
	})

	it('drops a token that account/me refuses (401)', async () => {
		mockFetch(() => ({ status: 401, json: { error: 'Unauthorized' } }))
		startWith('stale-token')
		await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('signedOut'))
		expect(localStorage.getItem('recflare_token')).toBeNull()
	})

	it('drops a token whose account/me answer is not an account', async () => {
		mockFetch(() => ({ json: {} }))
		startWith('old-server-token')
		await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('signedOut'))
		expect(localStorage.getItem('recflare_token')).toBeNull()
	})
})

const PLAYER = {
	accountId: 7,
	username: 'tester',
	displayName: 'Tester',
	createdAt: '2026-01-02T00:00:00Z',
}

describe('profile tabs', () => {
	it('reads the tab from the URL, Photos by default', () => {
		expect(profileTab(null)).toBe('photos')
		expect(profileTab('events')).toBe('photos')
		expect(profileTab('rooms')).toBe('rooms')
		expect(profileTab('nope')).toBe('photos')
	})

	it('puts the staff link in the header, before the photos, and only for staff', async () => {
		mockFetch(({ url }) =>
			url.startsWith(`${HOSTS.accounts}/account/search`)
				? { json: [{ accountId: 3, username: 'bob', displayName: 'Bob' }] }
				: { json: [] }
		)
		const view = renderWith(<SiteApp />, { path: '/u/bob', session: signedIn(['moderator']) })
		const link = await screen.findByRole('link', { name: 'Open on the staff site' })
		expect(link.getAttribute('href')).toMatch(/\/players\/3\?tab=moderation$/)
		const photos = screen.getByRole('tab', { name: 'Photos' })
		expect(link.compareDocumentPosition(photos)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
		view.unmount()
		renderWith(<SiteApp />, { path: '/u/bob', session: signedIn([]) })
		await screen.findByRole('tab', { name: 'Photos' })
		expect(screen.queryByRole('link', { name: 'Open on the staff site' })).toBeNull()
	})

	it('defaults to Photos and links each tab', async () => {
		mockFetch(({ url }) =>
			url.startsWith(`${HOSTS.accounts}/account/search`) ? { json: [PLAYER] } : { json: [] }
		)
		renderWith(<SiteApp />, { path: '/u/tester' })
		expect(await screen.findByRole('tab', { name: 'Photos' })).toHaveAttribute(
			'aria-selected',
			'true'
		)
		expect(screen.getByRole('tab', { name: 'Photos' })).toHaveAttribute('href', '/u/tester')
		expect(screen.getByRole('tab', { name: 'Rooms' })).toHaveAttribute(
			'href',
			'/u/tester?tab=rooms'
		)
		expect(screen.queryByRole('tab', { name: 'Events' })).not.toBeInTheDocument()
		expect(await screen.findByText('No public photos.')).toBeInTheDocument()
	})
})
