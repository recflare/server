import { categoryLabel } from '@/lib/labels'

import type { ReportRow } from '@/lib/domain'

/** How long a ban runs: never ends, ends on a date, or ends within a day. */
export type BanLength = 'all' | 'permanent' | 'timed' | 'soon'
export type BanSort = 'newest' | 'oldest' | 'ends'

export interface BanFilters {
	q: string
	/** report category, or 'all' */
	category: string
	length: BanLength
	/** the moderator's account id, or 'all' */
	by: string
	sort: BanSort
}

export const NO_BAN_FILTERS: BanFilters = {
	q: '',
	category: 'all',
	length: 'all',
	by: 'all',
	sort: 'newest',
}

const DAY = 24 * 60 * 60 * 1000

export function bansFiltered(f: BanFilters): boolean {
	return f.q.trim() !== '' || f.category !== 'all' || f.length !== 'all' || f.by !== 'all'
}

const bannedAt = (r: ReportRow) => Date.parse(r.banned_at ?? r.created_at) || 0
const endsAt = (r: ReportRow) => (r.ban_expires === null ? Infinity : Date.parse(r.ban_expires))

/**
 * The bans a staff member is looking for. Search matches the banned player's or the moderator's
 * name, `#id` / bare digits as the player id or the report id, the category, and the report's
 * details. `nameOf` returns the text the page knows for an account (username and display name).
 */
export function filterBans(
	rows: ReportRow[],
	f: BanFilters,
	nameOf: (accountId: number | null) => string,
	now = Date.now()
): ReportRow[] {
	const q = f.q.trim().replace(/^[@#]/, '').toLowerCase()
	const out = rows.filter((r) => {
		if (f.category !== 'all' && String(r.report_category) !== f.category) return false
		if (f.by !== 'all' && String(r.banned_by_player_id) !== f.by) return false
		if (f.length === 'permanent' && r.ban_expires !== null) return false
		if (f.length === 'timed' && r.ban_expires === null) return false
		if (f.length === 'soon' && !(r.ban_expires !== null && endsAt(r) - now <= DAY)) return false
		if (q === '') return true
		const hay = [
			nameOf(r.reported_player_id),
			nameOf(r.banned_by_player_id),
			categoryLabel(r.report_category),
			r.details ?? '',
		]
			.join(' ')
			.toLowerCase()
		return hay.includes(q) || String(r.reported_player_id) === q || String(r.id) === q
	})
	return out.sort((a, b) =>
		f.sort === 'oldest'
			? bannedAt(a) - bannedAt(b)
			: f.sort === 'ends'
				? // soonest first; bans that never end go last
					endsAt(a) === endsAt(b)
					? 0
					: endsAt(a) < endsAt(b)
						? -1
						: 1
				: bannedAt(b) - bannedAt(a)
	)
}
