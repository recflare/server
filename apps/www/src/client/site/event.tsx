/**
 * The event page `/events/<id>`: hero picture with status chips, the header with
 * the action that fits the event's state, When / About / Who's going in the main column, the room,
 * host and details on the side, and more events below. Public routes only.
 */
import {
	CalendarDays,
	CalendarPlus,
	CalendarX,
	Clock,
	DoorOpen,
	Gamepad2,
	Link2,
	Pencil,
	Share2,
	Users,
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { CopyButton, Facts, PlayerAvatar, Tip } from '@/components/app/data'
import { EmptyState, ErrorState } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Page, Section } from '@/components/app/page'
import { StatusBadge } from '@/components/app/status'
import { BLEED, FadeBackdrop } from '@/components/backdrop'
import { BroadcastBadge, BroadcastBanner, isBroadcastEvent } from '@/components/broadcast'
import { EventCards } from '@/components/event-card'
import { ImageBox } from '@/components/media'
import { Rsvp } from '@/components/rsvp'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, plural, roomName, safeFileName, timeUntil } from '@/lib/format'
import { useDocumentTitle, useNow, useResource } from '@/lib/hooks'
import { buildIcs, downloadIcs } from '@/lib/ics'
import { accessibilityLabel } from '@/lib/labels'
import { roomHref } from '@/lib/links'
import { useNames } from '@/lib/names'
import { richParts } from '@/lib/rich-text'
import { Link, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'

import { statsLine } from './room'

import type { ReactNode } from 'react'
import type { GameEvent } from '@/components/event-card'
import type { PlayerSummary } from '@/lib/names'
import type { Room } from './rooms'

/** The base event as the page reads it. */
export interface EventDetail extends GameEvent {
	ClubId?: number | null
	/** the subroom the event opens in; null when it doesn't pin one */
	SubRoomId?: number | null
}

interface EventResponse {
	PlayerId: number
	Type: number
	CreatedAt?: string
}

export type EventState = 'upcoming' | 'live' | 'ended'

export function eventState(e: Pick<GameEvent, 'StartTime' | 'EndTime'>, now = Date.now()) {
	if (now >= Date.parse(e.EndTime)) return 'ended'
	return now >= Date.parse(e.StartTime) ? 'live' : 'upcoming'
}

/** "Sat, Oct 24 · 10:00 PM – 11:00 PM"; both dates when it ends on another day. */
export function timeRange(startIso: string, endIso: string, locale?: string) {
	const s = new Date(startIso)
	const e = new Date(endIso)
	const day = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric' })
	const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
	return s.toDateString() === e.toDateString()
		? `${day.format(s)} · ${time.format(s)} – ${time.format(e)}`
		: `${day.format(s)} · ${time.format(s)} – ${day.format(e)} · ${time.format(e)}`
}

/** "1 h 30 min", "45 min", "2 d 3 h". */
export function durationText(ms: number) {
	const m = Math.max(0, Math.round(ms / 60_000))
	if (m < 60) return `${m} min`
	const h = Math.floor(m / 60)
	if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
	return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`
}

/** "02:04:05", or "3d 02:04:05" from a day on. */
export function countdown(ms: number) {
	const s = Math.max(0, Math.floor(ms / 1000))
	const d = Math.floor(s / 86_400)
	const pad = (n: number) => String(n).padStart(2, '0')
	const hms = `${pad(Math.floor((s % 86_400) / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`
	return d ? `${d}d ${hms}` : hms
}

/** "Europe/London (GMT+1)". */
function timeZoneText() {
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
	const short = new Intl.DateTimeFormat(undefined, { timeZoneName: 'short' })
		.formatToParts(new Date())
		.find((p) => p.type === 'timeZoneName')?.value
	return short && short !== zone ? `${zone} (${short})` : zone
}

function asEvents(v: unknown): EventDetail[] {
	return Array.isArray(v)
		? (v as EventDetail[]).filter((e) => e && typeof e.PlayerEventId === 'number')
		: []
}

const playerHref = (p: PlayerSummary) => `/u/${encodeURIComponent(p.username)}`

export function EventPage({ id }: { id: number }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const me = session.status === 'signedIn' ? session.account.accountId : null
	const event = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/playerevents/v1/bulk?id=${id}`, { signal }).then(
				(r) => asEvents(r).find((e) => e.PlayerEventId === id) ?? null
			),
		[id]
	)
	const responses = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/playerevents/v1/${id}/responses`, { signal })
				.then((r) =>
					Array.isArray(r)
						? (r as EventResponse[]).filter((x) => x && typeof x.PlayerId === 'number')
						: []
				)
				.catch(() => [] as EventResponse[]),
		[id]
	)
	const e = event.data ?? null
	useDocumentTitle(e ? `${e.Name}, RecFlare` : 'RecFlare, Event')

	if (session.status === 'unknown' || event.loading || responses.loading) return <EventSkeleton />
	if (event.error)
		return (
			<ErrorState title="Couldn't load this event" error={event.error} onRetry={event.reload} />
		)
	// Public and Unlisted show to anyone with the link; any other accessibility (Private) only to its
	// creator and to players who answered it.
	const answered = (responses.data ?? []).some((r) => r.PlayerId === me)
	const byLink = e?.Accessibility === 1 || e?.Accessibility === 2
	if (!e || (!byLink && !(me !== null && (me === e.CreatorPlayerId || answered))))
		return (
			<EmptyState
				icon={CalendarX}
				title="This event doesn't exist or was removed"
				action={
					<ButtonLink href="/events" variant="outline">
						See all events
					</ButtonLink>
				}
			>
				It may have been deleted, or it isn't public.
			</EmptyState>
		)
	return <EventView event={e} responses={responses.data ?? []} onResponded={responses.reload} />
}

function EventSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-6">
			<Skeleton className="aspect-video max-h-96 w-full rounded-xl" />
			<div className="grid gap-2">
				<Skeleton className="h-8 w-72 max-w-full" />
				<Skeleton className="h-4 w-56 max-w-full" />
			</div>
			<div className="grid gap-6 lg:grid-cols-[1fr_320px]">
				<div className="grid content-start gap-6">
					<Skeleton className="h-32 rounded-xl" />
					<Skeleton className="h-48 rounded-xl" />
				</div>
				<div className="grid content-start gap-6">
					<Skeleton className="h-64 rounded-xl" />
					<Skeleton className="h-32 rounded-xl" />
				</div>
			</div>
		</div>
	)
}

function EventView({
	event: e,
	responses,
	onResponded,
}: {
	event: EventDetail
	responses: EventResponse[]
	onResponded: () => void
}) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const me = session.status === 'signedIn' ? session.account.accountId : null
	const now = useNow(1000)
	const state = eventState(e, now)
	const room = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/bulk?id=${e.RoomId}`, { signal })
				.then((r) =>
					Array.isArray(r) ? ((r as Room[]).find((x) => x?.RoomId === e.RoomId) ?? null) : null
				)
				.catch(() => null),
		[e.RoomId],
		e.RoomId > 0
	)
	const tags = useResource(
		(signal) =>
			call<{ tags?: unknown }>(
				`${hosts.api}/api/playerevents/v1/${e.PlayerEventId}?includeDetails=true`,
				{
					signal,
				}
			)
				.then((r) =>
					Array.isArray(r?.tags)
						? (r.tags as Array<{ tag?: unknown }>)
								.map((t) => (typeof t?.tag === 'string' ? t.tag : ''))
								.filter(Boolean)
						: []
				)
				.catch(() => [] as string[]),
		[e.PlayerEventId]
	)
	const names = useNames(hosts.accounts, [e.CreatorPlayerId, ...responses.map((r) => r.PlayerId)])
	const creator = names(e.CreatorPlayerId)
	const r = room.data ?? null
	const multi = !!e.IsMultiInstance || (tags.data ?? []).includes('multiinstance')
	const broadcasting = multi && state === 'live' && e.BroadcastingRoomInstanceId != null
	const isBroadcast = isBroadcastEvent(e)
	const url = `${window.location.origin}/events/${e.PlayerEventId}`
	const chip = 'bg-background/90 shadow-xs backdrop-blur-sm'
	const heroLink = 'font-semibold text-scrim-foreground underline underline-offset-4'

	return (
		<Page className="gap-10">
			<section className={cn(BLEED, 'flex min-h-128 flex-col justify-end lg:min-h-160')}>
				<FadeBackdrop
					src={imageUrl(hosts.img, e.ImageName || r?.ImageName || null, 1024)}
					imageKey={e.PlayerEventId}
				>
					<CalendarDays
						aria-hidden
						className="absolute top-1/3 right-24 hidden size-48 -translate-y-1/2 opacity-10 md:block"
					/>
				</FadeBackdrop>
				<header className="mx-auto grid w-full max-w-screen-2xl justify-items-start gap-4 px-4 pt-24 pb-44 md:px-8 lg:pb-56 xl:px-12">
					<div className="flex flex-wrap gap-2">
						{state === 'live' ? (
							<StatusBadge tone="success" pulse className={chip}>
								Live now
							</StatusBadge>
						) : state === 'upcoming' ? (
							<StatusBadge tone="info" className={chip}>
								Starts in {timeUntil(e.StartTime, now)}
							</StatusBadge>
						) : (
							<StatusBadge className={chip}>Ended</StatusBadge>
						)}
						{isBroadcast ? <BroadcastBadge label className={chip} /> : null}
						{/* a broadcast event is always multi-instance: one tag says it */}
						{multi && !isBroadcast ? (
							<StatusBadge className={chip}>Multi-instance</StatusBadge>
						) : null}
						{broadcasting ? (
							<StatusBadge tone="warning" pulse className={chip}>
								Broadcasting
							</StatusBadge>
						) : null}
					</div>
					<h1 className="max-w-full text-5xl leading-none font-extrabold tracking-tighter break-words sm:text-6xl xl:text-7xl">
						{e.Name}
					</h1>
					<p className="flex flex-wrap items-center gap-x-1.5 text-base opacity-90">
						Hosted by{' '}
						{creator ? (
							<Link href={playerHref(creator)} className={heroLink}>
								@{creator.username}
							</Link>
						) : (
							<span>#{e.CreatorPlayerId}</span>
						)}
						{e.RoomId > 0 ? (
							<span>
								in{' '}
								<Link href={roomHref(e.RoomId, r?.Name)} className={heroLink}>
									{r ? roomName(r.Name) : `Room #${e.RoomId}`}
								</Link>
							</span>
						) : null}
					</p>
					<div className="flex max-w-full flex-wrap items-center gap-2 text-foreground">
						<EventActions
							event={e}
							state={state}
							url={url}
							onResponded={onResponded}
							room={r}
							signedIn={me !== null}
							answered={me !== null && responses.some((x) => x.PlayerId === me)}
						/>
						{me !== null && me === e.CreatorPlayerId ? (
							<ButtonLink href={`/account/events/${e.PlayerEventId}`} variant="outline">
								<Pencil /> Edit event
							</ButtonLink>
						) : null}
					</div>
				</header>
			</section>
			<div className="relative -mt-36 grid gap-10 lg:-mt-48 lg:grid-cols-[minmax(0,1fr)_22rem]">
				<div className="grid min-w-0 content-start gap-6">
					{isBroadcast ? <BroadcastBanner className="max-w-none" /> : null}
					<WhenCard event={e} state={state} now={now} />
					<About text={e.Description ?? ''} tags={tags.data ?? []} />
					<WhosGoing responses={responses} names={names} />
				</div>
				<aside className="grid min-w-0 content-start gap-6">
					{r ? <RoomCard room={r} /> : null}
					<HostCard creator={creator} id={e.CreatorPlayerId} />
					<DetailsCard event={e} multi={multi} room={r} />
				</aside>
			</div>
			<MoreEvents event={e} roomName={r ? roomName(r.Name) : null} />
		</Page>
	)
}

