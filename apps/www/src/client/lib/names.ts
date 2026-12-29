import { useEffect, useMemo, useState } from 'react'

import { call } from './api'
import { stripLead } from './format'

/** One row of `GET {accounts}/account/search` / `/account/bulk`. */
export interface PlayerSummary {
	accountId: number
	username: string
	displayName?: string
	profileImage?: string | null
	bannerImage?: string | null
	createdAt?: string
}

export function searchPlayers(accounts: string, name: string, signal?: AbortSignal) {
	return call<PlayerSummary[] | Record<string, never>>(
		`${accounts}/account/search?name=${encodeURIComponent(name)}`,
		{ signal }
	).then((r) => (Array.isArray(r) ? r : []))
}

/**
 * Username → account: the exact case-insensitive match from the prefix search, or an
 * error sentence.
 */
export async function findPlayer(accounts: string, input: string): Promise<PlayerSummary> {
	const name = stripLead(input)
	if (!name) throw new Error('Enter a username.')
	const results = await searchPlayers(accounts, name)
	const hit = results.find(
		(r) => typeof r.username === 'string' && r.username.toLowerCase() === name.toLowerCase()
	)
	if (!hit) throw new Error(`There's no player called @${name}.`)
	return hit
}

/** `@name` or digits → account id. Digits are taken as an id as is. */
export async function resolvePlayerId(accounts: string, input: string): Promise<number> {
	const t = input.trim()
	const bare = t.startsWith('#') ? t.slice(1) : t
	if (/^\d+$/.test(bare)) return Number(bare)
	return (await findPlayer(accounts, t)).accountId
}

const cache = new Map<number, PlayerSummary>()
const fetchedAt = new Map<number, number>()
/** A cached name is looked up again after this long, so a rename shows up without a reload. */
const NAME_TTL_MS = 60_000

/** `GET {accounts}/account/bulk?id=…` (deduplicated positive ids, one request). */
export async function bulkNames(accounts: string, ids: number[]): Promise<PlayerSummary[]> {
	const uniq = [...new Set(ids.filter((n) => Number.isInteger(n) && n > 0))]
	if (uniq.length === 0) return []
	const r = await call<PlayerSummary[]>(`${accounts}/account/bulk?id=${uniq.join(',')}`)
	const list = Array.isArray(r) ? r : []
	for (const p of list)
		if (typeof p.accountId === 'number') {
			cache.set(p.accountId, p)
			fetchedAt.set(p.accountId, Date.now())
		}
	return list
}

/**
 * Names for the ids a table shows. Merges into what it already knows so rows don't flash back
 * to `#id`s; failures leave bare ids.
 */
export function useNames(accounts: string, ids: Array<number | null | undefined>) {
	const key = useMemo(
		() =>
			[...new Set(ids.filter((n): n is number => typeof n === 'number' && n > 0))]
				.sort((a, b) => a - b)
				.join(','),
		[ids]
	)
	const [, setVersion] = useState(0)
	useEffect(() => {
		if (!key || !accounts) return
		const missing = key
			.split(',')
			.map(Number)
			.filter((id) => !cache.has(id) || Date.now() - (fetchedAt.get(id) ?? 0) > NAME_TTL_MS)
		if (missing.length === 0) return
		let live = true
		bulkNames(accounts, missing)
			.then(() => live && setVersion((v) => v + 1))
			.catch(() => {})
		return () => {
			live = false
		}
	}, [accounts, key])
	return (id: number | null | undefined) => (typeof id === 'number' ? cache.get(id) : undefined)
}
