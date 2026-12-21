import { describe, expect, it } from 'vitest'

import {
	banRequest,
	banState,
	imageUrl,
	localMidnightIso,
	maintenanceMinutes,
	nearestWidth,
	reportDetailsText,
	reportKind,
	safeNext,
	translateAuthError,
	wholeNumber,
} from './domain'

import type { ReportRow } from './domain'

describe('ban length', () => {
	it('sends the presets as days, 1 hour as 1/24', () => {
		expect(banRequest('1h', '', 'hours')).toEqual({
			ok: true,
			body: { banned: true, days: 1 / 24 },
		})
		expect(banRequest('1d', '', 'hours')).toEqual({ ok: true, body: { banned: true, days: 1 } })
		expect(banRequest('3d', '', 'hours')).toEqual({ ok: true, body: { banned: true, days: 3 } })
		expect(banRequest('7d', '', 'hours')).toEqual({ ok: true, body: { banned: true, days: 7 } })
		expect(banRequest('30d', '', 'hours')).toEqual({ ok: true, body: { banned: true, days: 30 } })
		expect(banRequest('90d', '', 'hours')).toEqual({ ok: true, body: { banned: true, days: 90 } })
	})

	it('sends permanent explicitly', () => {
		expect(banRequest('permanent', '', 'hours')).toEqual({
			ok: true,
			body: { banned: true, permanent: true },
		})
	})

	it('converts a custom amount to hours per unit', () => {
		expect(banRequest('custom', '90', 'minutes')).toEqual({
			ok: true,
			body: { banned: true, hours: 1.5 },
		})
		expect(banRequest('custom', '2.5', 'hours')).toEqual({
			ok: true,
			body: { banned: true, hours: 2.5 },
		})
		expect(banRequest('custom', '2', 'days')).toEqual({
			ok: true,
			body: { banned: true, hours: 48 },
		})
		expect(banRequest('custom', '1', 'weeks')).toEqual({
			ok: true,
			body: { banned: true, hours: 168 },
		})
	})

	it('refuses an empty, non-numeric or non-positive amount', () => {
		for (const bad of ['', '  ', 'abc', '0', '-3', 'NaN', 'Infinity']) {
			const r = banRequest('custom', bad, 'hours')
			expect(r.ok).toBe(false)
			if (!r.ok) expect(r.error).toMatch(/greater than zero/)
		}
	})

	it('caps custom lengths at ten years', () => {
		expect(banRequest('custom', '87600', 'hours').ok).toBe(true)
		expect(banRequest('custom', '3650', 'days').ok).toBe(true)
		const over = banRequest('custom', '87600.5', 'hours')
		expect(over.ok).toBe(false)
		if (!over.ok) expect(over.error).toMatch(/ten years.*Permanent/)
		expect(banRequest('custom', '522', 'weeks').ok).toBe(false)
	})
})

describe('safeNext', () => {
	it('honours a single leading slash only', () => {
		expect(safeNext('/account/email', '/x')).toBe('/account/email')
		expect(safeNext('//evil.example', '/x')).toBe('/x')
		expect(safeNext('/\\evil.example', '/x')).toBe('/x')
		// the URL parser drops tabs and newlines, so these would become //evil.example
		expect(safeNext('/\t/evil.example', '/x')).toBe('/x')
		expect(safeNext('/\n/evil.example', '/x')).toBe('/x')
		expect(safeNext('/\r\n/evil.example', '/x')).toBe('/x')
		expect(safeNext('/\u0000/evil.example', '/x')).toBe('/x')
		// an encoded tab stays a path segment, so it is fine
		expect(safeNext('/%09/page', '/x')).toBe('/%09/page')
		expect(safeNext('/account?next=/rooms', '/x')).toBe('/account?next=/rooms')
		expect(safeNext('https://evil.example', '/x')).toBe('/x')
		expect(safeNext(null, '/account')).toBe('/account')
		expect(safeNext('', '/')).toBe('/')
	})
})

describe('image urls', () => {
	it('picks the nearest allowed width', () => {
		expect(nearestWidth(64)).toBe(64)
		expect(nearestWidth(100)).toBe(128)
		expect(nearestWidth(300)).toBe(256)
		expect(nearestWidth(5000)).toBe(1024)
		expect(imageUrl('https://img.test', 'a.jpg', 250)).toBe('https://img.test/a.jpg?width=256')
		expect(imageUrl('https://img.test', 'badge/2026-10-01/x.png')).toBe(
			'https://img.test/badge/2026-10-01/x.png'
		)
		expect(imageUrl('https://img.test', '', 64)).toBeNull()
		expect(imageUrl('https://img.test', null)).toBeNull()
	})
})

