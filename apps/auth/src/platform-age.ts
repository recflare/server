/**
 * The minimum-age gate on SSO sign-ups: a NEW account made from a Steam or Discord
 * identity is refused while that identity is younger than MIN_PLATFORM_ACCOUNT_AGE_DAYS.
 * A throwaway Steam or Discord account costs nothing to make, so the per-identity signup
 * cap alone stops nobody who is willing to make another one; a month's wait does.
 *
 * Only account CREATION is gated. Signing in to an existing account, and linking an
 * identity to an account that already has a password, never read this — a player who
 * got in is never locked out by it later.
 *
 * How each platform's age is found:
 *  - Discord: exactly, and offline. A Discord user id is a snowflake whose top 42 bits
 *    are milliseconds since the Discord epoch (2015-01-01), stamped when the user was made.
 *  - Steam: from the Web API's `GetPlayerSummaries`, whose `timecreated` is returned ONLY
 *    for a public profile. A private, friends-only or never-set-up profile has no date,
 *    so by default (STEAM_PRIVATE_PROFILE_SIGNUP) such a sign-up is refused and the player
 *    is asked to make the profile public; once the account exists they may go private
 *    again, since nothing here runs on sign-in. (The SteamID's
 *    account number is no substitute. Sampling public profiles in Dec 2026 found ids
 *    ordered by join date up to ~1.930e9 (Aug 2025), then Sept-Dec 2025 accounts mixed
 *    together above it, and no profile at all past ~1.933e9: newer accounts aren't where
 *    a "bigger id = newer" rule would look for them.)
 */

import { PlatformType } from '@repo/domain/src/enums'
import { flagVar, intVar, logger } from '@repo/hono-helpers'

import type { Env } from './context'

/** Minimum age, in days, of the Steam/Discord account behind a new SSO sign-up. */
export const DEFAULT_MIN_PLATFORM_ACCOUNT_AGE_DAYS = 30

/** Milliseconds since the Unix epoch at Discord's epoch, 2015-01-01T00:00:00Z. */
const DISCORD_EPOCH_MS = 1420070400000n

const STEAM_SUMMARIES_URL = 'https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/'

/**
 * How long a sign-up waits on Steam before going ahead without it. Steam being slow or
 * down is not the player's doing, so it lets the sign-up through rather than failing it.
 */
const STEAM_TIMEOUT_MS = 3000

/** A Steam Web API key is 32 hex digits; anything else is the deploy placeholder. */
const STEAM_KEY_PATTERN = /^[0-9A-F]{32}$/i

/**
 * What the gate decided about a sign-up. Each `description` is a fixed string (no day
 * count in it) because `www` translates refusals by exact match (auth-messages.ts).
 */
export type PlatformAgeVerdict =
	{ allowed: true } | { allowed: false; reason: 'too_new' | 'private_profile'; description: string }

/** When a Discord user was made, read off its snowflake id; null for an id that isn't one. */
export function discordAccountCreatedAt(userId: string): Date | null {
	if (!/^\d{1,20}$/.test(userId)) return null
	return new Date(Number((BigInt(userId) >> 22n) + DISCORD_EPOCH_MS))
}

type SteamCreatedAt =
	{ status: 'known'; createdAt: Date } | { status: 'private' } | { status: 'unavailable' }

/**
 * When a Steam account was made, from its public profile. `private` when Steam answered
 * but withheld the date; `unavailable` when it couldn't be asked (no key, timeout, an
 * error, an answer naming no such player).
 */
export async function steamAccountCreatedAt(
	apiKey: string,
	steamId: string
): Promise<SteamCreatedAt> {
	const url = `${STEAM_SUMMARIES_URL}?key=${encodeURIComponent(apiKey)}&steamids=${encodeURIComponent(steamId)}`
	try {
		// Resolved per call, not captured at import, so tests can stand in for Steam.
		const res = await globalThis.fetch(url, { signal: AbortSignal.timeout(STEAM_TIMEOUT_MS) })
		if (!res.ok) {
			logger.error('Steam GetPlayerSummaries failed', { status: res.status })
			return { status: 'unavailable' }
		}
		const body = (await res.json()) as {
			response?: { players?: Array<{ steamid?: string; timecreated?: number }> }
		}
		const player = body.response?.players?.find((p) => p.steamid === steamId)
		if (!player) {
			logger.error('Steam GetPlayerSummaries returned no such player', { steamId })
			return { status: 'unavailable' }
		}
		if (typeof player.timecreated !== 'number' || player.timecreated <= 0) {
			return { status: 'private' }
		}
		return { status: 'known', createdAt: new Date(player.timecreated * 1000) }
	} catch (err) {
		logger.error('Steam GetPlayerSummaries unreachable', {
			error: err instanceof Error ? err.message : String(err),
		})
		return { status: 'unavailable' }
	}
}

/**
 * Whether a new account may be made from this verified platform identity. Platforms the
 * gate doesn't cover (Meta, anything else) are always allowed.
 */
export async function checkPlatformAccountAge(
	env: Env,
	platform: number,
	platformId: string,
	now: Date = new Date()
): Promise<PlatformAgeVerdict> {
	const minDays = intVar(env.MIN_PLATFORM_ACCOUNT_AGE_DAYS, DEFAULT_MIN_PLATFORM_ACCOUNT_AGE_DAYS)
	if (minDays <= 0) return { allowed: true }
	const tooNew = (createdAt: Date): PlatformAgeVerdict =>
		now.getTime() - createdAt.getTime() >= minDays * 86_400_000
			? { allowed: true }
			: {
					allowed: false,
					reason: 'too_new',
					description: `${platformName(platform)} account is too new to create an account`,
				}

	if (platform === PlatformType.Discord) {
		const createdAt = discordAccountCreatedAt(platformId)
		// Not a snowflake can't happen for a Discord-vouched id; let it through, not guess.
		return createdAt ? tooNew(createdAt) : { allowed: true }
	}

	if (platform === PlatformType.Steam) {
		// A secret missing from the store throws; that's "not configured" too.
		const apiKey = (await env.STEAM_WEB_API_KEY.get().catch(() => '')).trim()
		if (!STEAM_KEY_PATTERN.test(apiKey)) {
			logger.warn('Steam account-age check skipped: STEAM_WEB_API_KEY is not configured')
			return { allowed: true }
		}
		const found = await steamAccountCreatedAt(apiKey, platformId)
		if (found.status === 'known') return tooNew(found.createdAt)
		if (found.status === 'private' && !flagVar(env.STEAM_PRIVATE_PROFILE_SIGNUP, false)) {
			return {
				allowed: false,
				reason: 'private_profile',
				description: 'Steam profile is private; its account age cannot be checked',
			}
		}
		return { allowed: true }
	}

	return { allowed: true }
}

function platformName(platform: number): string {
	return platform === PlatformType.Discord ? 'Discord' : 'Steam'
}
