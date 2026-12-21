import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWith } from '@/test/utils'

import SiteApp from './SiteApp'

describe('help center', () => {
	it('landing shows the search band, topic blocks and promoted articles, no sign-in needed', async () => {
		renderWith(<SiteApp />, { path: '/help' })
		await screen.findByRole('heading', { level: 1, name: 'How can we help?' })
		expect(screen.getByRole('searchbox', { name: 'Search the help center' })).toBeInTheDocument()
		expect(screen.getByRole('link', { name: /Getting started/ })).toHaveAttribute(
			'href',
			'/help/c/start'
		)
		const promoted = screen.getByRole('region', { name: 'Promoted articles' })
		expect(within(promoted).getByRole('link', { name: /Create your account/ })).toHaveAttribute(
			'href',
			'/help/create-account'
		)
	})

	it('a category page lists its articles', async () => {
		renderWith(<SiteApp />, { path: '/help/c/start' })
		await screen.findByRole('heading', { level: 1, name: 'Getting started' })
		expect(screen.getByRole('link', { name: /Install on Meta Quest/ })).toHaveAttribute(
			'href',
			'/help/install-quest'
		)
	})

	it('an article renders its title, breadcrumb and body', async () => {
		renderWith(<SiteApp />, { path: '/help/bans-appeals' })
		await screen.findByRole('heading', { level: 1, name: 'Bans' })
		const crumb = screen.getByRole('navigation', { name: /breadcrumb/i })
		expect(within(crumb).getByRole('link', { name: 'RecFlare Help Center' })).toHaveAttribute(
			'href',
			'/help'
		)
		expect(within(crumb).getByRole('link', { name: 'Rules, reports & bans' })).toHaveAttribute(
			'href',
			'/help/c/rules'
		)
		// the section's other articles sit beside it, with this one marked as the current page
		const section = screen.getByRole('navigation', { name: 'Articles in this section' })
		expect(within(section).getByRole('link', { name: 'Bans' })).toHaveAttribute(
			'aria-current',
			'page'
		)
		expect(screen.getByText(/A timed ban ends on its own/)).toBeInTheDocument()
	})

	it('renders inline links in body text as real links', async () => {
		renderWith(<SiteApp />, { path: '/help/create-account' })
		await screen.findByRole('heading', { level: 1, name: 'Create your account' })
		expect(screen.getByRole('link', { name: 'the sign-up page' })).toHaveAttribute(
			'href',
			'/signup'
		)
	})

	it('the sideload article shows the command and a download element', async () => {
		renderWith(<SiteApp />, { path: '/help/sideload-quest' })
		await screen.findByRole('heading', { level: 1, name: 'Sideload on Meta Quest' })
		expect(screen.getByText('adb install -r recflare-quest.apk')).toBeInTheDocument()
		// No config in the test, so the download link falls back to the Discord notice.
		expect(screen.getByText(/No download link here yet/)).toBeInTheDocument()
		// "On this page" TOC anchors to the headings, and callouts are labelled.
		const toc = screen.getByRole('navigation', { name: 'On this page' })
		expect(within(toc).getByRole('link', { name: '2. Install the APK' })).toHaveAttribute(
			'href',
			'#2-install-the-apk'
		)
		expect(screen.getByText('Tip')).toBeInTheDocument()
		expect(screen.getByText('Was this article helpful?')).toBeInTheDocument()
	})

	it('an unknown article slug shows a not-found notice', async () => {
		renderWith(<SiteApp />, { path: '/help/does-not-exist' })
		await screen.findByText('Article not found')
		expect(screen.getByRole('link', { name: /Back to the help center/ })).toHaveAttribute(
			'href',
			'/help'
		)
	})
})
