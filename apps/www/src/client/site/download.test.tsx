import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { renderWith } from '@/test/utils'

import SiteApp from './SiteApp'

describe('download page', () => {
	it('shows a card/row per platform', async () => {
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
	})
})
