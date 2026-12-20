/** Pure helpers for the players-online page. */

export const RANGES = ['24h', '7d', '30d', '90d'] as const
export type Range = (typeof RANGES)[number]

export function parseRange(v: string | null): Range {
	return (RANGES as readonly string[]).includes(v ?? '') ? (v as Range) : '24h'
}

export const RANGE_WORDS: Record<Range, string> = {
	'24h': '24 hours',
	'7d': '7 days',
	'30d': '30 days',
	'90d': '90 days',
}

export interface Point {
	t: number
	players: number
}

export function chartTitle(bucketSeconds: number) {
	if (bucketSeconds <= 300) return 'Players online, every 5 minutes'
	if (bucketSeconds >= 86400) return 'Peak players online, per day'
	const h = Math.round(bucketSeconds / 3600)
	return `Peak players online, per ${h === 1 ? 'hour' : `${h} hours`}`
}

/** Average with one decimal below 100, whole above. */
export function formatAverage(n: number) {
	return n < 100 ? (Math.round(n * 10) / 10).toFixed(1) : Math.round(n).toLocaleString()
}

/** Split into runs; a gap of more than 2.5 buckets breaks the line. */
export function segments(points: Point[], bucketSeconds: number): Point[][] {
	const out: Point[][] = []
	let cur: Point[] = []
	const sorted = [...points].sort((a, b) => a.t - b.t)
	for (const p of sorted) {
		const prev = cur[cur.length - 1]
		if (prev && p.t - prev.t > 2.5 * bucketSeconds) {
			out.push(cur)
			cur = []
		}
		cur.push(p)
	}
	if (cur.length) out.push(cur)
	return out
}

/** ~4 whole-number ticks on 1/2/5×10ⁿ steps from 0. */
export function yTicks(max: number): number[] {
	const top = Math.max(1, max)
	let step: number | undefined
	for (let mag = 1; step === undefined; mag *= 10) {
		step = [1, 2, 5].map((m) => m * mag).find((c) => top / c <= 4)
	}
	const ticks: number[] = []
	for (let v = 0; v < top + step; v += step) {
		ticks.push(v)
		if (v >= top) break
	}
	return ticks
}

const HOUR_STEPS = [1, 2, 3, 4, 6, 12]
const DAY_STEPS = [1, 2, 3, 7, 14, 28]

/**
 * X ticks (epoch seconds) on local clock boundaries: hours for windows ≤ 2 days, otherwise local
 * midnights counted back from the newest; the smallest step leaving ≥ 72 px per label.
 */
export function xTicks(
	from: number,
	to: number,
	widthPx: number
): { ticks: number[]; unit: 'hour' | 'day' } {
	const span = Math.max(1, to - from)
	const maxLabels = Math.max(1, Math.floor(widthPx / 72))
	if (span <= 2 * 86400) {
		for (const step of HOUR_STEPS) {
			const ticks = hourTicks(from, to, step)
			if (ticks.length <= maxLabels || step === 12) return { ticks, unit: 'hour' }
		}
	}
	const midnights: number[] = []
	const d = new Date(to * 1000)
	d.setHours(0, 0, 0, 0)
	while (d.getTime() / 1000 >= from) {
		midnights.push(d.getTime() / 1000)
		d.setDate(d.getDate() - 1)
	}
	for (const step of DAY_STEPS) {
		const ticks = midnights.filter((_, i) => i % step === 0).reverse()
		if (ticks.length <= maxLabels || step === 28) return { ticks, unit: 'day' }
	}
	return { ticks: [], unit: 'day' }
}

function hourTicks(from: number, to: number, step: number) {
	const ticks: number[] = []
	const d = new Date(from * 1000)
	d.setMinutes(0, 0, 0)
	if (d.getTime() / 1000 < from) d.setHours(d.getHours() + 1)
	while (d.getTime() / 1000 <= to) {
		if (d.getHours() % step === 0) ticks.push(d.getTime() / 1000)
		d.setHours(d.getHours() + 1)
	}
	return ticks
}

/** Table labels: 5-minute buckets as local date/time; hours as "start – end"; days as the UTC date. */
export function bucketLabel(t: number, bucketSeconds: number) {
	const d = new Date(t * 1000)
	if (bucketSeconds >= 86400) {
		return `${d.toISOString().slice(0, 10)} (UTC)`
	}
	if (bucketSeconds <= 300) {
		return d.toLocaleString(undefined, {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
		})
	}
	const end = new Date((t + bucketSeconds) * 1000)
	const day = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
	const hm = (x: Date) => x.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
	return `${day} ${hm(d)} – ${hm(end)}`
}
