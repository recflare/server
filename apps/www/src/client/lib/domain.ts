/** Pure helpers for the site's rules (kept apart from React so they're easy to test). */

export const IMAGE_WIDTHS = [64, 128, 256, 512, 1024] as const

/** The nearest width the img service accepts. */
export function nearestWidth(w: number) {
	let best: number = IMAGE_WIDTHS[0]
	for (const c of IMAGE_WIDTHS) if (Math.abs(c - w) < Math.abs(best - w)) best = c
	return best
}

/** `{img}/<name>` or `{img}/<name>?width=<w>`; null for an empty name. */
export function imageUrl(img: string, name: string | null | undefined, width?: number) {
	if (!name) return null
	// An absolute URL is used as-is, not prefixed with the image host.
	if (/^https?:\/\//.test(name)) return name
	const base = `${img}/${encodeURIComponent(name).replace(/%2F/g, '/')}`
	return width === undefined ? base : `${base}?width=${nearestWidth(width)}`
}

/**
 * `?next=` is honoured only for a path on this site. It must start with exactly one `/` (not
 * `//` or `/\`), hold no control characters, and still resolve to this origin once the URL
 * parser has had its say: the parser drops tabs and newlines, so `/<tab>/host` would otherwise
 * become `//host`.
 */
export function safeNext(next: string | null | undefined, fallback: string) {
	if (!next || next[0] !== '/') return fallback
	if (next[1] === '/' || next[1] === '\\') return fallback
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f\u007f]/.test(next)) return fallback
	try {
		const here = 'http://site.invalid'
		if (new URL(next, here).origin !== here) return fallback
	} catch {
		return fallback
	}
	return next
}

// ---------------------------------------------------------------------------------------------
// Ban length

export type BanPreset = '1h' | '1d' | '3d' | '7d' | '30d' | '90d' | 'permanent' | 'custom'
export type BanUnit = 'minutes' | 'hours' | 'days' | 'weeks'

export const BAN_PRESETS: Array<[BanPreset, string]> = [
	['1h', '1 hour'],
	['1d', '1 day'],
	['3d', '3 days'],
	['7d', '7 days'],
	['30d', '30 days'],
	['90d', '90 days'],
	['permanent', 'Permanent'],
	['custom', 'Custom…'],
]

export const BAN_UNITS: Array<[BanUnit, string]> = [
	['minutes', 'Minutes'],
	['hours', 'Hours'],
	['days', 'Days'],
	['weeks', 'Weeks'],
]

const PRESET_DAYS: Record<Exclude<BanPreset, 'permanent' | 'custom'>, number> = {
	'1h': 1 / 24,
	'1d': 1,
	'3d': 3,
	'7d': 7,
	'30d': 30,
	'90d': 90,
}

const UNIT_HOURS: Record<BanUnit, number> = { minutes: 1 / 60, hours: 1, days: 24, weeks: 168 }

export const MAX_BAN_HOURS = 87600 // ten years

export type BanBody =
	| { banned: true; days: number }
	| { banned: true; permanent: true }
	| { banned: true; hours: number }

export function banRequest(
	preset: BanPreset,
	amount: string,
	unit: BanUnit
): { ok: true; body: BanBody } | { ok: false; error: string } {
	if (preset === 'permanent') return { ok: true, body: { banned: true, permanent: true } }
	if (preset !== 'custom') return { ok: true, body: { banned: true, days: PRESET_DAYS[preset] } }
	const t = amount.trim()
	const n = t === '' ? NaN : Number(t)
	if (!Number.isFinite(n) || n <= 0)
		return { ok: false, error: 'Enter a length greater than zero.' }
	const hours = n * UNIT_HOURS[unit]
	if (hours > MAX_BAN_HOURS) {
		return { ok: false, error: 'That is longer than ten years. Use Permanent instead.' }
	}
	return { ok: true, body: { banned: true, hours } }
}

// ---------------------------------------------------------------------------------------------
// auth refusals

const AUTH_SENTENCES: Record<string, string> = {
	'password signup is disabled': "New accounts can't be created right now. Please try again later.",
	'too many accounts created from this network':
		'Too many accounts have been made from your network. Try again later or from another connection.',
	'account limit reached for this platform account':
		'That platform account has already made as many accounts as it may.',
	'invalid account_id or password': 'That username or password is wrong.',
	// what auth answers the game for the same thing
	invalid_username_or_password: 'That username or password is wrong.',
	'account_id or username is required': 'Enter both your username and your password.',
	'invalid or missing platform_auth': "Your platform sign-in couldn't be verified.",
	'unsupported platform; only Steam and Meta can be verified':
		'Only Steam and Meta sign-ins can be verified.',
	'no linked account for this platform identity':
		'No account is linked to that platform yet. Sign in with a password once to link it.',
	'refresh_token is invalid or expired': 'Your session has expired. Please sign in again.',
	'this device or network is blocked':
		'This device or network is blocked. If you think that is a mistake, contact the server operator.',
}