/** The header's primary action by state, then Share. */
function EventActions({
	event: e,
	state,
	url,
	room,
	onResponded,
	signedIn,
	answered,
}: {
	event: EventDetail
	state: EventState
	url: string
	room: Room | null
	onResponded: () => void
	signedIn: boolean
	/** the signed-in player has a response row for this event (any type) */
	answered: boolean
}) {
	const { pathname, search } = useLocation()
	const copy = (done: string) =>
		navigator.clipboard
			?.writeText(url)
			.then(() => toast.success(done))
			.catch(() => toast.error("Couldn't copy the link."))
	const share = (
		<Button type="button" variant="outline" onClick={() => void copy('Link copied')}>
			<Share2 /> Share
		</Button>
	)
	const rsvp = (
		<Rsvp
			eventId={e.PlayerEventId}
			endTime={e.EndTime}
			variant="page"
			className="w-full sm:w-auto"
			onAttendeeCount={() => undefined}
			onAnswered={onResponded}
		/>
	)
	// The game lists a non-Public event only for players who answered it (api-social *Event visible
	// to a viewer*), so a live non-Public event also offers the RSVP toggle and says to use it first.
	const listed = e.Accessibility === 1
	const inGame = (
		<>
			Rec Room → Events → <span className="font-medium text-foreground">{e.Name}</span>.
		</>
	)
	if (state === 'live')
		return (
			<>
				<Popover>
					<PopoverTrigger asChild>
						<Button type="button">
							<Gamepad2 /> Join in Rec Room
						</Button>
					</PopoverTrigger>
					<PopoverContent align="end" className="grid w-72 gap-3">
						<div className="grid gap-1">
							<p className="text-sm font-semibold">Join from the game</p>
							<p className="text-sm text-muted-foreground">
								{listed || answered ? (
									<>Open {inGame}</>
								) : signedIn ? (
									<>RSVP Going or Interested here, then open {inGame}</>
								) : (
									<>
										<Link href={`/login?next=${encodeURIComponent(pathname + search)}`}>
											Sign in
										</Link>{' '}
										and RSVP here, then open {inGame}
									</>
								)}
							</p>
						</div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => void copy('Event link copied')}
						>
							<Link2 /> Copy event link
						</Button>
					</PopoverContent>
				</Popover>
				{listed ? null : rsvp}
				{share}
			</>
		)
	if (state === 'upcoming')
		return (
			<>
				{rsvp}
				<Button
					type="button"
					variant="outline"
					onClick={() =>
						downloadIcs(
							buildIcs({
								uid: `event-${e.PlayerEventId}@${window.location.host}`,
								title: e.Name,
								start: e.StartTime,
								end: e.EndTime,
								description: e.Description,
								location: room ? `Rec Room · ${roomName(room.Name)}` : 'Rec Room',
								url,
							}),
							safeFileName(e.Name) || `event-${e.PlayerEventId}`
						)
					}
				>
					<CalendarPlus /> Add to calendar
				</Button>
				{share}
			</>
		)
	return (
		<>
			{e.RoomId > 0 ? (
				<ButtonLink href={`/rooms/${e.RoomId}`} variant="outline">
					<DoorOpen /> View the room
				</ButtonLink>
			) : null}
			{share}
		</>
	)
}

