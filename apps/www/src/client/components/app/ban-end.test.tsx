import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { BanEndBadge, BanEndText } from '@/components/app/status'
import { TooltipProvider } from '@/components/ui/tooltip'
import { banState } from '@/lib/domain'
import { banEnd, localDateTime } from '@/lib/format'

import type { ReportRow } from '@/lib/domain'

const NOW = Date.parse('2026-11-01T12:00:00Z')
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR
const at = (ms: number) => new Date(NOW + ms).toISOString()

describe('banEnd', () => {
	it('reads no end as permanent', () => {
		expect(banEnd(null, NOW)).toEqual({ state: 'permanent', label: 'Permanent', exact: '' })
		expect(banEnd(undefined, NOW).state).toBe('permanent')
	})

	it('counts an end exactly now as expired, like the server', () => {
		expect(banEnd(at(0), NOW)).toEqual({
			state: 'expired',
			label: 'Expired just now',
			exact: `Ended ${localDateTime(at(0))}`,
		})
	})

	it('says "Expires soon" under a minute left', () => {
		expect(banEnd(at(1), NOW).label).toBe('Expires soon')
		expect(banEnd(at(59_999), NOW).label).toBe('Expires soon')
		expect(banEnd(at(MIN), NOW).label).toBe('1m remaining')
	})

	it('rounds the time left up: minutes, hours under two days, then days', () => {
		expect(banEnd(at(12 * MIN), NOW).label).toBe('12m remaining')
		expect(banEnd(at(12 * MIN - 1000), NOW).label).toBe('12m remaining')
		expect(banEnd(at(59 * MIN + 30_000), NOW).label).toBe('1h remaining')
		expect(banEnd(at(5 * HOUR), NOW).label).toBe('5h remaining')
		expect(banEnd(at(47 * HOUR), NOW).label).toBe('47h remaining')
		expect(banEnd(at(48 * HOUR), NOW).label).toBe('2d remaining')
		expect(banEnd(at(7 * DAY), NOW).label).toBe('7d remaining')
		expect(banEnd(at(7 * DAY - MIN), NOW).label).toBe('7d remaining')
		expect(banEnd(at(7 * DAY), NOW)).toMatchObject({
			state: 'active',
			exact: `Ends ${localDateTime(at(7 * DAY))}`,
		})
	})

	it('rounds the time since an expired end down', () => {
		expect(banEnd(at(-59_999), NOW).label).toBe('Expired just now')
		expect(banEnd(at(-MIN), NOW).label).toBe('Expired 1m ago')
		expect(banEnd(at(-59 * MIN), NOW).label).toBe('Expired 59m ago')
		expect(banEnd(at(-5 * HOUR - 59 * MIN), NOW).label).toBe('Expired 5h ago')
		expect(banEnd(at(-DAY + 1000), NOW).label).toBe('Expired 23h ago')
		expect(banEnd(at(-2 * DAY - HOUR), NOW).label).toBe('Expired 2d ago')
		expect(banEnd(at(-40 * DAY), NOW)).toMatchObject({
			state: 'expired',
			label: 'Expired 40d ago',
		})
	})

	it('never shows a raw UTC timestamp', () => {
		for (const ms of [-40 * DAY, -HOUR, 0, 30_000, HOUR, 7 * DAY]) {
			expect(banEnd(at(ms), NOW).label).not.toMatch(/\d{4}-\d{2}-\d{2}|Z$/)
		}
	})
})

describe('banState and expiry', () => {
	const row = (over: Partial<ReportRow>) =>
		({
			banned: 1,
			ban_expires: null,
			unbanned_at: null,
			unbanned_by_player_id: null,
			...over,
		}) as ReportRow

	it('keeps a banned report with a past end out of "banned"', () => {
		expect(banState(row({ ban_expires: at(-DAY) }), NOW)).toEqual({
			kind: 'expired',
			expires: at(-DAY),
		})
		expect(banState(row({ ban_expires: at(0) }), NOW).kind).toBe('expired')
		expect(banState(row({ ban_expires: at(1) }), NOW)).toEqual({ kind: 'banned', expires: at(1) })
		expect(banState(row({}), NOW)).toEqual({ kind: 'banned', expires: null })
	})
})

describe('ban end pills', () => {
	const withTips = (ui: React.ReactNode) => render(<TooltipProvider>{ui}</TooltipProvider>)

	it('shows the time left in red with the exact local end on hover', async () => {
		const ends = new Date(Date.now() + 7 * DAY).toISOString()
		withTips(<BanEndBadge expires={ends} />)
		const pill = screen.getByText('7d remaining')
		expect(pill.tagName).toBe('TIME')
		expect(pill).toHaveAttribute('datetime', ends)
		expect(pill.closest('[data-tone]')).toHaveAttribute('data-tone', 'danger')
		await userEvent.setup().hover(pill)
		expect((await screen.findAllByText(`Ends ${localDateTime(ends)}`)).length).toBeGreaterThan(0)
	})

	it('mutes an expired ban', () => {
		withTips(<BanEndBadge expires={new Date(Date.now() - 2 * DAY - HOUR).toISOString()} />)
		expect(screen.getByText('Expired 2d ago').closest('[data-tone]')).toHaveAttribute(
			'data-tone',
			'neutral'
		)
	})

	it('keeps a permanent ban "Permanent", with no tooltip', () => {
		withTips(<BanEndBadge expires={null} />)
		expect(screen.getByText('Permanent').closest('[data-tone]')).toHaveAttribute(
			'data-tone',
			'danger'
		)
	})

	it('reads inside a sentence', () => {
		const { container } = withTips(
			<p>
				Banned, <BanEndText expires={new Date(Date.now() + 5 * HOUR).toISOString()} />. Or{' '}
				<BanEndText expires={null} />. Or{' '}
				<BanEndText expires={new Date(Date.now() + 1000).toISOString()} />.
			</p>
		)
		expect(container).toHaveTextContent('Banned, 5h remaining. Or permanently. Or expires soon.')
	})
})