export function translateAuthError(
	action: 'login' | 'signup',
	status: number,
	body: Record<string, unknown>
): string {
	const desc = typeof body.error_description === 'string' ? body.error_description : ''
	if (desc && AUTH_SENTENCES[desc]) return AUTH_SENTENCES[desc]
	if (status >= 500 || body.error === 'server_error') return unavailable(action)
	return action === 'login'
		? "We couldn't sign you in. Check your details and try again."
		: "We couldn't create your account. Check your details and try again."
}

export function unavailable(action: 'login' | 'signup') {
	return action === 'login'
		? "Signing in isn't working right now. That's our problem, not yours. Please try again later."
		: "Accounts can't be created right now. That's our problem, not yours. Please try again later."
}

// ---------------------------------------------------------------------------------------------
// moderation rows

export interface ReportRow {
	id: number
	reporter_player_id: number
	reported_player_id: number
	report_category: number
	details: string | null
	/**
	 * true when `details` is the AI moderation bot's markdown. Set only by the single-report read
	 * (`GET /api/staff/reports/:id`); a player's own text never carries it, and lists do not.
	 */
	details_markdown?: boolean
	room_id: number | null
	room_instance_type: string | null
	created_at: string
	banned: number
	ban_expires: string | null
	event_id: number | null
	invention_id: number | null
	custom_avatar_item_id: string | null
	banned_by_player_id: number | null
	banned_at: string | null
	chat_message_id: number | string | null
	/** the reported chat message itself, as stored (after chat's profanity mask); newer servers only */
	chat_message?: { text: string; time_sent: string; chat_thread_id: number } | null
	image_id: number | null
	/** the reported photo's image key beside `image_id` (null when the photo is gone) */
	image_name?: string | null
	/** a room report's room (absent from older servers) */
	target_room_id?: number | null
	unbanned_by_player_id: number | null
	unbanned_at: string | null
}

export function reportKind(r: ReportRow): string {
	if (r.event_id) return 'Event'
	if (r.invention_id) return 'Invention'
	if (r.custom_avatar_item_id) return 'Avatar item'
	if (r.chat_message_id) return 'Chat message'
	if (r.image_id) return 'Photo'
	if (r.target_room_id) return 'Room'
	return 'Player'
}

/**
 * A report's details as the tables show them. A chat report's evidence is the message, so it
 * leads, quoted to tell the reported player's words from the reporter's note.
 */
export function reportDetailsText(r: ReportRow): string {
	const message = r.chat_message ? `“${r.chat_message.text}”` : null
	return [message, r.details].filter(Boolean).join(' — ')
}

export type BanState =
	| { kind: 'banned'; expires: string | null }
	| { kind: 'expired'; expires: string }
	| { kind: 'lifted'; by: number | null }
	| { kind: 'none' }

/**
 * A report's ban: *banned* only while in force (no end, or an end later than
 * `now`, the server's rule); `banned = 1` with a past end is *expired*.
 */
export function banState(r: ReportRow, now = Date.now()): BanState {
	if (r.banned === 1) {
		const end = r.ban_expires === null ? null : Date.parse(r.ban_expires)
		if (r.ban_expires !== null && end !== null && end <= now) {
			return { kind: 'expired', expires: r.ban_expires }
		}
		return { kind: 'banned', expires: r.ban_expires }
	}
	if (r.unbanned_at) return { kind: 'lifted', by: r.unbanned_by_player_id }
	return { kind: 'none' }
}

/** `YYYY-MM-DD` → local midnight ISO; `dayAfter` adds a day (the server's `to` is exclusive). */
export function localMidnightIso(date: string, dayAfter = false): string | null {
	const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
	if (!m) return null
	const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (dayAfter ? 1 : 0))
	return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/** Gift/token amount input: a whole number within ±cap (and ≥ min). */
export function wholeNumber(input: string, min: number, max: number): number | null {
	const t = input.trim()
	if (!/^-?\d+$/.test(t)) return null
	const n = Number(t)
	if (!Number.isSafeInteger(n) || n < min || n > max) return null
	return n
}

/** Maintenance minutes: blank/negative/non-numeric → 0; fractions floored. */
export function maintenanceMinutes(input: string): number {
	const n = Number(input.trim())
	if (input.trim() === '' || !Number.isFinite(n) || n < 0) return 0
	return Math.floor(n)
}