function WhenCard({
	event: e,
	state,
	now,
}: {
	event: EventDetail
	state: EventState
	now: number
}) {
	const start = Date.parse(e.StartTime)
	const end = Date.parse(e.EndTime)
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<Clock className="size-4 text-muted-foreground" aria-hidden /> When
				</CardTitle>
			</CardHeader>
			<CardContent className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-center">
				<div className="grid gap-1">
					<p className="font-medium">{timeRange(e.StartTime, e.EndTime)}</p>
					<p className="text-sm text-muted-foreground">
						{durationText(end - start)} · {timeZoneText()}
					</p>
				</div>
				<div className="grid gap-0.5 rounded-lg bg-muted px-4 py-3 sm:min-w-44 sm:text-right">
					<span className="text-xs text-muted-foreground">
						{state === 'live' ? 'Ends in' : state === 'upcoming' ? 'Starts in' : 'Ended'}
					</span>
					<span className="text-2xl font-semibold tracking-tight tabular-nums" aria-live="off">
						{state === 'ended'
							? `${durationText(now - end)} ago`
							: countdown((state === 'live' ? end : start) - now)}
					</span>
				</div>
			</CardContent>
		</Card>
	)
}

/** The description with links and #tags, then the event's own tags. */
function About({ text, tags }: { text: string; tags: string[] }) {
	const parts = richParts(text)
	// tags the description already shows as chips aren't listed twice
	const inline = new Set(parts.flatMap((p) => (p.kind === 'tag' ? [p.tag] : [])))
	const rest = tags.filter((t) => !inline.has(t))
	return (
		<Section title="About">
			{text.trim() ? (
				<p className="max-w-prose text-sm break-words whitespace-pre-line md:text-base">
					{parts.map((p, i) =>
						p.kind === 'url' ? (
							<a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow ugc">
								{p.text}
							</a>
						) : p.kind === 'tag' ? (
							<TagChip key={i} tag={p.tag} />
						) : (
							<span key={i}>{p.text}</span>
						)
					)}
				</p>
			) : (
				<p className="text-sm text-muted-foreground">No description.</p>
			)}
			{rest.length ? (
				<ul aria-label="Tags" className="flex flex-wrap gap-2">
					{rest.map((t) => (
						<li key={t}>
							<TagChip tag={t} />
						</li>
					))}
				</ul>
			) : null}
		</Section>
	)
}

