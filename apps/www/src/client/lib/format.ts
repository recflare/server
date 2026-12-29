import { clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

import type { ClassValue } from 'clsx'

export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs))
}

const compactFmt = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** 1234 → "1.2K" */
export function compact(n: number | null | undefined) {
	return compactFmt.format(Number.isFinite(n) ? (n as number) : 0)
}

export function plural(n: number, one: string, many = `${one}s`) {
	return `${n.toLocaleString()} ${n === 1 ? one : many}`
}

export function parseDate(iso: unknown): Date | null {
	if (typeof iso !== 'string' && typeof iso !== 'number') return null
	const d = new Date(iso)
	return Number.isNaN(d.getTime()) ? null : d
}

export function localDate(iso: unknown, fallback = '') {
	const d = parseDate(iso)
	return d ? d.toLocaleDateString() : fallback
}

/** Local date and time to the minute, e.g. "Oct 21, 2026, 4:00 PM". */
export function localDateTime(iso: unknown, fallback = '') {
	const d = parseDate(iso)
	return d ? d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : fallback
}

/** Moderation dates, in UTC so staff everywhere read the same time; say "UTC" beside it. */
export function utcMinute(iso: unknown) {
	const d = parseDate(iso)
	if (!d) return '—'
	return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
}

/** "just now", "5m ago", "3h ago", "2d ago" (under a week), else a local date. */
export function relativeTime(iso: unknown, now = Date.now()) {
	const d = parseDate(iso)
	if (!d) return ''
	const s = Math.max(0, Math.floor((now - d.getTime()) / 1000))
	if (s < 60) return 'just now'
	const m = Math.floor(s / 60)
	if (m < 60) return `${m}m ago`
	const h = Math.floor(m / 60)
	if (h < 24) return `${h}h ago`
	const days = Math.floor(h / 24)
	if (days < 7) return `${days}d ago`
	return d.toLocaleDateString()
}

export function bytes(n: number | null | undefined) {
	if (n === null || n === undefined || !Number.isFinite(n)) return 'missing'
	if (n < 1024) return `${n} B`
	if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
	return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** The game writes room names with a leading `^`. */
export function roomName(name: unknown) {
	return `^${typeof name === 'string' ? name : ''}`
}

/** Strip one leading `@` (or other marker) and surrounding space. */
export function stripLead(s: string, chars = '@') {
	const t = s.trim()
	return t && chars.includes(t[0]!) ? t.slice(1).trim() : t
}

export function num(v: unknown, fallback = 0) {
	return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

export function str(v: unknown, fallback = '') {
	return typeof v === 'string' ? v : fallback
}

/** Characters other than letters, digits, `_`, `.`, `-` → `-` (download file names). */
export function safeFileName(s: string) {
	return s.replace(/[^A-Za-z0-9_.-]+/g, '-')
}

export const TOKEN_CAP = 2147483647

/** How long until `iso`: `40m`, `2h`, `3d` (`a moment` when due or past). */
export function timeUntil(iso: unknown, now = Date.now()) {
	const d = parseDate(iso)
	if (!d) return ''
	const s = Math.floor((d.getTime() - now) / 1000)
	if (s < 60) return 'a moment'
	const m = Math.floor(s / 60)
	if (m < 60) return `${m}m`
	const h = Math.floor(m / 60)
	if (h < 48) return `${h}h`
	return `${Math.floor(h / 24)}d`
}

export interface BanEnd {
	/** no end; ends later than `now`; ended at or before `now` (the server's *in force* rule) */
	state: 'permanent' | 'active' | 'expired'
	/** "Permanent", "7d remaining", "Expires soon", "Expired 2d ago" */
	label: string
	/** the exact end in local time for a tooltip ("Ends …" / "Ended …"); '' when permanent */
	exact: string
}

/**
 * How a ban's end reads: time left rounded up while in force, time since
 * rounded down once past. `expires` null → permanent.
 */
export function banEnd(expires: string | null | undefined, now = Date.now()): BanEnd {
	if (expires === null || expires === undefined) {
		return { state: 'permanent', label: 'Permanent', exact: '' }
	}
	const d = parseDate(expires)
	if (!d) return { state: 'active', label: 'Ends', exact: '' }
	const when = localDateTime(d.toISOString())
	const ms = d.getTime() - now
	if (ms > 0) {
		const m = Math.ceil(ms / 60_000)
		const h = Math.ceil(ms / 3_600_000)
		const label =
			ms < 60_000
				? 'Expires soon'
				: m < 60
					? `${m}m remaining`
					: h < 48
						? `${h}h remaining`
						: `${Math.ceil(ms / 86_400_000)}d remaining`
		return { state: 'active', label, exact: `Ends ${when}` }
	}
	const m = Math.floor(-ms / 60_000)
	const h = Math.floor(m / 60)
	const label =
		m < 1
			? 'Expired just now'
			: m < 60
				? `Expired ${m}m ago`
				: h < 24
					? `Expired ${h}h ago`
					: `Expired ${Math.floor(h / 24)}d ago`
	return { state: 'expired', label, exact: `Ended ${when}` }
}

export interface RoomTag {
	Tag: string
	/** 0 creator-picked, 1 system (`beta`, `limitsv2`), 2 the game's own (`rro`) */
	Type?: number
}

/** The room tags worth showing: all but the system ones, which say what the scene needs to run. */
export function roomTags(tags: RoomTag[] | null | undefined): string[] {
	return (tags ?? []).filter((t) => t.Tag && t.Type !== 1).map((t) => t.Tag)
}
