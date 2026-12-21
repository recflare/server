import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import StaffApp from './StaffApp'
import { formatSize } from './videos'

import type { UploadedFile } from './videos'

const FILES: UploadedFile[] = [
	{
		id: 2,
		key: 'video/trailer-ab12cd.mp4',
		filename: 'trailer.mp4',
		size: 5 * 1024 * 1024,
		createdAt: '2026-10-16T12:00:00Z',
	},
	{
		id: 1,
		key: 'video/clip-zz99yy.webm',
		filename: 'clip.webm',
		size: 1536,
		createdAt: '2026-10-15T12:00:00Z',
	},
]

function api() {
	return mockFetch(({ url, method }) => {
		if (url === `${HOSTS.storage}/files` && method === 'GET') return { json: { files: FILES } }
		if (url.startsWith(`${HOSTS.storage}/files/`) && method === 'DELETE') return { json: {} }
		return undefined
	})
}
const dev = () => signedIn(['developer'])
/** The whole staff app mounts first, which can take a while when the suite runs in parallel. */
const SLOW = { timeout: 8000 }

describe('staff Videos page (RecFlare storage uploads)', () => {
	it('reads byte counts the way people do', () => {
		expect(formatSize(0)).toBe('0 B')
		expect(formatSize(512)).toBe('512 B')
		expect(formatSize(1536)).toBe('1.5 KB')
		expect(formatSize(5 * 1024 * 1024)).toBe('5.0 MB')
		expect(formatSize(12 * 1024 * 1024)).toBe('12 MB')
		expect(formatSize(1.4 * 1024 ** 3)).toBe('1.4 GB')
	})

	it("lists the signed-in developer's uploads with their links", async () => {
		api()
		renderWith(<StaffApp />, { path: '/videos', session: dev() })
		const link = await screen.findByRole('link', { name: 'trailer.mp4' }, SLOW)
		expect(link).toHaveAttribute('href', `${HOSTS.cdn}/video/trailer-ab12cd.mp4`)
		const row = link.closest('tr')!
		expect(row).toHaveTextContent('5.0 MB')
		expect(screen.getByRole('link', { name: 'clip.webm' }).closest('tr')).toHaveTextContent(
			'1.5 KB'
		)
		expect(screen.getByText('2 uploads')).toBeInTheDocument()
	})

	it('deletes a video after a confirm and drops its row', async () => {
		const calls = api()
		const user = userEvent.setup()
		renderWith(<StaffApp />, { path: '/videos', session: dev() })
		const row = (await screen.findByRole('link', { name: 'trailer.mp4' }, SLOW)).closest('tr')!
		await user.click(within(row).getByRole('button', { name: /Delete/ }))
		await user.click(await screen.findByRole('button', { name: 'Delete video' }))
		await waitFor(() =>
			expect(screen.queryByRole('link', { name: 'trailer.mp4' })).not.toBeInTheDocument()
		)
		expect(calls.some((c) => c.method === 'DELETE' && c.url === `${HOSTS.storage}/files/2`)).toBe(
			true
		)
	})

	it('keeps the upload button off until a file is picked', async () => {
		api()
		renderWith(<StaffApp />, { path: '/videos', session: dev() })
		expect(await screen.findByRole('button', { name: /Upload video/ })).toBeDisabled()
	})
})
