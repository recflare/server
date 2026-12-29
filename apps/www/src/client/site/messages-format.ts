/**
 * The pure parts of the Messages view: how times read in the conversation list and the thread, and
 * how a thread's messages fold into date separators, system notices and per-sender groups.
 */
import { parseDate } from '@/lib/format'

/** Consecutive messages from one sender further apart than this start a new group. */
export const GROUP_GAP_MS = 5 * 60_000

const DAY_MS = 86_400_000

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

/** Whole calendar days from `d` to `now` in the viewer's time zone: 0 today, 1 yesterday. */
function daysAgo(d: Date, now: number) {
	return Math.round((startOfDay(new Date(now)) - startOfDay(d)) / DAY_MS)
}

/** "Dec 14", or "Dec 14, 2025" for another year. */
function shortDate(d: Date, now: number) {
	const sameYear = d.getFullYear() === new Date(now).getFullYear()
	return d.toLocaleDateString(undefined, {
		month: 'short',
		day: 'numeric',
		...(sameYear ? {} : { year: 'numeric' }),
	})
}

/** "10:29 PM": the time of day, for under a group of messages. */
export function clockTime(iso: unknown) {
	const d = parseDate(iso)
	return d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''
}

/** The conversation list's time: the time today, the weekday this week, else the date. */
export function listTime(iso: unknown, now = Date.now()) {
	const d = parseDate(iso)
	if (!d) return ''
	const ago = daysAgo(d, now)
	if (ago <= 0) return clockTime(iso)
	if (ago < 7) return d.toLocaleDateString(undefined, { weekday: 'short' })
	return shortDate(d, now)
}

/** A date separator: "Today", "Yesterday", else "Dec 14". */
export function dayLabel(iso: unknown, now = Date.now()) {
	const d = parseDate(iso)
	if (!d) return ''
	const ago = daysAgo(d, now)
	if (ago <= 0) return 'Today'
	if (ago === 1) return 'Yesterday'
	return shortDate(d, now)
}

/** One local calendar day, for telling where a separator belongs. */
export function dayKey(iso: unknown) {
	const d = parseDate(iso)
	return d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : ''
}

interface Timed {
	chatMessageId: number
	senderPlayerId: number
	timeSent: string
}

export type ThreadRow<M extends Timed> =
	| { kind: 'day'; key: string; label: string }
	| { kind: 'notice'; key: string; message: M }
	| { kind: 'group'; key: string; senderId: number; mine: boolean; messages: M[] }

/**
 * `messages` oldest first, as rows: a separator whenever the day changes, a notice for each system
 * message, and runs of one sender's messages (broken by a day change, a notice or a long pause)
 * as one group.
 */
export function groupMessages<M extends Timed>(
	messages: M[],
	{
		me,
		systemSender,
		now = Date.now(),
		gapMs = GROUP_GAP_MS,
	}: { me: number; systemSender: number; now?: number; gapMs?: number }
): Array<ThreadRow<M>> {
	const rows: Array<ThreadRow<M>> = []
	let day = ''
	let open: (ThreadRow<M> & { kind: 'group' }) | null = null
	let lastAt = 0
	for (const m of messages) {
		const key = dayKey(m.timeSent)
		if (key !== day) {
			day = key
			open = null
			const label = dayLabel(m.timeSent, now)
			if (label) rows.push({ kind: 'day', key: `day-${key}`, label })
		}
		if (m.senderPlayerId === systemSender) {
			open = null
			rows.push({ kind: 'notice', key: `m-${m.chatMessageId}`, message: m })
			continue
		}
		const at = parseDate(m.timeSent)?.getTime() ?? 0
		if (open && open.senderId === m.senderPlayerId && at - lastAt <= gapMs) {
			open.messages.push(m)
		} else {
			open = {
				kind: 'group',
				key: `m-${m.chatMessageId}`,
				senderId: m.senderPlayerId,
				mine: m.senderPlayerId === me,
				messages: [m],
			}
			rows.push(open)
		}
		lastAt = at
	}
	return rows
}
