import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { bansFiltered, filterBans, NO_BAN_FILTERS } from './bans-filter'
import { BansPage } from './moderation'

import type { ReportRow } from '@/lib/domain'

const NOW = Date.parse('2026-12-20T12:00:00Z')
const HOUR = 3600_000

function ban(over: Partial<ReportRow>): ReportRow {
	return {
		id: 1,
		reporter_player_id: 50,
		reported_player_id: 10,
		report_category: 2,
		details: null,
		room_id: null,
		room_instance_type: null,
		created_at: '2026-12-01T00:00:00Z',
		banned: 1,
		ban_expires: null,
		event_id: null,
		invention_id: null,
		custom_avatar_item_id: null,
		banned_by_player_id: 90,
		banned_at: '2026-12-01T00:00:00Z',
		chat_message_id: null,
		image_id: null,
		...over,
	} as ReportRow
}

const NAMES: Record<number, string> = {
	10: 'griefer Griefer Gary',
	11: 'spammer Spam Sam',
	12: 'cheater Cheat Cat',
	90: 'modmia Mia',
	91: 'modzed Zed',
}
const nameOf = (id: number | null) => (id === null ? '' : (NAMES[id] ?? ''))

const rows: ReportRow[] = [
	ban({ id: 1, reported_player_id: 10, report_category: 2, banned_by_player_id: 90 }),
	ban({
		id: 2,
		reported_player_id: 11,
		report_category: 6,
		banned_by_player_id: 91,
		banned_at: '2026-12-10T00:00:00Z',
		ban_expires: new Date(NOW + 5 * HOUR).toISOString(),
		details: 'posted ads in the lobby',
	}),
	ban({
		id: 3,
		reported_player_id: 12,
		report_category: 3,
		banned_by_player_id: 90,
		banned_at: '2026-12-15T00:00:00Z',
		ban_expires: new Date(NOW + 30 * 24 * HOUR).toISOString(),
	}),
]

const ids = (r: ReportRow[]) => r.map((x) => x.id)

describe('filterBans', () => {
	it('shows everything, newest ban first, with no filters', () => {
		expect(ids(filterBans(rows, NO_BAN_FILTERS, nameOf, NOW))).toEqual([3, 2, 1])
		expect(bansFiltered(NO_BAN_FILTERS)).toBe(false)
	})

	it('searches names, the moderator, the report id, the player id, the reason and the details', () => {
		const q = (text: string) => ids(filterBans(rows, { ...NO_BAN_FILTERS, q: text }, nameOf, NOW))
		expect(q('sam')).toEqual([2])
		expect(q('@Cheater')).toEqual([3])
		expect(q('mia')).toEqual([3, 1])
		expect(q('#2')).toEqual([2])
		expect(q('12')).toEqual([3])
		expect(q('harassment')).toEqual([1])
		expect(q('ads in the lobby')).toEqual([2])
		expect(q('nobody')).toEqual([])
	})

	it('filters by reason, moderator and length', () => {
		const f = (over: Partial<typeof NO_BAN_FILTERS>) =>
			ids(filterBans(rows, { ...NO_BAN_FILTERS, ...over }, nameOf, NOW))
		expect(f({ category: '3' })).toEqual([3])
		expect(f({ by: '91' })).toEqual([2])
		expect(f({ length: 'permanent' })).toEqual([1])
		expect(f({ length: 'timed' })).toEqual([3, 2])
		expect(f({ length: 'soon' })).toEqual([2])
		// filters combine
		expect(f({ by: '90', length: 'timed' })).toEqual([3])
		expect(bansFiltered({ ...NO_BAN_FILTERS, by: '90' })).toBe(true)
	})

	it('sorts by oldest, and by who is let out first (permanent last)', () => {
		const s = (sort: 'oldest' | 'ends') =>
			ids(filterBans(rows, { ...NO_BAN_FILTERS, sort }, nameOf, NOW))
		expect(s('oldest')).toEqual([1, 2, 3])
		expect(s('ends')).toEqual([2, 3, 1])
	})
})

describe('Bans page', () => {
	it('searches and filters the bans in force, and clears', async () => {
		mockFetch(({ url }) => {
			if (url === '/api/staff/bans') return { json: rows }
			if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
				return {
					json: [
						{ accountId: 10, username: 'griefer' },
						{ accountId: 11, username: 'spammer' },
						{ accountId: 12, username: 'cheater' },
						{ accountId: 90, username: 'modmia' },
						{ accountId: 91, username: 'modzed' },
					],
				}
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<BansPage />, { session: signedIn(['moderator']) })
		const search = await screen.findByRole('searchbox', { name: 'Search bans' })
		expect(await screen.findByText('3 banned')).toBeInTheDocument()

		await user.type(search, 'spammer')
		expect(await screen.findByText('1 of 3 banned')).toBeInTheDocument()
		const table = screen.getByRole('table')
		expect(within(table).getByText('#2')).toBeInTheDocument()
		expect(within(table).queryByText('#1')).toBeNull()

		await user.clear(search)
		await user.type(search, 'zzz-nobody')
		expect(await screen.findByText(/No bans match/)).toBeInTheDocument()

		await user.click(screen.getByRole('button', { name: 'Clear the filters' }))
		expect(await screen.findByText('3 banned')).toBeInTheDocument()
	})
})
