import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { cropRect, outputSize } from '@/lib/crop'
import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { accountSection } from './account'
import SiteApp from './SiteApp'

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('sonner', async (orig) => ({ ...(await orig<Record<string, unknown>>()), toast }))
vi.mock('@/lib/crop', async (orig) => ({
	...(await orig<Record<string, unknown>>()),
	exportJpeg: vi.fn(async () => new Blob(['jpeg'], { type: 'image/jpeg' })),
}))

const BANNER_PUT = `${HOSTS.accounts}/account/me/bannerimage`

describe('banner crop maths', () => {
	it('fills a 16:9 frame at zoom 1 and keeps the crop on the picture', () => {
		// a 4000×2000 picture is wider than 16:9: the crop is the full height
		const full = cropRect(4000, 2000, 1, 0, 0)
		expect(full).toMatchObject({ x: 0, y: 0, height: 2000 })
		expect(full.width).toBeCloseTo((2000 * 16) / 9)
		const r = cropRect(4000, 2000, 1, 4000, 1000)
		expect(r.x + r.width).toBeCloseTo(4000)
		// zoom 2 shows half as much, around the centre
		const z = cropRect(1920, 1080, 2, 960, 540)
		expect(z).toEqual({ x: 480, y: 270, width: 960, height: 540 })
	})

	it('exports at most 1920×1080, never upscaling', () => {
		expect(outputSize({ x: 0, y: 0, width: 3840, height: 2160 })).toEqual({
			width: 1920,
			height: 1080,
		})
		expect(outputSize({ x: 0, y: 0, width: 960, height: 540 })).toEqual({
			width: 960,
			height: 540,
		})
	})
})

