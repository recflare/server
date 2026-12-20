import { CalendarDays, Clock, Users } from 'lucide-react'
import { useState } from 'react'

import { StatusBadge } from '@/components/app/status'
import { BroadcastBadge, isBroadcastEvent } from '@/components/broadcast'
import { ImageBox } from '@/components/media'
import { Rsvp } from '@/components/rsvp'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { localDateTime, plural, roomName, timeUntil } from '@/lib/format'
import { useNow, useResource } from '@/lib/hooks'
import { eventHref, roomHref } from '@/lib/links'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'
import { cn } from '@/lib/utils'

import type { BroadcastFields } from '@/components/broadcast'

/** A player event as the game's api answers (record or base projection). */
export interface GameEvent extends BroadcastFields {
	PlayerEventId: number
	CreatorPlayerId: number
	ImageName?: string | null
	RoomId: number
	Name: string
	Description?: string
	StartTime: string
	EndTime: string
	AttendeeCount?: number
	Accessibility?: number
}

/** Room names for these events: `GET {rooms}/rooms/bulk?id=…` (at most 100 ids). */
export function useRoomNames(roomIds: number[]) {
	const { hosts } = useConfig()
	const key = [...new Set(roomIds.filter((n) => n > 0))]
		.sort((a, b) => a - b)
		.slice(0, 100)
		.join(',')
	const res = useResource(
		(signal) =>
			key
				? call<unknown>(`${hosts.rooms}/rooms/bulk?id=${key}`, { signal })
						.then((list) =>
							Array.isArray(list)
								? new Map(
										(list as Array<{ RoomId: number; Name: string }>).map((r) => [r.RoomId, r.Name])
									)
								: new Map<number, string>()
						)
						.catch(() => new Map<number, string>())
				: Promise.resolve(new Map<number, string>()),
		[key]
	)
	return (id: number) => res.data?.get(id)
}

/**
 * An event content card: the picture on top, the name (one line) with a
 * Live badge, then muted meta lines and the RSVP toggle. The whole card opens the event page:
 * the name's link stretches over the card, and the room, the creator and the RSVP sit
 * above it as their own controls (no links nested inside a link).
 */
export function EventCard({
	event: e,
	live,
	room,
	creator,
}: {
	event: GameEvent
	live: boolean
	room: string | undefined
	creator: { username?: string } | undefined
}) {
	const { hosts } = useConfig()
	const now = useNow(60_000)
	const [going, setGoing] = useState(e.AttendeeCount ?? 0)
	const rel = live
		? `ends in ${timeUntil(e.EndTime, now)}`
		: `starts in ${timeUntil(e.StartTime, now)}`
	return (
		<article className="group relative flex h-full flex-col">
			<div className="relative overflow-hidden rounded-2xl bg-muted ring-1 ring-border transition group-hover:ring-2 group-hover:ring-primary">
				<ImageBox
					src={imageUrl(hosts.img, e.ImageName || null, 1024)}
					placeholder={CalendarDays}
					className="rounded-none"
				/>
				<div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-linear-to-t from-scrim/90 to-transparent px-3 pt-10 pb-2.5 text-xs font-medium text-scrim-foreground">
					<span className="inline-flex items-center gap-1">
						<Clock className="size-3.5" aria-hidden /> {rel}
					</span>
					<span className="inline-flex items-center gap-1 tabular-nums">
						<Users className="size-3.5" aria-hidden /> {plural(going, 'going', 'going')}
					</span>
				</div>
				{live ? (
					<StatusBadge tone="success" className="absolute top-3 left-3 bg-scrim/80 backdrop-blur">
						Live
					</StatusBadge>
				) : null}
				{isBroadcastEvent(e) ? (
					<BroadcastBadge className="absolute top-3 right-3 bg-scrim/80 text-scrim-foreground ring-0" />
				) : null}
			</div>
			<div className="grid flex-1 content-start gap-2 px-1 pt-3">
				<h3 className="min-w-0 truncate font-display text-base font-semibold">
					<Link
						href={eventHref(e.PlayerEventId, e.Name)}
						className="text-foreground no-underline outline-none after:absolute after:inset-0 after:rounded-2xl group-hover:text-primary focus-visible:after:ring-[3px] focus-visible:after:ring-ring/50"
					>
						{e.Name}
					</Link>
				</h3>
				<p className="text-xs text-muted-foreground">{localDateTime(e.StartTime, ', ')}</p>
				<p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
					<Link
						href={roomHref(e.RoomId, room)}
						className="relative z-10 font-medium underline underline-offset-4 hover:text-foreground/80"
					>
						{room ? roomName(room) : `Room #${e.RoomId}`}
					</Link>
					{creator?.username ? (
						<Link
							href={`/u/${encodeURIComponent(creator.username)}`}
							className="relative z-10 font-medium underline underline-offset-4 hover:text-foreground/80"
						>
							@{creator.username}
						</Link>
					) : (
						<span>#{e.CreatorPlayerId}</span>
					)}
				</p>
				<Rsvp
					eventId={e.PlayerEventId}
					endTime={e.EndTime}
					onAttendeeCount={setGoing}
					className="relative z-10"
				/>
			</div>
		</article>
	)
}

/** A placeholder shaped like an event card. */
export function EventCardSkeleton() {
	return (
		<div>
			<Skeleton className="aspect-video rounded-2xl" />
			<div className="grid gap-2 px-1 pt-3">
				<Skeleton className="h-5 w-2/3" />
				<Skeleton className="h-3 w-1/2" />
				<Skeleton className="h-3 w-3/4" />
			</div>
		</div>
	)
}

/**
 * The grid event cards sit in; `narrow` inside a detail page's main column.
 */
export function EventGrid({ children, narrow }: { children: React.ReactNode; narrow?: boolean }) {
	return (
		<ul
			className={cn(
				'grid gap-x-6 gap-y-10 sm:grid-cols-2',
				!narrow && 'lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5'
			)}
		>
			{children}
		</ul>
	)
}

/** Event cards with their room and creator names filled in. */
export function EventCards({
	events,
	live,
	narrow,
}: {
	events: GameEvent[]
	live: (e: GameEvent) => boolean
	narrow?: boolean
}) {
	const { hosts } = useConfig()
	const room = useRoomNames(events.map((e) => e.RoomId))
	const names = useNames(
		hosts.accounts,
		events.map((e) => e.CreatorPlayerId)
	)
	return (
		<EventGrid narrow={narrow}>
			{events.map((e) => (
				<li key={e.PlayerEventId}>
					<EventCard
						event={e}
						live={live(e)}
						room={room(e.RoomId)}
						creator={names(e.CreatorPlayerId)}
					/>
				</li>
			))}
		</EventGrid>
	)
}
