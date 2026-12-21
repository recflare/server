import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import SiteApp from './SiteApp'

const MINE = `${HOSTS.api}/api/inventions/v2/mine`

describe('My inventions', () => {
	it('lists the caller’s inventions with their state', async () => {
		mockFetch(({ url }) =>
			url === MINE
				? {
						json: [
							{
								InventionId: 1,
								CreatorPlayerId: 7,
								Name: 'Old One',
								CreatedAt: '2026-01-01T00:00:00Z',
							},
							{
								InventionId: 2,
								CreatorPlayerId: 9,
								Name: 'Bought Car',
								IsPublished: true,
								CreatedAt: '2026-02-01T00:00:00Z',
								CurrentVersion: { InstantiationCost: 12 },
							},
						],
					}
				: undefined
		)
		renderWith(<SiteApp />, { path: '/account/inventions', session: signedIn([]) })
		await screen.findByText('Bought Car')
		const rows = screen.getAllByRole('listitem')
		const list = rows.filter((r) => /Old One|Bought Car/.test(r.textContent ?? ''))
		expect(list.map((r) => r.textContent)).toEqual([
			expect.stringContaining('Bought Car'),
			expect.stringContaining('Old One'),
		])
		expect(within(list[0]!).getByText('Published')).toBeInTheDocument()
		expect(within(list[0]!).getByText('Acquired')).toBeInTheDocument()
		expect(within(list[0]!).getByText(/12 ink/)).toBeInTheDocument()
		expect(within(list[1]!).getByText('Private')).toBeInTheDocument()
	})
})