describe('Profile section: banner', () => {
	beforeEach(() => {
		toast.success.mockClear()
		URL.createObjectURL = vi.fn(() => 'blob:x')
		URL.revokeObjectURL = vi.fn()
	})
	afterEach(() => vi.unstubAllGlobals())

	it("is Account's first page, with the rest of the profile beside it", async () => {
		expect(accountSection('', false)).toBe('profile')
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/account/profile', session: signedIn([]) })
		// the old address goes to the new one
		await waitFor(() => expect(window.location.pathname).toBe('/account'))
		// the settings are rows that open in place, not links to pages of their own
		expect(await screen.findByRole('button', { name: /^Display name/ })).toHaveAttribute(
			'aria-expanded',
			'false'
		)
		expect(screen.getByRole('button', { name: /^Showcased rooms/ })).toHaveAttribute(
			'aria-expanded',
			'false'
		)
	})

	it('uploads a cropped banner, then sets it', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/images/v4/uploadsaved`)
				return { json: { ImageName: 'new-banner.jpg' } }
			if (url === BANNER_PUT) return { json: { success: true } }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/account/profile', session: signedIn([]) })
		expect(await screen.findByText('No banner yet')).toBeInTheDocument()
		await user.upload(
			screen.getByLabelText('Choose a banner picture'),
			new File(['x'], 'beach.png', { type: 'image/png' })
		)
		const dialog = await screen.findByRole('dialog', { name: 'Crop your banner' })
		const img = within(dialog).getByAltText('The picture you chose')
		Object.defineProperty(img, 'naturalWidth', { value: 3000 })
		Object.defineProperty(img, 'naturalHeight', { value: 2000 })
		fireEvent.load(img)
		await user.click(within(dialog).getByRole('button', { name: 'Use this banner' }))

		await waitFor(() => expect(calls.some((c) => c.url === BANNER_PUT)).toBe(true))
		const up = calls.find((c) => c.url.endsWith('/uploadsaved'))!
		expect(up.method).toBe('POST')
		const fd = up.body as FormData
		expect(fd.get('imgMeta')).toBe('{"savedImageType":4}')
		expect((fd.get('image') as File).type).toBe('image/jpeg')
		const put = calls.find((c) => c.url === BANNER_PUT)!
		expect(put.method).toBe('PUT')
		expect(put.body).toEqual({ imageName: 'new-banner.jpg' })
		expect(await screen.findByAltText('Your current banner')).toHaveAttribute(
			'src',
			expect.stringContaining('new-banner.jpg')
		)
		expect(toast.success).toHaveBeenCalledWith('Banner updated')
	})

	it('refuses a picture that is not a JPEG or PNG, or is too big, before any request', async () => {
		const user = userEvent.setup({ applyAccept: false })
		const calls = mockFetch(() => undefined)
		renderWith(<SiteApp />, { path: '/account/profile', session: signedIn([]) })
		const input = await screen.findByLabelText('Choose a banner picture')
		await user.upload(input, new File(['x'], 'a.gif', { type: 'image/gif' }))
		expect(await screen.findByText('Pick a JPEG or PNG picture.')).toBeInTheDocument()
		const big = new File(['x'], 'big.jpg', { type: 'image/jpeg' })
		Object.defineProperty(big, 'size', { value: 9 * 1024 * 1024 })
		await user.upload(input, big)
		expect(await screen.findByText('Pick a picture of 8 MB or less.')).toBeInTheDocument()
		expect(screen.queryByRole('dialog')).toBeNull()
		expect(calls.filter((c) => c.method !== 'GET')).toEqual([])
	})

	it('sets one of my photos as the banner, without uploading', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/images/v4/player/7`)
				return {
					json: [
						{
							SavedImageId: 1,
							ImageName: 'sharecamera/a.jpg',
							CreatedAt: '2026-10-20T10:00:00Z',
							Accessibility: 1,
						},
						{
							SavedImageId: 2,
							ImageName: 'sharecamera/b.jpg',
							CreatedAt: '2026-10-21T10:00:00Z',
							Accessibility: 1,
						},
					],
				}
			if (url === BANNER_PUT) return { json: { success: true } }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/account/profile', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: /Choose from my photos/ }))
		const dialog = await screen.findByRole('dialog', { name: 'Choose from my photos' })
		const use = within(dialog).getByRole('button', { name: 'Use as banner' })
		expect(use).toBeDisabled()
		const photos = await within(dialog).findAllByRole('button', { name: /Photo taken/ })
		await user.click(photos[1]!)
		expect(photos[1]).toHaveAttribute('aria-pressed', 'true')
		await user.click(use)
		await waitFor(() =>
			expect(calls.find((c) => c.url === BANNER_PUT)?.body).toEqual({
				imageName: 'sharecamera/b.jpg',
			})
		)
		expect(calls.some((c) => c.url.endsWith('/uploadsaved'))).toBe(false)
		expect(toast.success).toHaveBeenCalledWith('Banner updated')
	})

	it('removes the banner after a confirm, sending an empty image name', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url }) =>
			url === BANNER_PUT ? { json: { success: true } } : undefined
		)
		renderWith(<SiteApp />, {
			path: '/account/profile',
			session: signedIn([], { bannerImage: 'old.jpg' }),
		})
		await user.click(await screen.findByRole('button', { name: /Remove banner/ }))
		const ask = await screen.findByRole('alertdialog')
		expect(calls.some((c) => c.url === BANNER_PUT)).toBe(false)
		await user.click(within(ask).getByRole('button', { name: 'Remove banner' }))
		await waitFor(() =>
			expect(calls.find((c) => c.url === BANNER_PUT)?.body).toEqual({ imageName: '' })
		)
		expect(await screen.findByText('No banner yet')).toBeInTheDocument()
		expect(screen.getByRole('button', { name: /Remove banner/ })).toBeDisabled()
	})

	it('shows a refusal under the preview', async () => {
		const user = userEvent.setup()
		mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/images/v4/player/7`)
				return { json: [{ SavedImageId: 1, ImageName: 'sharecamera/a.jpg', Accessibility: 1 }] }
			if (url === BANNER_PUT) return { status: 400, text: '' }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/account/profile', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: /Choose from my photos/ }))
		const dialog = await screen.findByRole('dialog')
		await user.click(await within(dialog).findByRole('button', { name: 'Photo' }))
		await user.click(within(dialog).getByRole('button', { name: 'Use as banner' }))
		expect(await screen.findByText('That banner was refused.')).toBeInTheDocument()
		expect(toast.success).not.toHaveBeenCalled()
	})
})
