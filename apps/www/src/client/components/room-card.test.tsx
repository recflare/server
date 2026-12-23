import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith } from '@/test/utils'

import { RoomCard } from './room-card'

const room = { RoomId: 5, Name: 'Treehouse', CreatorAccountId: 77 }

describe('RoomCard tags', () => {
	it('leaves out system tags, which do not use up the three shown', () => {
		mockFetch(() => undefined)
		const Tags = [
			{ Tag: 'beta', Type: 1 },
			{ Tag: 'limitsv2', Type: 1 },
			{ Tag: 'rro', Type: 2 },
			{ Tag: 'hangout', Type: 0 },
			{ Tag: 'social', Type: 0 },
		]
		renderWith(
			<RoomCard room={{ ...room, Tags }} creator={{ accountId: 77, username: 'listed' }} />
		)
		expect(screen.getAllByText(/^#/).map((e) => e.textContent)).toEqual([
			'#rro',
			'#hangout',
			'#social',
		])
	})
})

describe('RoomCard creator', () => {
	it('looks the creator up itself when the list did not, so it never shows a bare #id', async () => {
		const calls = mockFetch(({ url }) =>
			url.startsWith(`${HOSTS.accounts}/account/bulk`)
				? { json: [{ accountId: 77, username: 'builder', displayName: 'Builder' }] }
				: undefined
		)
		renderWith(<RoomCard room={room} />)
		expect(await screen.findByText('@builder')).toBeInTheDocument()
		expect(screen.queryByText('#77')).toBeNull()
		expect(calls.filter((c) => c.url.startsWith(`${HOSTS.accounts}/account/bulk`))).toHaveLength(1)
	})

	it('uses the creator a list passes in, with no lookup of its own', () => {
		const calls = mockFetch(() => undefined)
		renderWith(<RoomCard room={room} creator={{ accountId: 77, username: 'listed' }} />)
		expect(screen.getByText('@listed')).toBeInTheDocument()
		expect(calls.filter((c) => c.url.includes('/account/bulk'))).toHaveLength(0)
	})
})