function TagChip({ tag }: { tag: string }) {
	return (
		<Badge asChild variant="secondary" className="align-baseline">
			<Link href={`/events?tag=${encodeURIComponent(tag)}`} className="no-underline">
				{tag === 'multiinstance' ? 'Multi-instance' : `#${tag}`}
			</Link>
		</Badge>
	)
}

const STACK = 24

function WhosGoing({
	responses,
	names,
}: {
	responses: EventResponse[]
	names: (id: number) => PlayerSummary | undefined
}) {
	const [open, setOpen] = useState(false)
	const going = responses.filter((r) => r.Type === 0)
	const interested = responses.filter((r) => r.Type === 1)
	return (
		<Section
			title="Who's going"
			description={`${plural(going.length, 'player')} going · ${interested.length} interested`}
			actions={
				responses.some((r) => r.Type === 0 || r.Type === 1) ? (
					<Button type="button" variant="ghost" size="sm" onClick={() => setOpen(true)}>
						<Users /> See everyone
					</Button>
				) : null
			}
		>
			{going.length ? (
				<ul aria-label="Going" className="flex flex-wrap items-center gap-y-2 -space-x-2">
					{going.slice(0, STACK).map((r) => (
						<li key={r.PlayerId}>
							<PersonAvatar person={names(r.PlayerId)} id={r.PlayerId} />
						</li>
					))}
					{going.length > STACK ? (
						<li>
							<button
								type="button"
								onClick={() => setOpen(true)}
								className="relative flex size-9 items-center justify-center rounded-full bg-muted text-xs font-medium ring-2 ring-background outline-none hover:bg-accent focus-visible:ring-ring/50"
							>
								+{going.length - STACK}
								<span className="sr-only"> more going</span>
							</button>
						</li>
					) : null}
				</ul>
			) : (
				<p className="text-sm text-muted-foreground">Nobody has said they&rsquo;re going yet.</p>
			)}
			{interested.length ? (
				<div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
					<ul aria-label="Interested" className="flex items-center -space-x-1.5">
						{interested.slice(0, 8).map((r) => (
							<li key={r.PlayerId}>
								<PersonAvatar person={names(r.PlayerId)} id={r.PlayerId} small />
							</li>
						))}
					</ul>
					{plural(interested.length, 'player')} interested
				</div>
			) : null}
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>Who&rsquo;s going</DialogTitle>
						<DialogDescription>
							{plural(going.length, 'player')} going · {interested.length} interested
						</DialogDescription>
					</DialogHeader>
					<div className="grid max-h-96 gap-4 overflow-y-auto">
						<PeopleList title="Going" list={going} names={names} />
						<PeopleList title="Interested" list={interested} names={names} />
					</div>
				</DialogContent>
			</Dialog>
		</Section>
	)
}

