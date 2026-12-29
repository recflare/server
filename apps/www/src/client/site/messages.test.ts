import { describe, expect, it } from 'vitest'

import { bubbleShape, messageText } from './messages'
import { clockTime, dayLabel, groupMessages, listTime } from './messages-format'
import { matchSiteRoute } from './routes'

const names = new Map([[42, { accountId: 42, username: 'bucketfan' }]])

describe('messages (ported from RecFlare)', () => {
	it('reads the text out of the game envelope', () => {
		expect(messageText(JSON.stringify({ Type: 0, Version: 1, Data: 'hello' }), names)).toBe('hello')
	})

	it('strips the version 2 marker and names mentioned players', () => {
		const contents = JSON.stringify({ Type: 0, Version: 2, Data: '<=>hi <@U42> and <@U7>' })
		expect(messageText(contents, names)).toBe('hi @bucketfan and @player 7')
	})

	it('answers null for a message only the game can draw', () => {
		expect(messageText(JSON.stringify({ Type: 3, Version: 1, Data: 'x' }), names)).toBeNull()
	})

	it('shows plain contents that are not an envelope as they are', () => {
		expect(messageText('just words', names)).toBe('just words')
	})

	it('routes the inbox and one conversation under the dashboard', () => {
		expect(matchSiteRoute('/account/messages')).toEqual({
			page: 'account',
			section: 'messages',
			threadId: null,
		})
		expect(matchSiteRoute('/account/messages/318')).toEqual({
			page: 'account',
			section: 'messages',
			threadId: 318,
		})
	})

	it('forwards the old Messages address', () => {
		expect(matchSiteRoute('/messages')).toEqual({ page: 'redirect', to: '/account/messages' })
		expect(matchSiteRoute('/messages/318')).toEqual({
			page: 'redirect',
			to: '/account/messages/318',
		})
	})
})

describe('message times and grouping', () => {
	// Local noon, so a few hours either way stays on the same calendar day.
	const now = new Date(2026, 11, 20, 12, 0).getTime()
	const at = (days: number, h = 12, min = 0) => new Date(2026, 11, 20 - days, h, min).toISOString()

	it('labels date separators Today, Yesterday, then the date', () => {
		expect(dayLabel(at(0, 1), now)).toBe('Today')
		expect(dayLabel(at(1, 23), now)).toBe('Yesterday')
		expect(dayLabel(at(6), now)).toMatch(/Dec/)
		expect(dayLabel(at(6), now)).toMatch(/14/)
		expect(dayLabel(at(6), now)).not.toMatch(/2026/)
		expect(dayLabel(new Date(2025, 5, 3).toISOString(), now)).toMatch(/2025/)
		expect(dayLabel('nonsense', now)).toBe('')
	})

	it('shows the list time as a clock today, a weekday this week, a date after', () => {
		expect(listTime(at(0, 9, 5), now)).toBe(clockTime(at(0, 9, 5)))
		expect(listTime(at(2), now)).toBe(
			new Date(2026, 11, 18).toLocaleDateString(undefined, { weekday: 'short' })
		)
		expect(listTime(at(10), now)).toMatch(/Dec/)
		expect(listTime(at(10), now)).toMatch(/10/)
		expect(listTime(undefined, now)).toBe('')
	})

	const msg = (id: number, sender: number, when: string) => ({
		chatMessageId: id,
		senderPlayerId: sender,
		timeSent: when,
	})
	const opts = { me: 7, systemSender: -5, now }

	it('groups one sender’s run and splits on sender, pause, notice and day', () => {
		const rows = groupMessages(
			[
				msg(1, 9, at(0, 10, 0)),
				msg(2, 9, at(0, 10, 2)),
				msg(3, 7, at(0, 10, 3)),
				msg(4, 7, at(0, 10, 30)),
				msg(5, -5, at(0, 10, 31)),
				msg(6, 7, at(0, 10, 32)),
			],
			opts
		)
		expect(rows.map((r) => r.kind)).toEqual(['day', 'group', 'group', 'group', 'notice', 'group'])
		const groups = rows.filter((r) => r.kind === 'group')
		expect(groups.map((g) => g.messages.map((m) => m.chatMessageId))).toEqual([
			[1, 2],
			[3],
			[4],
			[6],
		])
		expect(groups.map((g) => g.mine)).toEqual([false, true, true, true])
	})

	it('starts a separator and a new group on a new day', () => {
		const rows = groupMessages([msg(1, 9, at(1, 23, 59)), msg(2, 9, at(0, 0, 1))], opts)
		expect(rows.map((r) => (r.kind === 'day' ? r.label : r.kind))).toEqual([
			'Yesterday',
			'group',
			'Today',
			'group',
		])
	})

	it('shapes bubble corners at group edges', () => {
		expect(bubbleShape(true, 0, 1)).toBe('')
		expect(bubbleShape(true, 0, 3)).toBe('rounded-br-md')
		expect(bubbleShape(true, 1, 3)).toBe('rounded-tr-md rounded-br-md')
		expect(bubbleShape(false, 2, 3)).toBe('rounded-tl-md')
	})
})