describe('Edit an invention', () => {
	const API = HOSTS.api
	const mine = (over: Record<string, unknown> = {}) => ({
		InventionId: 5,
		CreatorPlayerId: 7,
		Name: 'Rocket Pad',
		Description: 'Goes up',
		IsPublished: false,
		Accessibility: 0,
		Price: 0,
		GeneralPermission: 20,
		AllowTrial: false,
		Tags: [
			{ Tag: 'fun', Type: 0 },
			{ Tag: 'lowink', Type: 2 },
		],
		CreatedAt: '2026-01-01T00:00:00Z',
		...over,
	})
	const ok = { Success: true, Error: null, Value: { TagsResponse: { Result: 0 } } }

	it('links each row to its edit page', async () => {
		mockFetch(({ url }) => (url === MINE ? { json: [mine()] } : undefined))
		renderWith(<SiteApp />, { path: '/account/inventions', session: signedIn([]) })
		const link = await screen.findByRole('link', { name: /Rocket Pad/ })
		expect(link).toHaveAttribute('href', '/account/inventions/5')
		expect(within(link).getByText('Free')).toBeInTheDocument()
	})

	it('opens on a deep link with the current values', async () => {
		mockFetch(({ url }) => (url === MINE ? { json: [mine({ Price: 30 })] } : undefined))
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		expect(await screen.findByLabelText('Name')).toHaveValue('Rocket Pad')
		expect(screen.getByLabelText('Description')).toHaveValue('Goes up')
		expect(screen.getByLabelText('Price in tokens')).toHaveValue(30)
		expect(screen.getByRole('button', { name: 'Remove tag fun' })).toBeInTheDocument()
		// a tag the game added is shown and can't be removed
		expect(screen.getByText('#lowink')).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: 'Remove tag lowink' })).toBeNull()
		// the menu entry and the Back link both lead to the list
		const back = screen
			.getAllByRole('link', { name: /Inventions/ })
			.filter((a) => a.getAttribute('href') === '/account/inventions')
		expect(back).toHaveLength(2)
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
	})

	it('shows what is not editable as read-only facts', async () => {
		mockFetch(({ url }) =>
			url === MINE
				? {
						json: [mine({ NumDownloads: 4, ConvertedFromInventionId: 2, CurrentVersionNumber: 3 })],
					}
				: undefined
		)
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		await screen.findByLabelText('Name')
		expect(screen.getByText('Invention #2')).toBeInTheDocument()
		expect(screen.getByText('Downloads')).toBeInTheDocument()
		expect(screen.getByText(/only be changed in game/)).toBeInTheDocument()
	})

	it('is read-only for an invention someone else made', async () => {
		mockFetch(({ url }) => (url === MINE ? { json: [mine({ CreatorPlayerId: 9 })] } : undefined))
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		await screen.findByText(/Only its creator can edit it/)
		expect(screen.queryByLabelText('Name')).toBeNull()
	})

	it('saves only the changed fields, each to its own route', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url, method }) => {
			if (url === MINE) return { json: [mine()] }
			if (method !== 'GET') return { json: ok }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		const name = await screen.findByLabelText('Name')
		await user.clear(name)
		await user.type(name, 'Rocket Pad 2')
		await user.type(screen.getByLabelText('Tags'), 'space{Enter}')
		await user.click(screen.getByRole('button', { name: 'Remove tag fun' }))
		const price = screen.getByLabelText('Price in tokens')
		await user.clear(price)
		await user.type(price, '25')
		await user.click(screen.getByRole('checkbox', { name: /try it first/ }))
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		await screen.findByRole('button', { name: 'Save changes' })
		await waitFor(() => expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(3))
		const writes = calls.filter((c) => c.method !== 'GET')
		expect(writes[0]).toMatchObject({
			url: `${API}/api/inventions/v2/metadata`,
			method: 'PUT',
			body: {
				InventionId: 5,
				Name: 'Rocket Pad 2',
				TagsRequest: { AutoTags: ['lowink'], CustomTags: ['space'] },
			},
		})
		expect(Object.keys(writes[0]!.body as object).sort()).toEqual([
			'InventionId',
			'Name',
			'TagsRequest',
		])
		expect(writes[1]).toMatchObject({
			url: `${API}/api/inventions/v2/update`,
			body: { InventionId: 5, AllowTrial: true },
		})
		expect(Object.keys(writes[1]!.body as object)).toEqual(['InventionId', 'AllowTrial'])
		expect(writes[2]).toMatchObject({
			url: `${API}/api/inventions/v1/updateprice`,
			body: { InventionId: 5, Price: 25 },
		})
		expect(await screen.findByRole('button', { name: 'Save changes' })).toBeDisabled()
	})

	it('shows a refusal under its field and keeps what was typed', async () => {
		const user = userEvent.setup()
		mockFetch(({ url, method }) => {
			if (url === MINE) return { json: [mine()] }
			if (method === 'PUT')
				return {
					json: {
						Success: false,
						Error: 'Invention names can only contain letters, numbers, spaces, dashes and colons.',
						Value: null,
					},
				}
			return undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		const name = await screen.findByLabelText('Name')
		await user.clear(name)
		await user.type(name, 'Bad!')
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		expect(await screen.findByText(/can only contain letters/)).toBeInTheDocument()
		expect(name).toHaveValue('Bad!')
	})

	it('shows the server’s price refusal and blocks a price out of range', async () => {
		const user = userEvent.setup()
		mockFetch(({ url }) => {
			if (url === MINE) return { json: [mine()] }
			if (url.endsWith('/updateprice'))
				return { status: 403, json: { error: 'Rec Room Plus is required to sell an invention' } }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		const price = await screen.findByLabelText('Price in tokens')
		await user.clear(price)
		await user.type(price, '5000')
		expect(screen.getByText(/whole number from 0 to 1,000/)).toBeInTheDocument()
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
		await user.clear(price)
		await user.type(price, '10')
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		expect(await screen.findByText(/Rec Room Plus is required/)).toBeInTheDocument()
	})

	it('publishes after a confirmation, keeping the permission', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url, method }) => {
			if (url === MINE) return { json: [mine({ GeneralPermission: 40 })] }
			return method === 'POST' ? { json: ok } : undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Publish' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Publish' }))
		await screen.findByRole('button', { name: 'Unpublish' })
		const sent = calls.find((c) => c.url === `${API}/api/inventions/v4/publish`)!
		expect(sent.body).toEqual({ InventionId: 5, Permission: 40, Accessibility: 1 })
		expect(screen.getByRole('link', { name: /View public page/ })).toHaveAttribute(
			'href',
			'/d/store/invention/5'
		)
	})

	it('unpublishes after a confirmation', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url, method }) => {
			if (url === MINE) return { json: [mine({ IsPublished: true, Accessibility: 1 })] }
			return method === 'POST' ? { json: ok } : undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Unpublish' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Unpublish' }))
		await screen.findByRole('button', { name: 'Publish' })
		expect(calls.find((c) => c.url === `${API}/api/inventions/v2/unpublish`)?.body).toEqual({
			InventionId: 5,
		})
	})

	it('deletes after a confirmation and goes back to the list', async () => {
		const user = userEvent.setup()
		const calls = mockFetch(({ url, method }) => {
			if (url === MINE) return { json: [mine()] }
			return method === 'POST' ? { json: { Success: true, Error: null, Value: null } } : undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: /Delete invention/ }))
		const dialog = await screen.findByRole('alertdialog')
		expect(within(dialog).getByText(/Delete Rocket Pad\?/)).toBeInTheDocument()
		await user.click(within(dialog).getByRole('button', { name: 'Delete invention' }))
		await waitFor(() => expect(window.location.pathname).toBe('/account/inventions'))
		expect(calls.find((c) => c.url === `${API}/api/inventions/v2/delete`)?.body).toEqual({
			InventionId: 5,
		})
	})

	it('shows a refused delete inside the dialog', async () => {
		const user = userEvent.setup()
		mockFetch(({ url, method }) => {
			if (url === MINE) return { json: [mine()] }
			return method === 'POST'
				? { json: { Success: false, Error: 'Not your invention', Value: null } }
				: undefined
		})
		renderWith(<SiteApp />, { path: '/account/inventions/5', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: /Delete invention/ }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Delete invention' }))
		expect(await within(dialog).findByText('Not your invention')).toBeInTheDocument()
		expect(window.location.pathname).toBe('/account/inventions/5')
	})
})