describe('auth refusals', () => {
	it('maps known descriptions to our own sentences', () => {
		expect(
			translateAuthError('login', 400, {
				error: 'invalid_grant',
				error_description: 'invalid account_id or password',
			})
		).toMatch(/username or password is wrong/)
		expect(
			translateAuthError('login', 400, { error_description: 'this device or network is blocked' })
		).toMatch(/blocked/)
	})
	it('uses the unavailable sentence for server errors', () => {
		expect(translateAuthError('login', 503, {})).toMatch(/our problem/)
		expect(translateAuthError('signup', 400, { error: 'server_error' })).toMatch(/our problem/)
	})
	it('never shows a raw OAuth code', () => {
		const s = translateAuthError('login', 400, { error: 'invalid_client' })
		expect(s).not.toContain('invalid_client')
		expect(s).toMatch(/check your details/i)
	})
})

describe('form inputs', () => {
	it('wholeNumber enforces integer bounds', () => {
		expect(wholeNumber('5', 1, 10)).toBe(5)
		expect(wholeNumber(' -3 ', -5, 5)).toBe(-3)
		expect(wholeNumber('1.5', 0, 10)).toBeNull()
		expect(wholeNumber('', 0, 10)).toBeNull()
		expect(wholeNumber('2147483648', -2147483647, 2147483647)).toBeNull()
		expect(wholeNumber('0', 1, 10)).toBeNull()
	})
	it('maintenance minutes: blank/negative/garbage → 0, fractions floored', () => {
		expect(maintenanceMinutes('')).toBe(0)
		expect(maintenanceMinutes('-4')).toBe(0)
		expect(maintenanceMinutes('soon')).toBe(0)
		expect(maintenanceMinutes('7.9')).toBe(7)
		expect(maintenanceMinutes('15')).toBe(15)
	})
	it('turns dates into local midnights, the to-date exclusive', () => {
		const from = localMidnightIso('2026-09-25')!
		const to = localMidnightIso('2026-09-25', true)!
		expect(new Date(from).getHours()).toBe(0)
		expect(new Date(to).getTime() - new Date(from).getTime()).toBeGreaterThanOrEqual(23 * 3600_000)
		expect(new Date(to).getDate()).toBe(26)
		expect(localMidnightIso('25/09/2026')).toBeNull()
	})
})

describe('report rows', () => {
	const base: ReportRow = {
		id: 1,
		reporter_player_id: 2,
		reported_player_id: 3,
		report_category: 2,
		details: null,
		room_id: null,
		room_instance_type: null,
		created_at: '2026-09-25T13:04:00Z',
		banned: 0,
		ban_expires: null,
		event_id: null,
		invention_id: null,
		custom_avatar_item_id: null,
		banned_by_player_id: null,
		banned_at: null,
		chat_message_id: null,
		image_id: null,
		unbanned_by_player_id: null,
		unbanned_at: null,
	}
	it('names the kind of report in priority order', () => {
		expect(reportKind(base)).toBe('Player')
		expect(reportKind({ ...base, image_id: 4 })).toBe('Photo')
		expect(reportKind({ ...base, image_id: 4, chat_message_id: 9 })).toBe('Chat message')
		expect(reportKind({ ...base, event_id: 1, invention_id: 2 })).toBe('Event')
	})
	it("leads a chat report's details with the quoted message", () => {
		expect(reportDetailsText(base)).toBe('')
		expect(reportDetailsText({ ...base, details: 'rude' })).toBe('rude')
		const chat_message = { text: 'hi', time_sent: '2026-01-01T00:00:00Z', chat_thread_id: 3 }
		expect(reportDetailsText({ ...base, chat_message_id: 9, chat_message })).toBe('“hi”')
		expect(reportDetailsText({ ...base, details: 'rude', chat_message_id: 9, chat_message })).toBe(
			'“hi” — rude'
		)
	})
	it('tells permanent, timed and lifted bans apart', () => {
		expect(banState({ ...base, banned: 1 })).toEqual({ kind: 'banned', expires: null })
		expect(banState({ ...base, banned: 1, ban_expires: '2030-01-01T00:00:00Z' })).toEqual({
			kind: 'banned',
			expires: '2030-01-01T00:00:00Z',
		})
		expect(
			banState({ ...base, unbanned_at: '2026-09-26T00:00:00Z', unbanned_by_player_id: 5 })
		).toEqual({ kind: 'lifted', by: 5 })
		expect(banState(base)).toEqual({ kind: 'none' })
	})
})
