import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { mockFetch, renderWith } from '@/test/utils'

import SiteApp from './SiteApp'

const STATS = {
	range: '24h',
	bucketSeconds: 300,
	from: 1_700_000_000,
	to: 1_700_086_400,
	online: 3,
	peak: 5,
	average: 2.5,
	points: [{ t: 1_700_000_300, players: 2 }],
}

function api() {
	return mockFetch(({ url }) => {
		if (url.startsWith('/api/stats/online')) return { json: STATS }
		return { json: {} }
	})
}

describe('stats page', () => {
	it('is linked from the footer', async () => {
		api()
		renderWith(<SiteApp />, { path: '/stats' })
		const footer = (await screen.findAllByRole('contentinfo'))[0]!
		expect(within(footer).getByRole('link', { name: 'Stats' })).toHaveAttribute('href', '/stats')
	})
})
