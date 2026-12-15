import { afterEach, describe, expect, test } from 'vitest'

import { PlatformType } from '@repo/domain/src/enums'

import { checkPlatformAccountAge, discordAccountCreatedAt } from '../../platform-age'

import type { Env } from '../../context'

const DAY_MS = 86_400_000
const NOW = new Date('2026-12-13T00:00:00Z')
const STEAM_ID = '76561198000000001'
const STEAM_KEY = '0123456789ABCDEF0123456789ABCDEF'

/** A Discord snowflake minted at `at`, as Discord would for a user made then. */
const snowflakeAt = (at: Date) =>
	(((BigInt(at.getTime()) - 1420070400000n) << 22n) | 0x12345n).toString()

/** Just the bindings the gate reads. */
function envWith(vars: Partial<Record<string, unknown>> = {}, steamKey = STEAM_KEY): Env {
	return {
		STEAM_WEB_API_KEY: { get: async () => steamKey },
		...vars,
	} as unknown as Env
}

const realFetch = globalThis.fetch
afterEach(() => {
	globalThis.fetch = realFetch
})

/** Stand in for Steam; returns the URLs asked for. */
function stubSteam(answer: () => Response | Promise<Response>): string[] {
	const calls: string[] = []
	globalThis.fetch = (async (url: string) => {
		calls.push(url)
		return answer()
	}) as unknown as typeof fetch
	return calls
}

const summary = (player: Record<string, unknown>) =>
	Response.json({ response: { players: [{ steamid: STEAM_ID, ...player }] } })

describe('Discord', () => {
	test('reads the creation time off a snowflake', () => {
		// Discord's documented example id: 2016-04-30T11:18:25.796Z.
		expect(discordAccountCreatedAt('175928847299117063')?.toISOString()).toBe(
			'2016-04-30T11:18:25.796Z'
		)
		expect(discordAccountCreatedAt('not-a-snowflake')).toBeNull()
	})

	test('refuses an account younger than the minimum, allows an older one', async () => {
		const young = snowflakeAt(new Date(NOW.getTime() - 29 * DAY_MS))
		const old = snowflakeAt(new Date(NOW.getTime() - 31 * DAY_MS))
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Discord, young, NOW)
		).resolves.toMatchObject({ allowed: false, reason: 'too_new' })
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Discord, old, NOW)
		).resolves.toEqual({ allowed: true })
	})

	test('the minimum is a knob, and 0 turns the gate off', async () => {
		const tenDays = snowflakeAt(new Date(NOW.getTime() - 10 * DAY_MS))
		const check = (days: string) =>
			checkPlatformAccountAge(
				envWith({ MIN_PLATFORM_ACCOUNT_AGE_DAYS: days }),
				PlatformType.Discord,
				tenDays,
				NOW
			)
		await expect(check('7')).resolves.toEqual({ allowed: true })
		await expect(check('14')).resolves.toMatchObject({ allowed: false })
		await expect(check('0')).resolves.toEqual({ allowed: true })
	})
})

describe('Steam', () => {
	test('refuses a public profile younger than the minimum', async () => {
		const calls = stubSteam(() =>
			summary({ timecreated: (NOW.getTime() - 5 * DAY_MS) / 1000, communityvisibilitystate: 3 })
		)
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({
			allowed: false,
			reason: 'too_new',
			description: 'Steam account is too new to create an account',
		})
		expect(calls).toHaveLength(1)
		expect(calls[0]).toContain(`key=${STEAM_KEY}`)
		expect(calls[0]).toContain(`steamids=${STEAM_ID}`)
	})

	test('allows a public profile older than the minimum', async () => {
		stubSteam(() => summary({ timecreated: (NOW.getTime() - 400 * DAY_MS) / 1000 }))
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({ allowed: true })
	})

	test('a private profile is refused by default and allowed when the knob is on', async () => {
		stubSteam(() => summary({ communityvisibilitystate: 1 }))
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({
			allowed: false,
			reason: 'private_profile',
			description: 'Steam profile is private; its account age cannot be checked',
		})
		await expect(
			checkPlatformAccountAge(
				envWith({ STEAM_PRIVATE_PROFILE_SIGNUP: 'on' }),
				PlatformType.Steam,
				STEAM_ID,
				NOW
			)
		).resolves.toEqual({ allowed: true })
		// The gate switched off reaches neither question.
		await expect(
			checkPlatformAccountAge(
				envWith({ MIN_PLATFORM_ACCOUNT_AGE_DAYS: '0' }),
				PlatformType.Steam,
				STEAM_ID,
				NOW
			)
		).resolves.toEqual({ allowed: true })
	})

	test('Steam being down or answering nothing lets the sign-up through', async () => {
		stubSteam(() => new Response('oops', { status: 503 }))
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({ allowed: true })
		stubSteam(() => Response.json({ response: { players: [] } }))
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({ allowed: true })
		stubSteam(() => Promise.reject(new Error('network')))
		await expect(
			checkPlatformAccountAge(envWith(), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({ allowed: true })
	})

	test('a placeholder or missing key skips Steam without asking it', async () => {
		const calls = stubSteam(() => summary({ timecreated: NOW.getTime() / 1000 }))
		await expect(
			checkPlatformAccountAge(envWith({}, 'placeholder'), PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({ allowed: true })
		const missing = {
			STEAM_WEB_API_KEY: { get: () => Promise.reject(new Error('no such secret')) },
		} as unknown as Env
		await expect(
			checkPlatformAccountAge(missing, PlatformType.Steam, STEAM_ID, NOW)
		).resolves.toEqual({ allowed: true })
		expect(calls).toHaveLength(0)
	})
})

test('platforms the gate does not cover are always allowed', async () => {
	const calls = stubSteam(() => summary({}))
	await expect(
		checkPlatformAccountAge(envWith(), PlatformType.Oculus, '27061366730207360', NOW)
	).resolves.toEqual({ allowed: true })
	expect(calls).toHaveLength(0)
})
