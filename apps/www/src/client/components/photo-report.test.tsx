import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { PhotoCard, useCheers } from './photo-feed'

import type { FeedPhoto } from './photo-feed'

const PHOTO: FeedPhoto = {
	id: 41,
	imageName: 'p.jpg',
	description: null,
	createdAt: '2026-10-14T10:00:00Z',
	cheerCount: 0,
	commentCount: 0,
	author: { accountId: 2, username: 'maker', displayName: 'Maker', profileImage: null },
	tagged: [],
	room: null,
}

function Card({ photo = PHOTO }: { photo?: FeedPhoto }) {
	const cheers = useCheers('/')
	return <PhotoCard photo={photo} cheers={cheers} />
}

describe('reporting a photo', () => {
	it('sends the picked category and details to the photo report route', async () => {
		const calls = mockFetch(() => ({ json: {} }))
		const user = userEvent.setup()
		renderWith(<Card />, { session: signedIn([]) })
		await user.click(screen.getByRole('button', { name: 'Report photo' }))
		const send = await screen.findByRole('button', { name: 'Send report' })
		expect(send).toBeDisabled()
		await user.click(screen.getByRole('combobox', { name: "What's wrong with it?" }))
		await user.click(await screen.findByRole('option', { name: 'Sexual content' }))
		await user.type(screen.getByLabelText('Anything else? (optional)'), 'gross')
		await user.click(send)
		await waitFor(() =>
			expect(calls.some((c) => c.url === `${HOSTS.api}/api/images/v1/41/report`)).toBe(true)
		)
		const report = calls.find((c) => c.url === `${HOSTS.api}/api/images/v1/41/report`)!
		expect(report.body).toEqual({ ReportCategory: 101, Details: 'gross' })
	})

	it("doesn't offer to report your own photo", () => {
		mockFetch(() => ({ json: {} }))
		renderWith(<Card photo={{ ...PHOTO, author: { ...PHOTO.author, accountId: 7 } }} />, {
			session: signedIn([]),
		})
		expect(screen.queryByRole('button', { name: 'Report photo' })).toBeNull()
	})

	it('sends a signed-out visitor to sign in', async () => {
		const calls = mockFetch(() => ({ json: {} }))
		const user = userEvent.setup()
		renderWith(<Card />, { path: '/u/maker' })
		await user.click(screen.getByRole('button', { name: 'Report photo' }))
		expect(window.location.pathname + window.location.search).toBe('/login?next=%2Fu%2Fmaker')
		expect(calls.some((c) => c.url.includes('/report'))).toBe(false)
	})
})