function PersonAvatar({
	person,
	id,
	small,
}: {
	person: PlayerSummary | undefined
	id: number
	small?: boolean
}) {
	const { hosts } = useConfig()
	const name = person ? person.displayName || person.username : `#${id}`
	const face = (
		<PlayerAvatar
			src={imageUrl(hosts.img, person?.profileImage ?? null, 64)}
			name={person ? name : '?'}
			className={small ? 'size-6 ring-2 ring-background' : 'size-9 ring-2 ring-background'}
		/>
	)
	return (
		<Tip content={person ? `${name} · @${person.username}` : name}>
			{person ? (
				<Link
					href={playerHref(person)}
					aria-label={name}
					className="relative block rounded-full outline-none hover:z-10 focus-visible:z-10 focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					{face}
				</Link>
			) : (
				<span className="block rounded-full">{face}</span>
			)}
		</Tip>
	)
}

function PeopleList({
	title,
	list,
	names,
}: {
	title: string
	list: EventResponse[]
	names: (id: number) => PlayerSummary | undefined
}) {
	const { hosts } = useConfig()
	if (!list.length) return null
	return (
		<section className="grid gap-2">
			<h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
			<ul className="grid gap-1">
				{list.map((r) => {
					const p = names(r.PlayerId)
					const body = (
						<>
							<PlayerAvatar
								src={imageUrl(hosts.img, p?.profileImage ?? null, 64)}
								name={p ? p.displayName || p.username : '?'}
								className="size-8"
							/>
							<span className="grid min-w-0 leading-tight">
								<span className="truncate text-sm font-medium">
									{p ? p.displayName || p.username : `#${r.PlayerId}`}
								</span>
								{p ? (
									<span className="truncate text-xs text-muted-foreground">@{p.username}</span>
								) : null}
							</span>
						</>
					)
					return (
						<li key={r.PlayerId}>
							{p ? (
								<Link
									href={playerHref(p)}
									className="flex items-center gap-3 rounded-md p-1.5 text-foreground no-underline hover:bg-accent"
								>
									{body}
								</Link>
							) : (
								<div className="flex items-center gap-3 p-1.5">{body}</div>
							)}
						</li>
					)
				})}
			</ul>
		</section>
	)
}

