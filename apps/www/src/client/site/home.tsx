import {
	Activity,
	ChevronLeft,
	ChevronRight,
	DoorOpen,
	Download,
	Flame,
	GitFork,
	TrendingUp,
	Users,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { ButtonLink, ExternalButton } from '@/components/app/links'
import { Page, Section } from '@/components/app/page'
import { BLEED, FadeBackdrop } from '@/components/backdrop'
import { DiscordIcon } from '@/components/layout'
import { RoomCard, RoomCardSkeleton, RoomGrid } from '@/components/room-card'
import { Button } from '@/components/ui/button'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { compact, roomName } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { roomHref } from '@/lib/links'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

import type { LucideIcon } from 'lucide-react'
import type { RoomCardData } from '@/components/room-card'

/** One room of `GET /api/featured-rooms` (the staff picks row); the counts are optional. */
interface FeaturedRoom {
	roomId: number
	name: string
	imageName: string | null
	description?: string
	visitCount?: number
	cheerCount?: number
}

/** `GET /api/featured-rooms` → `{title, rooms}`; anything else (an HTML page, say) is no rooms. */
export function featuredRows(r: unknown): { title: string | null; rooms: FeaturedRoom[] } {
	const o = (r && typeof r === 'object' ? r : {}) as { title?: unknown; rooms?: unknown }
	const rooms = Array.isArray(o.rooms)
		? (o.rooms as FeaturedRoom[]).filter(
				(x) => !!x && typeof x.roomId === 'number' && typeof x.name === 'string'
			)
		: []
	const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim() : null
	return { title, rooms }
}

export function HomePage() {
	const { hosts } = useConfig()
	const stats = useOnlineStats()
	const shots = useSlideshow()
	const hot = useResource(
		(signal) =>
			call<{ Results?: RoomCardData[] }>(`${hosts.rooms}/rooms/hot?skip=0&take=12`, { signal }),
		[hosts.rooms]
	)
	const rooms = Array.isArray(hot.data?.Results) ? hot.data!.Results : []
	return (
		<Page className="gap-14">
			<PhotoHero shots={shots} />
			<StatRow stats={stats} />
			<HotRooms rooms={rooms.slice(0, 10)} loading={hot.loading} />
			<FeaturedRoomsCard />
			<Mosaic shots={shots} />
		</Page>
	)
}

interface OnlineStats {
	online: number
	peak: number | null
	average: number | null
}

/** `GET /api/stats/online?range=24h`, polled each minute. null = loading, 'failed' = no answer. */
function useOnlineStats(): OnlineStats | null | 'failed' {
	const [stats, setStats] = useState<OnlineStats | null | 'failed'>(null)
	useEffect(() => {
		let live = true
		const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
		const load = () =>
			call<{ online?: unknown; peak?: unknown; average?: unknown }>('/api/stats/online?range=24h')
				.then((r) => {
					if (!live) return
					const online = num(r.online)
					setStats(
						online === null ? 'failed' : { online, peak: num(r.peak), average: num(r.average) }
					)
				})
				.catch(() => live && setStats('failed'))
		void load()
		const id = window.setInterval(load, 60_000)
		return () => {
			live = false
			window.clearInterval(id)
		}
	}, [])
	return stats
}

/** One community photo as the header and the mosaic show it. */
interface Shot {
	id: number
	imageName: string
	username: string | null
	room: { id: number; name: string } | null
}

function shotsFromSlideshow(r: { Images?: unknown }): Shot[] {
	return (Array.isArray(r.Images) ? (r.Images as Array<Record<string, unknown>>) : [])
		.filter((i) => typeof i.ImageName === 'string' && typeof i.SavedImageId === 'number')
		.map((i) => ({
			id: i.SavedImageId as number,
			imageName: i.ImageName as string,
			username: typeof i.Username === 'string' ? i.Username : null,
			room:
				typeof i.RoomId === 'number' && typeof i.RoomName === 'string'
					? { id: i.RoomId, name: i.RoomName }
					: null,
		}))
}

/** Photos players took in game: the server's slideshow list (`api/images/v1/slideshow`). */
function useSlideshow(): Shot[] {
	const { hosts } = useConfig()
	const [shots, setShots] = useState<Shot[]>([])
	useEffect(() => {
		let live = true
		void call<{ Images?: unknown }>(`${hosts.api}/api/images/v1/slideshow?take=40`)
			.then(shotsFromSlideshow)
			.catch(() => [] as Shot[])
			.then((list) => live && setShots(list))
		return () => {
			live = false
		}
	}, [hosts.api])
	return shots
}

/** An outline button on the scrim: light ink on a translucent fill, in both schemes. */
const GLASS =
	'border-scrim-foreground/30 bg-scrim-foreground/10 text-scrim-foreground backdrop-blur hover:bg-scrim-foreground/20 hover:text-scrim-foreground dark:border-scrim-foreground/30 dark:bg-scrim-foreground/10 dark:hover:bg-scrim-foreground/20'

/**
 * The page's header: a recent photo somebody took in game, edge to edge, swapped for another
 * recent one at random every few seconds. What this is and the downloads sit on a dark
 * scrim over it; the credit names who took the photo and where.
 */
function PhotoHero({ shots }: { shots: Shot[] }) {
	const { hosts, links, signupEnabled } = useConfig()
	const { session } = useSession()
	const count = shots.length
	const [at, setAt] = useState(0)
	useEffect(() => {
		if (count === 0) return
		setAt(Math.floor(Math.random() * count))
		if (count < 2) return
		const id = window.setInterval(
			// any photo but the one showing
			() => setAt((i) => (i + 1 + Math.floor(Math.random() * (count - 1))) % count),
			6000
		)
		return () => window.clearInterval(id)
	}, [count])
	const shot = count > 0 ? shots[at % count]! : null
	return (
		<section
			aria-label="Welcome"
			className={cn(BLEED, 'flex min-h-128 flex-col justify-end sm:min-h-144 lg:min-h-176')}
		>
			<FadeBackdrop
				src={shot ? imageUrl(hosts.img, shot.imageName, 1024) : null}
				imageKey={shot?.id}
			>
				<span
					aria-hidden
					className="brand-mark absolute top-1/3 right-24 hidden h-64 -translate-y-1/2 text-primary opacity-20 md:block"
				/>
			</FadeBackdrop>
			<div className="mx-auto flex w-full max-w-screen-2xl flex-wrap items-end justify-between gap-6 px-4 pt-24 pb-36 sm:pb-52 md:px-8 lg:pb-64 xl:px-12">
				<div className="grid min-w-0 max-w-2xl justify-items-start gap-5">
					<h1 className="text-6xl leading-none font-extrabold tracking-tighter text-balance sm:text-7xl xl:text-8xl">
						Jump back in.
					</h1>
					<p className="max-w-md text-base opacity-85 sm:text-lg">
						Open source servers for Rec Room. Free, and running right now.
					</p>
					<div className="flex flex-wrap gap-3">
						<ButtonLink href="/download" size="lg">
							<Download /> Download
						</ButtonLink>
						{links.discordInvite ? (
							<ExternalButton
								href={links.discordInvite}
								size="lg"
								variant="outline"
								className={GLASS}
							>
								<DiscordIcon /> Join the Discord
							</ExternalButton>
						) : null}
					</div>
					{session.status === 'signedOut' && signupEnabled ? (
						<p className="text-sm opacity-85">
							New here?{' '}
							<Link
								href="/signup"
								className="font-medium text-scrim-foreground underline underline-offset-4"
							>
								Create an account on the website
							</Link>
							.
						</p>
					) : null}
				</div>
				<div className="grid justify-items-start gap-3 md:justify-items-end">
					{shot ? (
						<p className="max-w-xs truncate text-xs opacity-75">
							Photo
							{shot.username ? (
								<span>
									{' '}
									by{' '}
									<Link
										href={`/u/${encodeURIComponent(shot.username)}`}
										className="font-medium text-scrim-foreground underline-offset-4 hover:underline"
									>
										@{shot.username}
									</Link>
								</span>
							) : null}
							{shot.room ? (
								<span>
									{' '}
									in{' '}
									<Link
										href={roomHref(shot.room.id, shot.room.name)}
										className="font-medium text-scrim-foreground underline-offset-4 hover:underline"
									>
										{roomName(shot.room.name)}
									</Link>
								</span>
							) : null}
						</p>
					) : null}
				</div>
			</div>
		</section>
	)
}

/**
 * The row under the header: the last day's player numbers, each a line icon, the figure and a
 * line of what it means. A figure the server doesn't report is left out.
 */
function StatRow({ stats }: { stats: OnlineStats | null | 'failed' }) {
	if (stats === 'failed') return null
	const items: Array<[LucideIcon, number | null | undefined, string, string]> = [
		[Users, stats?.online, 'Online now', 'Players in game on the servers this minute.'],
		[TrendingUp, stats?.peak, 'Peak today', 'The busiest moment of the last 24 hours.'],
		[
			Activity,
			stats && stats.average !== null ? Math.round(stats.average) : stats?.average,
			'Average today',
			'How many are on at a typical time of day.',
		],
	]
	const shown = items.filter(([, v]) => v !== null)
	return (
		<section
			aria-label="Players"
			className="relative -mt-16 px-2 sm:-mt-24 sm:px-6 lg:-mt-28 dark:-mt-24 dark:sm:-mt-44 dark:lg:-mt-52"
		>
			<dl className="grid grid-cols-2 gap-x-6 gap-y-6 sm:gap-x-12 sm:gap-y-8 lg:grid-cols-4 lg:justify-items-center">
				{shown.map(([Icon, value, label, text]) => (
					<div key={label} className="flex flex-col items-start gap-2 sm:flex-row sm:gap-4">
						<Icon
							className="size-8 shrink-0 text-primary sm:size-12"
							strokeWidth={1.5}
							aria-hidden
						/>
						<div className="grid gap-0.5">
							<dt className="order-2 text-sm font-medium text-muted-foreground">{label}</dt>
							<dd className="order-1 font-display text-2xl leading-tight font-bold tabular-nums">
								{value === undefined ? <Skeleton className="h-7 w-16" /> : value!.toLocaleString()}
							</dd>
							<dd className="order-3 hidden text-sm text-muted-foreground sm:block">{text}</dd>
						</div>
					</div>
				))}
				<div className="flex flex-col items-start gap-2 sm:flex-row sm:gap-4">
					<GitFork
						className="size-8 shrink-0 text-primary sm:size-12"
						strokeWidth={1.5}
						aria-hidden
					/>
					<div className="grid gap-0.5">
						<dt className="font-display text-2xl leading-tight font-bold">Open source</dt>
						<dd className="text-sm font-medium text-muted-foreground">MIT licensed</dd>
						<dd className="hidden text-sm text-muted-foreground sm:block">
							Use any of the code in your own projects, or help build it{' '}
							<a
								href="https://github.com/orgs/recflare/repositories"
								target="_blank"
								rel="noopener noreferrer"
								className="font-medium text-foreground underline underline-offset-4 hover:text-primary"
							>
								on GitHub
							</a>
							.
						</dd>
					</div>
				</div>
			</dl>
		</section>
	)
}

/** The top of the hot list, as a rail of cards. */
function HotRooms({ rooms, loading }: { rooms: RoomCardData[]; loading: boolean }) {
	const { hosts } = useConfig()
	const creator = useNames(
		hosts.accounts,
		rooms.map((r) => r.CreatorAccountId)
	)
	if (!loading && rooms.length === 0) return null
	return (
		<Section
			title="Hot right now"
			description="Where people are playing."
			actions={
				<ButtonLink href="/rooms" variant="ghost" size="sm">
					<Flame /> View hot rooms
				</ButtonLink>
			}
		>
			<RoomGrid>
				{loading && rooms.length === 0
					? [0, 1, 2, 3].map((i) => (
							<li key={i}>
								<RoomCardSkeleton />
							</li>
						))
					: rooms.map((r) => (
							<li key={r.RoomId}>
								<RoomCard room={r} creator={creator(r.CreatorAccountId)} />
							</li>
						))}
			</RoomGrid>
		</Section>
	)
}

const WALL = 9

/**
 * A wall of community photos; each opens the room it was taken in. With more photos than tiles,
 * one tile at a time is swapped for a photo not on the wall, every few seconds, so the wall keeps
 * turning over (paused while the pointer is on it, or the tab is hidden).
 */
function Mosaic({ shots }: { shots: Shot[] }) {
	const { hosts } = useConfig()
	// which photo (an index into `shots`) each tile shows
	const [slots, setSlots] = useState<number[]>([])
	const [paused, setPaused] = useState(false)
	const count = shots.length
	useEffect(() => {
		setSlots(Array.from({ length: Math.min(WALL, count) }, (_, i) => i))
	}, [count])
	useEffect(() => {
		if (count <= WALL || paused) return
		const id = window.setInterval(() => {
			if (document.visibilityState !== 'visible') return
			setSlots((prev) => {
				const free = Array.from({ length: count }, (_, i) => i).filter((i) => !prev.includes(i))
				if (free.length === 0 || prev.length === 0) return prev
				const next = [...prev]
				next[Math.floor(Math.random() * next.length)] =
					free[Math.floor(Math.random() * free.length)]!
				return next
			})
		}, 3500)
		return () => window.clearInterval(id)
	}, [count, paused])
	if (count < 4) return null
	return (
		<Section title="From the community" description="Photos players took in the game.">
			<ul
				className="grid auto-rows-fr grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4"
				onMouseEnter={() => setPaused(true)}
				onMouseLeave={() => setPaused(false)}
			>
				{slots.map((at, i) => {
					const shot = shots[at]
					if (!shot) return null
					return (
						<li key={i} className={i === 0 ? 'col-span-2 row-span-2' : undefined}>
							<Link
								href={shot.room ? roomHref(shot.room.id, shot.room.name) : '/rooms'}
								className="group relative block size-full min-h-32 overflow-hidden rounded-2xl bg-muted outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
							>
								<img
									key={shot.id}
									src={imageUrl(hosts.img, shot.imageName, i === 0 ? 1024 : 512) ?? undefined}
									alt=""
									loading="lazy"
									className="absolute inset-0 size-full animate-in object-cover duration-700 fade-in motion-reduce:animate-none"
								/>
								<span className="absolute inset-x-0 bottom-0 truncate bg-linear-to-t from-scrim/90 to-transparent px-3 pt-6 pb-2 text-xs font-medium text-scrim-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
									{shot.username ? `@${shot.username}` : 'Photo'}
									{shot.room ? ` in ${roomName(shot.room.name)}` : ''}
								</span>
							</Link>
						</li>
					)
				})}
			</ul>
		</Section>
	)
}

/** How long a featured room stays up before the carousel moves on. */
const FEATURED_ADVANCE_MS = 6000

function prefersReducedMotion() {
	return (
		typeof window !== 'undefined' &&
		!!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
	)
}

/** The staff picks as a carousel: one big slide at a time, arrows and dots, auto-advancing. */
function FeaturedRoomsCard() {
	const { hosts } = useConfig()
	const res = useResource(
		(signal) => call<unknown>('/api/featured-rooms', { signal }).then(featuredRows),
		[]
	)
	const rooms = res.data?.rooms ?? []
	const track = useRef<HTMLUListElement>(null)
	const [index, setIndex] = useState(0)
	const [paused, setPaused] = useState(false)
	const count = rooms.length

	const go = useCallback(
		(i: number) => {
			const el = track.current
			if (!el || count === 0) return
			const next = ((i % count) + count) % count
			const slide = el.children[next] as HTMLElement | undefined
			if (!slide) return
			el.scrollTo({
				left: slide.offsetLeft - el.offsetLeft,
				behavior: prefersReducedMotion() ? 'auto' : 'smooth',
			})
			setIndex(next)
		},
		[count]
	)

	// auto-advance, unless the visitor is looking at it or asked for less motion
	useEffect(() => {
		if (count < 2 || paused || prefersReducedMotion()) return
		const id = window.setInterval(() => go(index + 1), FEATURED_ADVANCE_MS)
		return () => window.clearInterval(id)
	}, [count, paused, index, go])

	// a swipe or a scroll moves the dots too
	const onScroll = () => {
		const el = track.current
		if (!el) return
		let best = 0
		let bestDist = Infinity
		Array.from(el.children).forEach((c, i) => {
			const d = Math.abs((c as HTMLElement).offsetLeft - el.offsetLeft - el.scrollLeft)
			if (d < bestDist) {
				bestDist = d
				best = i
			}
		})
		if (best !== index) setIndex(best)
	}

	// decoration: a failed read or an empty row draws nothing
	if (!res.loading && count === 0) return null
	return (
		<Card
			onMouseEnter={() => setPaused(true)}
			onMouseLeave={() => setPaused(false)}
			onFocus={() => setPaused(true)}
			onBlur={() => setPaused(false)}
		>
			<CardHeader>
				<CardTitle>{res.data?.title ?? 'Featured rooms'}</CardTitle>
				<CardDescription>Picked by the staff.</CardDescription>
				{count > 1 ? (
					<CardAction className="flex gap-2">
						<Button
							variant="outline"
							size="icon"
							aria-label="Previous room"
							onClick={() => go(index - 1)}
						>
							<ChevronLeft />
						</Button>
						<Button
							variant="outline"
							size="icon"
							aria-label="Next room"
							onClick={() => go(index + 1)}
						>
							<ChevronRight />
						</Button>
					</CardAction>
				) : null}
			</CardHeader>
			<CardContent className="grid gap-4">
				{res.loading && !res.data ? (
					<div role="status" aria-label="Loading">
						<Skeleton className="aspect-video w-full rounded-2xl sm:w-3/5" />
					</div>
				) : (
					<>
						<ul
							ref={track}
							onScroll={onScroll}
							aria-roledescription="carousel"
							aria-label="Featured rooms"
							className="-mx-1 flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-smooth px-1 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
						>
							{rooms.map((r, i) => (
								<li
									key={r.roomId}
									aria-roledescription="slide"
									aria-label={`${i + 1} of ${count}`}
									className="w-5/6 shrink-0 snap-start sm:w-3/5 lg:w-1/2"
								>
									<Link
										href={roomHref(r.roomId, r.name)}
										className="group relative block aspect-video overflow-hidden rounded-2xl bg-muted text-scrim-foreground no-underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
									>
										{imageUrl(hosts.img, r.imageName, 1024) ? (
											<img
												src={imageUrl(hosts.img, r.imageName, 1024) ?? undefined}
												alt=""
												loading={i === 0 ? 'eager' : 'lazy'}
												className="absolute inset-0 size-full object-cover transition-transform duration-500 group-hover:scale-105 motion-reduce:transition-none"
											/>
										) : (
											<DoorOpen
												className="absolute inset-0 m-auto size-10 text-muted-foreground"
												aria-hidden
											/>
										)}
										<span className="absolute inset-x-0 bottom-0 grid gap-1 bg-linear-to-t from-scrim/90 via-scrim/50 to-transparent px-5 pt-16 pb-4">
											<span className="truncate font-display text-xl font-bold">
												{roomName(r.name)}
											</span>
											{r.description ? (
												<span className="line-clamp-2 text-sm opacity-85">{r.description}</span>
											) : null}
											{typeof r.visitCount === 'number' && typeof r.cheerCount === 'number' ? (
												<span className="text-xs opacity-75">
													{compact(r.visitCount)} visits, {compact(r.cheerCount)} cheers
												</span>
											) : null}
										</span>
									</Link>
								</li>
							))}
						</ul>
						{count > 1 ? (
							<div className="flex justify-center gap-1.5">
								{rooms.map((r, i) => (
									<button
										key={r.roomId}
										type="button"
										aria-label={`Show ${roomName(r.name)}`}
										aria-current={i === index ? 'true' : undefined}
										onClick={() => go(i)}
										className={cn(
											'h-1.5 rounded-full transition-all outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
											i === index
												? 'w-6 bg-primary'
												: 'w-1.5 bg-muted-foreground/40 hover:bg-muted-foreground/70'
										)}
									/>
								))}
							</div>
						) : null}
					</>
				)}
			</CardContent>
		</Card>
	)
}
