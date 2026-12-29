import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { toast } from 'sonner'
import { describe, expect, it, vi } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { AccountPage } from './account'

import type { Recorded } from '@/test/utils'

const RED = '00000000-0000-4000-8000-000000000001'
const BLUE = '00000000-0000-4000-8000-000000000002'
const GREEN = '00000000-0000-4000-8000-000000000003'
const SETS = `${HOSTS.api}/api/customAvatarItems/v1/itemsets`

const item = (id: string, name: string, accessibility = 1) => ({
	CustomAvatarItemId: id,
	Name: name,
	Price: 100,
	OutfitType: 101,
	Accessibility: accessibility,
})
const ITEMS = [item(RED, 'Red tee'), item(BLUE, 'Blue tee'), item(GREEN, 'Green tee', 0)]

function open(
	sets: { status?: number; json: unknown },
	section = 'my-items',
	refreshFails = false
) {
	let stored = sets.json
	const calls: Recorded[] = mockFetch(({ url, method, body }) => {
		if (url === SETS && method === 'GET')
			return refreshFails && calls.some((c) => c.method === 'POST')
				? { status: 500, json: { error: 'Down.' } }
				: { status: sets.status, json: stored }
		if (url === SETS && method === 'POST') {
			const set = { Id: 9, ...(body as object) }
			stored = { success: true, value: [set] }
			return { json: { success: true, value: set } }
		}
		if (url.startsWith(`${SETS}/`)) {
			if (method === 'DELETE') stored = { success: true, value: [] }
			return { json: { success: true, value: null } }
		}
		if (url === `${HOSTS.api}/api/customAvatarItems/v2/fromCreator/7`)
			return { json: { Results: ITEMS } }
		return undefined
	})
	renderWith(<AccountPage section={section} />, { session: signedIn() })
	return calls
}

describe('My items', () => {
	it('is left out of the menu, and refuses, without Avatar Studio permission', async () => {
		const calls = open({ status: 403, json: { success: false, error: 'No permission.' } })
		expect(await screen.findByText('Avatar Studio permission needed')).toBeInTheDocument()
		expect(screen.queryByRole('link', { name: 'My items' })).toBeNull()
		expect(calls.some((c) => c.url.includes('fromCreator'))).toBe(false)
	})

	it('is in the creator menu with permission', async () => {
		open({ json: { success: true, value: [] } }, '')
		expect(await screen.findByRole('link', { name: 'My items' })).toHaveAttribute(
			'href',
			'/account/my-items'
		)
	})

	it('lists the items and saves an item set in the order they were picked', async () => {
		const user = userEvent.setup()
		const said = vi.spyOn(toast, 'success')
		const calls = open({ json: { success: true, value: [] } })
		expect(await screen.findByText('Items (3)')).toBeInTheDocument()
		expect(screen.getByText('Unpublished')).toBeInTheDocument()
		await user.click(screen.getByRole('tab', { name: 'Item sets (0)' }))
		await user.click(screen.getByRole('button', { name: 'New item set' }))
		await user.type(screen.getByLabelText('Item set name'), 'Tees')
		await user.click(screen.getByRole('button', { name: /Blue tee/ }))
		expect(screen.getByRole('button', { name: 'Save item set' })).toBeDisabled()
		await user.click(screen.getByRole('button', { name: /Red tee/ }))
		await user.click(screen.getByRole('button', { name: 'Save item set' }))
		await waitFor(() => expect(said).toHaveBeenCalledWith('Saved "Tees".'))
		expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
			Name: 'Tees',
			ItemIds: [BLUE, RED],
		})
		expect(await screen.findByRole('button', { name: 'Edit Tees' })).toBeInTheDocument()
	})

	it('says so, and blocks editing, when the list fails to refresh after a save', async () => {
		const user = userEvent.setup()
		open({ json: { success: true, value: [] } }, 'my-items', true)
		await user.click(await screen.findByRole('tab', { name: 'Item sets (0)' }))
		await user.click(screen.getByRole('button', { name: 'New item set' }))
		expect(screen.getByLabelText('Item set name')).toHaveFocus()
		await user.keyboard('Tees')
		await user.click(screen.getByRole('button', { name: /Blue tee/ }))
		await user.click(screen.getByRole('button', { name: /Red tee/ }))
		await user.click(screen.getByRole('button', { name: 'Save item set' }))
		expect(await screen.findByText("Couldn't refresh your item sets")).toBeInTheDocument()
		expect(screen.getByRole('button', { name: 'New item set' })).toBeDisabled()
	})

	it('edits and deletes an item set', async () => {
		const user = userEvent.setup()
		const calls = open({
			json: { success: true, value: [{ Id: 4, Name: 'Tees', ItemIds: [RED, BLUE] }] },
		})
		await user.click(await screen.findByRole('tab', { name: 'Item sets (1)' }))
		await user.click(screen.getByRole('button', { name: 'Edit Tees' }))
		await user.click(screen.getByRole('button', { name: /Red tee/ }))
		await user.click(screen.getByRole('button', { name: /Green tee/ }))
		await user.click(screen.getByRole('button', { name: 'Save item set' }))
		await waitFor(() =>
			expect(calls.find((c) => c.method === 'PUT')).toMatchObject({
				url: `${SETS}/4`,
				body: { Name: 'Tees', ItemIds: [BLUE, GREEN] },
			})
		)
		await user.click(await screen.findByRole('button', { name: 'Delete Tees' }))
		await user.click(
			within(await screen.findByRole('alertdialog')).getByRole('button', {
				name: 'Delete item set',
			})
		)
		expect(await screen.findByText('No item sets yet')).toBeInTheDocument()
		expect(calls.some((c) => c.method === 'DELETE' && c.url === `${SETS}/4`)).toBe(true)
	})
})