function RoomCard({ room: r }: { room: Room }) {
	const { hosts } = useConfig()
	return (
		<Card className="gap-0 overflow-hidden pt-0">
			<ImageBox
				src={imageUrl(hosts.img, r.ImageName || null, 512)}
				placeholder={DoorOpen}
				className="rounded-none border-b"
			/>
			<CardHeader className="pt-4">
				<CardDescription>Room</CardDescription>
				<CardTitle className="truncate">{roomName(r.Name)}</CardTitle>
				{r.Description ? (
					<p className="line-clamp-3 text-sm text-muted-foreground">{r.Description}</p>
				) : null}
				<p className="text-xs text-muted-foreground">{statsLine(r)}</p>
			</CardHeader>
			<CardFooter className="pt-4">
				<ButtonLink
					href={roomHref(r.RoomId, r.Name)}
					variant="outline"
					size="sm"
					className="w-full"
				>
					<DoorOpen /> View room
				</ButtonLink>
			</CardFooter>
		</Card>
	)
}

function HostCard({ creator, id }: { creator: PlayerSummary | undefined; id: number }) {
	const { hosts } = useConfig()
	const name = creator ? creator.displayName || creator.username : `#${id}`
	return (
		<Card>
			<CardHeader>
				<CardDescription>Host</CardDescription>
			</CardHeader>
			<CardContent className="flex items-center gap-3">
				<PlayerAvatar
					src={imageUrl(hosts.img, creator?.profileImage ?? null, 128)}
					name={creator ? name : '?'}
					className="size-12"
				/>
				<div className="grid min-w-0 flex-1 leading-tight">
					<span className="truncate font-semibold">{name}</span>
					{creator ? (
						<span className="truncate text-sm text-muted-foreground">@{creator.username}</span>
					) : null}
				</div>
			</CardContent>
			{creator ? (
				<CardFooter>
					<ButtonLink href={playerHref(creator)} variant="outline" size="sm" className="w-full">
						View profile
					</ButtonLink>
				</CardFooter>
			) : null}
		</Card>
	)
}

