import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { ButtonLink } from '@/components/app/links'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { useNearViewport, useResource } from '@/lib/hooks'
import { useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

/** The answers a player can give; 3 Pending is server-only. */
export const RSVP_ANSWERS = [
	['0', 'Going'],
	['1', 'Interested'],
	['2', "Can't go"],
] as const

export type Answer = (typeof RSVP_ANSWERS)[number][0]

interface EventResponse {
	PlayerId: number
	Type: number
}

/**
 * RSVP on an event card: Going / Interested / Can't go. The current answer is
 * read when the card comes near the screen; answering sends `POST {api}/api/playerevents/v1/respond`
 * and the card's going count follows the answer. Signed out → a sign-in link. Ended events have
 * none.
 */
export function Rsvp({
	eventId,
	endTime,
	onAttendeeCount,
	onAnswered,
	variant = 'card',
	className,
}: {
	eventId: number
	endTime: string
	onAttendeeCount: (n: number) => void
	/** after an answer was saved (the event page re-reads who's going) */
	onAnswered?: (answer: Answer) => void
	/** `page`: full-size controls for the event page's header */
	variant?: 'card' | 'page'
	className?: string
}) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const { pathname, search } = useLocation()
	const ref = useRef<HTMLDivElement>(null)
	const signedIn = session.status === 'signedIn'
	const me = signedIn ? session.account.accountId : null
	// without IntersectionObserver (tests, old browsers) the answer is read straight away
	const [near, setNear] = useState(typeof IntersectionObserver === 'undefined')
	useNearViewport(ref, () => setNear(true), signedIn && !near)
	const current = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/playerevents/v1/${eventId}/responses`, { signal }).then(
				(list) => {
					const mine = Array.isArray(list)
						? (list as EventResponse[]).find((r) => r?.PlayerId === me)
						: undefined
					return mine && mine.Type >= 0 && mine.Type <= 2 ? (String(mine.Type) as Answer) : null
				}
			),
		[eventId, me],
		signedIn && near
	)
	const [answer, setAnswer] = useState<Answer | null>(null)
	const [pending, setPending] = useState(false)
	const shown = answer ?? current.data ?? null

	if (Date.parse(endTime) <= Date.now()) return null
	if (session.status === 'signedOut') {
		if (variant === 'page')
			return (
				<ButtonLink
					href={`/login?next=${encodeURIComponent(pathname + search)}`}
					variant="outline"
					className={className}
				>
					Sign in to RSVP
				</ButtonLink>
			)
		return (
			<ButtonLink
				href={`/login?next=${encodeURIComponent(pathname + search)}`}
				variant="link"
				size="sm"
				className={cn('h-auto justify-start p-0 text-xs', className)}
			>
				Sign in to RSVP
			</ButtonLink>
		)
	}
	if (!signedIn) return null

	const respond = async (v: string) => {
		if (!v || v === shown) return // an answer can be changed, not taken back
		setPending(true)
		try {
			const r = await call<{ PlayerEvent?: { AttendeeCount?: unknown } | null }>(
				`${hosts.api}/api/playerevents/v1/respond`,
				{ auth: true, body: { json: { PlayerEventId: eventId, Type: Number(v) } } }
			)
			setAnswer(v as Answer)
			onAnswered?.(v as Answer)
			const n = r?.PlayerEvent?.AttendeeCount
			if (typeof n === 'number') onAttendeeCount(n)
			toast.success(
				v === '0' ? "You're going." : v === '1' ? 'Marked as interested.' : "Marked as can't go."
			)
		} catch (e) {
			toast.error(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	return (
		<div ref={ref} className={className}>
			<ToggleGroup
				type="single"
				variant="outline"
				size={variant === 'page' ? 'default' : 'sm'}
				value={shown ?? ''}
				onValueChange={(v) => void respond(v)}
				disabled={pending || (near && current.loading && current.data === undefined)}
				aria-label="Your answer"
				className={variant === 'page' ? 'w-full sm:w-auto' : 'w-full'}
			>
				{RSVP_ANSWERS.map(([v, label]) => (
					<ToggleGroupItem
						key={v}
						value={v}
						className={variant === 'page' ? 'flex-1 px-3' : 'flex-1 text-xs'}
						aria-label={label}
					>
						{label}
					</ToggleGroupItem>
				))}
			</ToggleGroup>
		</div>
	)
}
