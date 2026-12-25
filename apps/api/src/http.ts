import { PlatformType } from '@repo/domain/src/enums'
import {
	can,
	PERMISSIONS,
	validateAndGetAccountId,
	validateAndGetPlatform,
	validateAndGetPlus,
	validateAndGetRoles,
} from '@repo/jwt'

import type { Context } from 'hono'
import type { App } from './context'

/**
 * Resolve the account id from a Bearer token, mirroring the repeated
 * auth-header check. Returns `null` when the header is missing,
 * the token is invalid, or the `sub` claim isn't an integer.
 */
export async function authedId(c: Context<App>): Promise<number | null> {
	return validateAndGetAccountId(c.req.raw, await c.env.JWT_SECRET.get())
}

/**
 * The `role` claim from a Bearer token — the operator-granted roles the auth worker
 * stamps from the account's flags (a plain player's token is just `['gameClient']`).
 * `null` when the request carries no valid token, which callers treat as a 401; an
 * empty array means a valid token with no roles. Shaped to mirror {@link authedId}.
 */
export async function authedRoles(c: Context<App>): Promise<string[] | null> {
	return validateAndGetRoles(c.req.raw, await c.env.JWT_SECRET.get())
}

/**
 * Whether the caller's token carries a staff role (`moderator` or `developer`). False for
 * no token, as for a plain player's. What lets staff past an owner-only check — a takedown
 * of someone else's photo or invention — so each such use should also write an audit row.
 */
export async function authedStaff(c: Context<App>): Promise<boolean> {
	return can(await authedRoles(c), PERMISSIONS.CONTENT_MODERATE)
}

/**
 * Whether the caller's token carries the `rn.plus` claim — Rec Room Plus, stamped by `auth`
 * from `account.hasPlus` at sign-in (so a newly granted player must sign in again). The same
 * test as `econ`'s `isSubscriber`; nothing re-reads the account for it.
 */
export async function authedPlus(c: Context<App>): Promise<boolean> {
	return validateAndGetPlus(c.req.raw, await c.env.JWT_SECRET.get())
}

/** Whether the caller signed in on the website (`rn.plat` = RecNet) rather than in the game. */
export async function authedFromWeb(c: Context<App>): Promise<boolean> {
	const platform = await validateAndGetPlatform(c.req.raw, await c.env.JWT_SECRET.get())
	return platform === PlatformType.RecNet
}

/** Results.Unauthorized() equivalent — 401 with empty body. */
export function unauthorized(c: Context<App>) {
	return c.body(null, 401)
}

/**
 * Reads the `Ids` form field of a bulk POST into a list of integer ids.
 *
 * BOTH spellings, because the client uses both: `Ids` REPEATED once per id
 * (`Ids=101&Ids=102&Ids=103`, what the player-events bulk sends) and a single
 * comma-separated `Ids=1,2,3`. `parseBody({ all: true })` is what keeps the repeated form
 * from collapsing to its last value — plain `parseBody()` would answer one id out of
 * three, which reads as a short result rather than as an error.
 *
 * `ids` is accepted alongside `Ids` so a hand-written request doesn't silently come back
 * empty. Values that aren't integers are dropped; duplicates and order are left alone,
 * since the caller renders them in request order.
 */
function strictId(value: string): number | null {
	const trimmed = value.trim()
	if (!/^\d+$/.test(trimmed)) return null
	const id = Number(trimmed)
	return Number.isSafeInteger(id) ? id : null
}

export async function parseFormIds(c: Context<App>): Promise<number[]> {
	const body = await c.req
		.parseBody({ all: true })
		.catch(() => ({}) as Record<string, string | string[] | File | File[]>)
	const raw = [body.Ids, body.ids].flat()
	return raw
		.filter((v): v is string => typeof v === 'string')
		.flatMap((v) => v.split(','))
		.map(strictId)
		.filter((n): n is number => n !== null)
}

/** Read integer ids from repeated `id` query params. The 2023 client passes these to
 * the bulk GET endpoints as one value per id (`?id=1&id=2`), never comma-separated. */
export function queryIds(c: Context<App>): number[] {
	return (
		c.req
			.queries('id')
			?.map(strictId)
			.filter((n): n is number => n !== null) ?? []
	)
}
