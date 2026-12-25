import { describe, expect, it, vi } from 'vitest'

import { mockFetch, tokenWith } from '@/test/utils'

import {
	ApiError,
	call,
	errorMessage,
	getToken,
	SESSION_EXPIRED,
	setToken,
	UNAUTHORIZED_EVENT,
} from './api'
import { rolesFromToken } from './session'
import { grantableStaffRoles, STAFF_ROLE_LABEL, STAFF_ROLES } from './staff-roles'

describe('errorMessage', () => {
	const o = { authed: false, emptyBody: false }
	it('prefers a readable error sentence', () => {
		expect(errorMessage(403, { error: 'You may not do that.' }, o)).toBe('You may not do that.')
	})
	it('skips a bare OAuth code when a description exists', () => {
		expect(
			errorMessage(400, { error: 'invalid_grant', error_description: 'bad password' }, o)
		).toBe('bad password')
		expect(errorMessage(400, { error: 'invalid_grant' }, o)).toBe('invalid_grant')
	})
	it("reads the PascalCase Error of api's custom-item envelope", () => {
		expect(
			errorMessage(403, { Value: null, Success: false, Error: 'Selling needs Rec Room Plus.' }, o)
		).toBe('Selling needs Rec Room Plus.')
		expect(errorMessage(400, { Success: false, Error: null }, o)).toBe('Request failed (400).')
	})
	it('falls back to the status', () => {
		expect(errorMessage(500, {}, o)).toBe('Request failed (500).')
	})
	it('uses the declared sentence for an empty 400', () => {
		expect(
			errorMessage(
				400,
				{},
				{ authed: true, emptyBody: true, emptyBadRequest: 'That email looks wrong.' }
			)
		).toBe('That email looks wrong.')
	})
	it('says the session expired on an authed 401', () => {
		expect(errorMessage(401, { error: 'Unauthorized' }, { authed: true, emptyBody: false })).toBe(
			SESSION_EXPIRED
		)
	})
})

describe('call', () => {
	it('sends form bodies urlencoded with the token', async () => {
		setToken('tok')
		const calls = mockFetch(() => ({ json: { ok: true } }))
		await call('https://auth.test/connect/token', {
			auth: true,
			body: { form: { a: 1, b: 'x y' } },
		})
		expect(calls[0]!.headers['Content-Type']).toBe('application/x-www-form-urlencoded')
		expect(calls[0]!.headers.Authorization).toBe('Bearer tok')
		expect(calls[0]!.body).toEqual({ a: '1', b: 'x y' })
		expect(calls[0]!.method).toBe('POST')
	})

	it('leaves the multipart content type to the browser', async () => {
		const calls = mockFetch(() => ({ json: {} }))
		const fd = new FormData()
		fd.append('FileType', '3')
		await call('https://storage.test/upload', { body: { multipart: fd } })
		expect(calls[0]!.headers['Content-Type']).toBeUndefined()
		expect(calls[0]!.body).toBe(fd)
	})

	it('treats an empty or unparseable body as {}', async () => {
		mockFetch(() => ({ text: 'not json' }))
		expect(await call('https://x.test/')).toEqual({})
	})

	it('clears the token and signals on an authed 401', async () => {
		setToken('tok')
		mockFetch(() => ({ status: 401, text: '' }))
		const heard = vi.fn()
		window.addEventListener(UNAUTHORIZED_EVENT, heard)
		await expect(call('https://x.test/', { auth: true })).rejects.toThrow(SESSION_EXPIRED)
		expect(getToken()).toBeNull()
		expect(heard).toHaveBeenCalled()
		window.removeEventListener(UNAUTHORIZED_EVENT, heard)
	})

	it('keeps the token on an unauthed 401', async () => {
		setToken('tok')
		mockFetch(() => ({ status: 401, json: { error: 'nope' } }))
		await expect(call('https://x.test/')).rejects.toBeInstanceOf(ApiError)
		expect(getToken()).toBe('tok')
	})

	it('reports a network failure as such', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Promise.reject(new TypeError('offline')))
		)
		const err = await call('https://x.test/').catch((e: unknown) => e)
		expect(err).toBeInstanceOf(ApiError)
		expect((err as ApiError).network).toBe(true)
	})
})

describe('role gate', () => {
	it('reads role from the unverified payload', () => {
		expect(rolesFromToken(tokenWith(['developer']))).toEqual({
			admin: false,
			staff: true,
			developer: true,
			broadcaster: true,
		})
		expect(rolesFromToken(tokenWith(['moderator']))).toEqual({
			admin: false,
			staff: true,
			developer: false,
			broadcaster: false,
		})
		expect(rolesFromToken(tokenWith(['betastudio']))).toEqual({
			admin: false,
			staff: false,
			developer: false,
			broadcaster: false,
		})
		// RecFlare's hierarchy is admin ⊃ developer ⊃ moderator: an admin reads as all three
		expect(rolesFromToken(tokenWith(['admin']))).toEqual({
			admin: true,
			staff: true,
			developer: true,
			broadcaster: true,
		})
	})
	it('reads a moderator as staff, but only developer and up as developer', () => {
		expect(rolesFromToken(tokenWith(['gameClient', 'moderator']))).toEqual({
			admin: false,
			staff: true,
			developer: false,
			broadcaster: false,
		})
		expect(rolesFromToken(tokenWith(['artteam', 'screenshare'])).staff).toBe(false)
	})
	it("reads who may run multi-instance events: the game's role, or a developer", () => {
		expect(rolesFromToken(tokenWith(['multiinstanceevent']))).toEqual({
			admin: false,
			staff: false,
			developer: false,
			broadcaster: true,
		})
		expect(rolesFromToken(tokenWith(['guestbroadcaster', 'moderator'])).broadcaster).toBe(false)
	})
	it('offers only the roles the viewer may grant, in hierarchy order', () => {
		expect(grantableStaffRoles(false)).toEqual(['moderator'])
		expect(grantableStaffRoles(true)).toEqual(['developer', 'moderator'])
		expect(STAFF_ROLES.map((r) => STAFF_ROLE_LABEL[r])).toEqual(['Admin', 'Developer', 'Moderator'])
	})
	it('treats a malformed token as no roles', () => {
		expect(rolesFromToken('nonsense')).toEqual({ staff: false, developer: false })
		expect(rolesFromToken('a.%%%.c')).toEqual({ staff: false, developer: false })
		expect(rolesFromToken(null)).toEqual({ staff: false, developer: false })
	})
})