function DetailsCard({
	event: e,
	multi,
	room,
}: {
	event: EventDetail
	multi: boolean
	room: Room | null
}) {
	const { hosts } = useConfig()
	const clubId = typeof e.ClubId === 'number' && e.ClubId > 0 ? e.ClubId : null
	const club = useResource(
		(signal) =>
			call<{ Name?: unknown }>(`${hosts.clubs}/club/${clubId}`, { signal })
				.then((c) => (typeof c?.Name === 'string' ? c.Name : null))
				.catch(() => null),
		[clubId, hosts.clubs],
		!!clubId && !!hosts.clubs
	)
	const items: Array<[ReactNode, ReactNode]> = [
		[
			'Visibility',
			<StatusBadge key="v" tone={e.Accessibility === 1 ? 'success' : 'neutral'}>
				{accessibilityLabel(e.Accessibility ?? 1)}
			</StatusBadge>,
		],
		['Multi-instance', multi ? 'Yes' : 'No'],
	]
	const subId = typeof e.SubRoomId === 'number' ? e.SubRoomId : null
	if (subId !== null)
		items.push([
			'Subroom',
			room?.SubRooms?.find((s) => s.SubRoomId === subId)?.Name || `Subroom ${subId}`,
		])
	if (clubId)
		items.push([
			'Club',
			<Link key="c" href={`/clubs/${clubId}`}>
				{club.data ?? `Club #${clubId}`}
			</Link>,
		])
	items.push([
		'Event id',
		<span key="id" className="inline-flex items-center gap-1">
			<span className="font-mono">#{e.PlayerEventId}</span>
			<CopyButton value={String(e.PlayerEventId)} label="Copy event id" />
		</span>,
	])
	return (
		<Card>
			<CardHeader>
				<CardTitle>Details</CardTitle>
			</CardHeader>
			<CardContent>
				<Facts items={items} />
			</CardContent>
		</Card>
	)
}

/** Up to 6 other upcoming public events in this room, else the soonest anywhere. */
function MoreEvents({ event: e, roomName: room }: { event: EventDetail; roomName: string | null }) {
	const { hosts } = useConfig()
	const more = useResource(
		async (signal) => {
			const pick = (v: unknown) =>
				asEvents(v)
					.filter(
						(x) =>
							x.PlayerEventId !== e.PlayerEventId &&
							x.Accessibility === 1 &&
							Date.parse(x.EndTime) > Date.now()
					)
					.sort((a, b) => Date.parse(a.StartTime) - Date.parse(b.StartTime))
					.slice(0, 6)
			if (e.RoomId > 0) {
				const here = pick(
					await call<unknown>(`${hosts.api}/api/playerevents/v1/room/${e.RoomId}`, {
						signal,
					}).catch(() => [])
				)
				if (here.length) return { list: here, here: true }
			}
			const any = pick(
				await call<unknown>(`${hosts.api}/api/playerevents/v1?skip=0&take=20`, { signal }).catch(
					() => []
				)
			)
			return { list: any, here: false }
		},
		[e.PlayerEventId, e.RoomId]
	)
	const data = more.data
	if (!data?.list.length) return null
	const now = Date.now()
	return (
		<Section
			title={data.here && room ? `More in ${room}` : 'More events'}
			actions={
				<ButtonLink href="/events?tab=soon" variant="ghost" size="sm">
					All events
				</ButtonLink>
			}
		>
			<EventCards events={data.list} live={(x) => eventState(x, now) === 'live'} />
		</Section>
	)
}
