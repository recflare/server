import { describe, expect, it } from 'vitest'

import { isRealStaffEndpoint } from './real-endpoints'

describe('isRealStaffEndpoint', () => {
	it('matches the routes RecFlare www serves', () => {
		expect(isRealStaffEndpoint('GET', '/api/staff/reports')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/reports/top-reported')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/reports/42')).toBe(true)
		expect(isRealStaffEndpoint('DELETE', '/api/staff/reports/42')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/players/992/username-changes')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/players/992/clear-ips')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/players/992/mark-images-invisible')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/reports/42/ban')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/bans')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/players/992')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/players/992/linked')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/players/992/gift-xp')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/players/992/grant-plus')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/online/gift-tokens')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/discord-roles/sync')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/studio-access')).toBe(true)
		expect(isRealStaffEndpoint('DELETE', '/api/staff/studio-access/3')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/account-flags')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/lists')).toBe(true)
		expect(isRealStaffEndpoint('PUT', '/api/staff/lists/featured')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/sandbox')).toBe(true)
		expect(isRealStaffEndpoint('PUT', '/api/staff/sandbox')).toBe(true)
		expect(isRealStaffEndpoint('GET', '/api/staff/staff-roles')).toBe(true)
		expect(isRealStaffEndpoint('PUT', '/api/staff/players/992/staff-role')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/rooms/3/gift-tokens')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/rooms/3/gift-consumable')).toBe(true)
	})

	it('refuses routes the server lacks', () => {
		for (const [method, p] of [
			['GET', '/api/staff/overview'],
			['GET', '/api/staff/audit'],
			['GET', '/api/staff/consumables'],
			['GET', '/api/staff/broadcast-access'],
			['GET', '/api/staff/records/player/3'],
			['PATCH', '/api/staff/records/event/3'],
			['POST', '/api/staff/inventions/3/takedown'],
			['GET', '/api/staff/teleport'],
			['POST', '/api/staff/teleport/summon/3'],
			['GET', '/api/staff/players'],
			['GET', '/api/staff/tickets'],
			['GET', '/api/staff/appeals'],
			['GET', '/api/staff/gift-skins'],
			['POST', '/api/staff/reports'],
			['PATCH', '/api/staff/reports/42/ban'],
			['POST', '/api/staff/reports/42/wipe'],
			['GET', '/api/staff/no-such-page'],
		] as const) {
			expect(isRealStaffEndpoint(method, p), `${method} ${p}`).toBe(false)
		}
	})

	it('rejects methods RecFlare does not serve on a real path', () => {
		for (const [method, path] of [
			['POST', '/reports/42'],
			['GET', '/players/992/username-changes'],
			['POST', '/account-flags'],
			['POST', '/lists'],
			['POST', '/lists/featured'],
			['POST', '/sandbox'],
			['GET', '/studio-access/3'],
		] as const) {
			expect(isRealStaffEndpoint(method, `/api/staff${path}`), `${method} ${path}`).toBe(false)
		}
	})

	it('respects the method (bans is read-only)', () => {
		expect(isRealStaffEndpoint('GET', '/api/staff/bans')).toBe(true)
		expect(isRealStaffEndpoint('POST', '/api/staff/bans')).toBe(false)
	})

	it('ignores non-staff paths', () => {
		expect(isRealStaffEndpoint('GET', '/api/account/me')).toBe(false)
		expect(isRealStaffEndpoint('GET', '/staff/reports')).toBe(false)
	})
})
