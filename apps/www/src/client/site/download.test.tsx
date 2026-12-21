import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWith } from '@/test/utils'

import SiteApp from './SiteApp'

describe('download page', () => {
	it('shows a card/row per platform, each with a "need help installing" link', async () => {
		renderWith(<SiteApp />, { path: '/download' })
		await screen.findByRole('heading', { level: 1, name: 'Download RecFlare' })
		for (const name of [
			'RecFlare for PC',
			'Linux & Steam Deck',
			'Meta Quest',
			'Quest sideload (APK)',
		]) {
			expect(screen.getByRole('heading', { name })).toBeInTheDocument()
		}
		const help = screen.getAllByRole('link', { name: 'Need help installing?' })
		expect(help).toHaveLength(4)
		expect(help.map((a) => a.getAttribute('href'))).toEqual([
			'/help/install-pc',
			'/help/install-linux',
			'/help/install-quest',
			'/help/sideload-quest',
		])
	})
})
