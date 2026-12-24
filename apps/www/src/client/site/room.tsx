import {
	ArrowLeft,
	CalendarDays,
	Camera,
	DoorOpen,
	Download,
	Eye,
	Footprints,
	Heart,
	ImageUp,
	Pencil,
	RotateCcw,
	Star,
	Upload,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmButton } from '@/components/app/confirm'
import { Facts, PlayerAvatar } from '@/components/app/data'
import { Callout, EmptyState, ErrorState, ErrorText, SuccessText } from '@/components/app/feedback'
import { CheckRow, LabeledField } from '@/components/app/fields'
import { Page, PageHeader, Section } from '@/components/app/page'
import { StatusBadge } from '@/components/app/status'
import { IconTabs } from '@/components/app/tab-bars'
import { BLEED, FadeBackdrop } from '@/components/backdrop'
import { EventCards, EventCardSkeleton, EventGrid } from '@/components/event-card'
import { ImageBox, StaffNotice } from '@/components/media'
import { PhotoFeedSkeleton, RecordFeed } from '@/components/photo-feed'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { call, messageOf } from '@/lib/api'
import { isJpegOrPng } from '@/lib/badge'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDate, localDateTime, plural, roomName } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { accessibilityLabel } from '@/lib/labels'
import { roomHref } from '@/lib/links'
import { useNames } from '@/lib/names'
import { Link, useLocation } from '@/lib/router'
import { downgradeScene, sha256Base64 } from '@/lib/scene'
import { useSession } from '@/lib/session'

import type { FormEvent, ReactNode } from 'react'
import type { GameEvent } from '@/components/event-card'
import type { ImageRecord } from '@/components/photo-feed'
import type { Room, SubRoom } from './rooms'

/** A room's visibility: Public positive, everything else neutral. */
export function VisibilityBadge({ value }: { value: unknown }) {
	return (
		<StatusBadge tone={value === 1 ? 'success' : 'neutral'}>
			{accessibilityLabel(value)}
		</StatusBadge>
	)
}

export function statsLine(r: Room) {
	const s = r.Stats ?? {}
	return [
		plural(s.VisitCount ?? 0, 'visit'),
		plural(s.FavoriteCount ?? 0, 'favourite'),
		plural(s.CheerCount ?? 0, 'cheer'),
	].join(' · ')
}

export function asRoom(v: unknown): Room | null {
	if (!v || typeof v !== 'object' || typeof (v as Room).RoomId !== 'number') return null
	return v as Room
}

export function RoomPage({ id, name }: { id: number; name?: string }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const signedIn = session.status === 'signedIn'
	const isStaff = session.status === 'signedIn' && session.roles.staff
	const { query } = useLocation()
	const view = query.get('view')
	// Staff send their token: the name lookup answers a private room only to people allowed to see it.
	const room = useResource(
		(signal) =>
			call(
				name
					? `${hosts.rooms}/rooms?name=${encodeURIComponent(name)}`
					: `${hosts.rooms}/rooms?id=${id}`,
				{ auth: isStaff || undefined, signal }
			).then(asRoom),
		[id, name, isStaff],
		session.status !== 'unknown'
	)
	const owned = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/ownedby/me`, { auth: true, signal })
				.then((r) => (Array.isArray(r) ? (r as Room[]) : []))
				.catch(() => [] as Room[]),
		[id, name, signedIn],
		signedIn
	)

	const waiting = room.loading || (room.data === undefined && !room.error)
	if (session.status === 'unknown' || waiting || (signedIn && owned.loading))
		return <RoomSkeleton />
	// The public lookup doesn't return a private or unpublished room, but the owner's own list does:
	// match it by id, or by name for a `/rooms/<name>` link, so an owner can always open their room.
	const mine = signedIn
		? (owned.data ?? []).find((x) =>
				name
					? cleanRoomName(x.Name ?? '').toLowerCase() === cleanRoomName(name).toLowerCase()
					: x.RoomId === id
			)
		: undefined
	if (room.error && !mine)
		return <ErrorState title="Couldn't load this room" error={room.error} onRetry={room.reload} />
	const r = room.data ?? mine ?? null
	const isOwner = !!r && signedIn && (owned.data ?? []).some((x) => x.RoomId === r.RoomId)
	// An owner sees the editor; `?view=public` shows them the page everyone else gets.
	if (r && isOwner && view !== 'public') return <OwnerView initial={r} onSaved={room.set} />
	// Staff act on any room from the same editor; `rooms` checks the role on every write and logs it.
	if (r && isStaff && !isOwner && view === 'edit')
		return <OwnerView initial={r} onSaved={room.set} asStaff />
	// A dorm can be Unlisted, which opens other rooms to anyone with the link: not a dorm. The
	// owner's list leaves dorms out, so its creator is matched here.
	const isMyDorm =
		r?.IsDorm === true &&
		session.status === 'signedIn' &&
		r.CreatorAccountId === session.account.accountId
	const open = r?.IsDorm !== true && (r?.Accessibility === 1 || r?.Accessibility === 2)
	if (r && (isOwner || isStaff || isMyDorm || open)) {
		return (
			<PublicView
				room={r}
				staff={
					isOwner ? (
						<Card className="border-dashed">
							<CardHeader>
								<CardTitle className="text-sm">Your room</CardTitle>
								<CardDescription>This is the page everyone else sees.</CardDescription>
							</CardHeader>
							<CardContent>
								<Button asChild size="sm" variant="outline">
									<Link href={roomHref(r.RoomId, r.Name)}>
										<Pencil aria-hidden /> Edit room
									</Link>
								</Button>
							</CardContent>
						</Card>
					) : isStaff ? (
						<div className="grid gap-6">
							<Card className="border-dashed">
								<CardHeader>
									<CardTitle className="text-sm">Edit this room</CardTitle>
									<CardDescription>Subrooms, save downloads, picture and settings.</CardDescription>
								</CardHeader>
								<CardContent>
									<Button asChild size="sm" variant="outline">
										<Link href={`${roomHref(r.RoomId, r.Name)}?view=edit`}>
											<Pencil aria-hidden /> Edit room
										</Link>
									</Button>
								</CardContent>
							</Card>
							<StaffNotice href={`${hosts.admin}/rooms/${r.RoomId}`}>
								Token gifts, featuring and deletion are on the staff site.
							</StaffNotice>
							{/* A moderation rename: the rooms worker allows staff on any room. */}
							<StaffRoomRename room={r} onSaved={room.set} />
						</div>
					) : null
				}
			/>
		)
	}
	return <EmptyState icon={DoorOpen}>This room is private or doesn't exist.</EmptyState>
}

/** A placeholder shaped like the room page. */
function RoomSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-6">
			<Skeleton className="aspect-video max-h-96 w-full rounded-xl" />
			<div className="grid gap-2">
				<Skeleton className="h-8 w-64 max-w-full" />
				<Skeleton className="h-4 w-40" />
			</div>
			<div className="grid gap-6 lg:grid-cols-[1fr_320px]">
				<Skeleton className="h-64 rounded-xl" />
				<Skeleton className="h-48 rounded-xl" />
			</div>
		</div>
	)
}

/** The room's PageHeader: `^Name`, visibility, "by <creator>" and the stats line. */
function RoomHeader({ room: r, back }: { room: Room; back?: ReactNode }) {
	const { hosts } = useConfig()
	const name = useNames(hosts.accounts, [r.CreatorAccountId])
	const creator = name(r.CreatorAccountId)
	const s = r.Stats ?? {}
	return (
		<PageHeader
			back={back}
			title={roomName(r.Name)}
			badges={<VisibilityBadge value={r.Accessibility} />}
			description={
				creator ? (
					<>
						by{' '}
						<Link href={`/u/${encodeURIComponent(creator.username)}`}>
							{creator.displayName || creator.username}
						</Link>
					</>
				) : null
			}
			meta={
				<>
					<span className="inline-flex items-center gap-1.5">
						<Footprints className="size-4" aria-hidden /> {plural(s.VisitCount ?? 0, 'visit')}
					</span>
					<RoomInteractions room={r} />
				</>
			}
		/>
	)
}

/** The room's description (player long-form text), or a muted note when there is none. */
function Description({ text, empty }: { text: string | undefined; empty: string }) {
	return (
		<p
			className={cn(
				'max-w-prose text-sm whitespace-pre-line md:text-base',
				!text && 'text-muted-foreground'
			)}
		>
			{text || empty}
		</p>
	)
}

export type RoomTab = 'photos' | 'events'

/** `?tab=` → room page tab; unknown → Photos. */
export function roomTab(raw: string | null): RoomTab {
	return raw === 'events' ? 'events' : 'photos'
}

function PublicView({ room: r, staff }: { room: Room; staff: ReactNode }) {
	const { hosts } = useConfig()
	const { query, pathname, search } = useLocation()
	const tab = roomTab(query.get('tab'))
	const tags = (r.Tags ?? []).map((t) => `#${t.Tag}`)
	const base = roomHref(r.RoomId, r.Name)
	const name = useNames(hosts.accounts, [r.CreatorAccountId])
	const creator = name(r.CreatorAccountId)
	const s = r.Stats ?? {}
	return (
		<Page className="gap-10">
			<section className={cn(BLEED, 'flex min-h-128 flex-col justify-end lg:min-h-160')}>
				<FadeBackdrop src={imageUrl(hosts.img, r.ImageName || null, 1024)} imageKey={r.RoomId}>
					<DoorOpen
						aria-hidden
						className="absolute top-1/3 right-24 hidden size-48 -translate-y-1/2 opacity-10 md:block"
					/>
				</FadeBackdrop>
				<div className="mx-auto grid w-full max-w-screen-2xl justify-items-start gap-4 px-4 pt-24 pb-44 md:px-8 lg:pb-56 xl:px-12">
					<VisibilityBadge value={r.Accessibility} />
					<h1 className="max-w-full text-5xl leading-none font-extrabold tracking-tighter break-words sm:text-6xl xl:text-7xl">
						{roomName(r.Name)}
					</h1>
					{creator ? (
						<Link
							href={`/u/${encodeURIComponent(creator.username)}`}
							className="inline-flex items-center gap-2 rounded-full bg-scrim/60 py-1 pr-3 pl-1 text-sm font-medium text-scrim-foreground no-underline backdrop-blur hover:bg-scrim/80"
						>
							<PlayerAvatar
								src={imageUrl(hosts.img, creator.profileImage, 48)}
								name={creator.displayName || creator.username}
								className="size-6"
							/>
							by {creator.displayName || creator.username}
						</Link>
					) : null}
					<div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm tabular-nums opacity-90">
						<span className="inline-flex items-center gap-1.5">
							<Footprints className="size-4" aria-hidden /> {plural(s.VisitCount ?? 0, 'visit')}
						</span>
						<RoomInteractions room={r} onScrim />
					</div>
				</div>
			</section>
			<div className="relative -mt-36 grid gap-10 lg:-mt-48 lg:grid-cols-[minmax(0,1fr)_22rem]">
				<div className="grid min-w-0 content-start gap-6">
					<Description text={r.Description} empty="No description." />
					{tags.length ? (
						<ul className="flex flex-wrap gap-2">
							{tags.map((t) => (
								<li key={t} className="rounded-full bg-muted px-3 py-1 text-sm font-medium">
									{t}
								</li>
							))}
						</ul>
					) : null}
					<IconTabs
						active={tab}
						tabs={[
							{ key: 'photos', label: 'Photos', icon: Camera, href: base },
							{ key: 'events', label: 'Events', icon: CalendarDays, href: `${base}?tab=events` },
						]}
					/>
					{tab === 'photos' ? <RoomPhotos roomId={r.RoomId} next={pathname + search} /> : null}
					{tab === 'events' ? <RoomEvents roomId={r.RoomId} /> : null}
				</div>
				<aside className="grid min-w-0 content-start gap-6">
					<Card>
						<CardHeader>
							<CardTitle>About this room</CardTitle>
						</CardHeader>
						<CardContent>
							<Facts
								items={[
									['Max players', r.MaxPlayers ?? '—'],
									['Cloning', r.CloningAllowed ? 'Anyone may clone it' : 'Not allowed'],
									['Tags', tags.length ? tags.join(' ') : 'None'],
									['Created', localDate(r.CreatedAt, ', ')],
								]}
							/>
						</CardContent>
					</Card>
					{staff}
				</aside>
			</div>
		</Page>
	)
}

/** `GET {api}/api/images/v4/room/<id>?filter=1` as feed cards. */
function RoomPhotos({ roomId, next }: { roomId: number; next: string }) {
	const { hosts } = useConfig()
	const photos = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/images/v4/room/${roomId}?filter=1`, { signal })
				.then((list) => (Array.isArray(list) ? (list as ImageRecord[]) : []))
				.catch(() => [] as ImageRecord[]),
		[roomId]
	)
	if (photos.loading && !photos.data) return <PhotoFeedSkeleton />
	return (
		<RecordFeed
			records={photos.data ?? []}
			next={next}
			empty="Nobody has taken a photo here yet."
		/>
	)
}

/**
 * `GET {api}/api/playerevents/v1/room/<id>`: upcoming events in this room, Public only (the
 * feed also returns the signed-in player's own and answered non-Public events).
 */
function RoomEvents({ roomId }: { roomId: number }) {
	const { hosts } = useConfig()
	const res = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/playerevents/v1/room/${roomId}`, { signal })
				.then((list) =>
					Array.isArray(list)
						? (list as GameEvent[]).filter(
								(e) => e && typeof e.PlayerEventId === 'number' && e.Accessibility === 1
							)
						: []
				)
				.catch(() => [] as GameEvent[]),
		[roomId]
	)
	if (res.loading)
		return (
			<div role="status" aria-label="Loading events">
				<EventGrid narrow>
					{[0, 1].map((i) => (
						<li key={i}>
							<EventCardSkeleton />
						</li>
					))}
				</EventGrid>
			</div>
		)
	const list = res.data ?? []
	if (list.length === 0)
		return <EmptyState icon={CalendarDays}>No upcoming events in this room.</EmptyState>
	const now = Date.now()
	return (
		<EventCards
			narrow
			events={list}
			live={(e) => Date.parse(e.StartTime) <= now && now <= Date.parse(e.EndTime)}
		/>
	)
}

const PLATFORMS: Array<[keyof Room, string]> = [
	['SupportsScreens', 'Screens'],
	['SupportsWalkVR', 'VR walk'],
	['SupportsTeleportVR', 'VR teleport'],
	['SupportsQuest2', 'Quest 2'],
	['SupportsMobile', 'Mobile'],
	['SupportsJuniors', 'Juniors'],
]

/**
 * The room editor: the owner's, or with `asStaff` a staff member's on someone else's room.
 * `onSaved` hands each saved change back to the page, so the public view shows it too.
 */
function OwnerView({
	initial,
	onSaved,
	asStaff = false,
}: {
	initial: Room
	onSaved: (r: Room) => void
	asStaff?: boolean
}) {
	const { hosts } = useConfig()
	const [room, setLocal] = useState(initial)
	// The newest copy, for a save that finishes after another one changed the room.
	const latest = useRef(initial)
	const setRoom = (next: Room) => {
		latest.current = next
		setLocal(next)
		onSaved(next)
	}
	const [imageName, setImageName] = useState(initial.ImageName || null)
	const [uploading, setUploading] = useState(false)
	const [imgError, setImgError] = useState<string | null>(null)
	const [imgOk, setImgOk] = useState<string | null>(null)
	const picker = useRef<HTMLInputElement>(null)

	const onPick = async (file: File | undefined) => {
		if (picker.current) picker.current.value = ''
		if (!file) return
		setImgError(null)
		setImgOk(null)
		if (!isJpegOrPng(file)) {
			setImgError('Pick a JPEG or PNG picture.')
			return
		}
		setUploading(true)
		try {
			const fd = new FormData()
			fd.append('FileType', '3')
			fd.append('File', file)
			const up = await call<{ filename?: unknown }>(`${hosts.storage}/upload`, {
				auth: true,
				body: { multipart: fd },
			})
			if (typeof up.filename !== 'string' || !up.filename)
				throw new Error("The upload didn't return a file name.")
			const res = await call<{ Success?: unknown; Error?: unknown }>(
				`${hosts.rooms}/rooms/${room.RoomId}/image`,
				{
					method: 'PUT',
					auth: true,
					body: { form: { imageName: up.filename } },
				}
			)
			if (res.Success !== true)
				throw new Error(
					typeof res.Error === 'string' && res.Error ? res.Error : 'The picture was refused.'
				)
			setImageName(up.filename)
			setRoom({ ...latest.current, ImageName: up.filename })
			setImgOk('New picture saved. It is live in game now.')
		} catch (e) {
			setImgError(messageOf(e))
		} finally {
			setUploading(false)
		}
	}

	const plays = PLATFORMS.filter(([k]) => room[k] === true).map(([, l]) => l)
	const subrooms = room.SubRooms ?? []
	return (
		<Page>
			<RoomHeader
				room={room}
				back={
					<div className="flex flex-wrap items-center gap-x-5 gap-y-2">
						{asStaff ? null : (
							<Link
								href="/account/rooms"
								className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
							>
								<ArrowLeft className="size-4" aria-hidden /> My rooms
							</Link>
						)}
						<Link
							href={`${roomHref(room.RoomId, room.Name)}${asStaff ? '' : '?view=public'}`}
							className="inline-flex w-fit items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
						>
							<Eye className="size-4" aria-hidden /> View room page
						</Link>
					</div>
				}
			/>
			{asStaff ? (
				<Callout variant="warning" title="This isn't your room">
					You can edit it because you're staff. Changes go live and are on the audit log.
				</Callout>
			) : null}
			<div className="grid gap-6 lg:grid-cols-[1fr_320px]">
				<div className="grid min-w-0 content-start gap-6">
					<Description text={room.Description} empty="No description set." />
					<Section
						title="Subrooms"
						description="Each subroom has its own accessibility and its own saves."
					>
						{subrooms.length === 0 ? (
							<EmptyState icon={DoorOpen}>This room has no subrooms.</EmptyState>
						) : null}
						{subrooms.map((s) => (
							<SubroomBlock key={s.SubRoomId} room={room} sub={s} onRoom={setRoom} />
						))}
					</Section>
				</div>
				<aside className="grid min-w-0 content-start gap-6">
					<div className="grid gap-2">
						<button
							type="button"
							onClick={() => picker.current?.click()}
							disabled={uploading}
							className="group relative rounded-xl outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
							aria-label="Change the room's picture"
						>
							<ImageBox
								src={imageUrl(hosts.img, imageName, 512)}
								ratio="4/3"
								placeholder={DoorOpen}
								className="rounded-xl border"
							/>
							<span
								className="absolute inset-0 flex items-center justify-center gap-2 rounded-xl bg-background/80 text-sm font-medium text-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 data-[busy=true]:opacity-100"
								data-busy={uploading}
							>
								{uploading ? <Spinner aria-hidden /> : <ImageUp className="size-4" aria-hidden />}{' '}
								{uploading ? 'Uploading…' : 'Change picture'}
							</span>
						</button>
						<input
							ref={picker}
							type="file"
							accept="image/jpeg,image/png"
							className="hidden"
							onChange={(e) => void onPick(e.target.files?.[0])}
						/>
						<ErrorText>{imgError}</ErrorText>
						<SuccessText>{imgOk}</SuccessText>
					</div>
					<RoomNameForm key={room.RoomId} room={room} onRoom={setRoom} />
					<Card>
						<CardHeader>
							<CardTitle>Settings</CardTitle>
							<CardDescription>These are changed in game.</CardDescription>
						</CardHeader>
						<CardContent>
							<Facts
								items={[
									[
										'Room id',
										<span key="id" className="font-mono text-xs">
											{room.RoomId}
										</span>,
									],
									['Visibility', accessibilityLabel(room.Accessibility)],
									['Max players', room.MaxPlayers ?? '—'],
									['Cloning', room.CloningAllowed ? 'Anyone may clone it' : 'Not allowed'],
									['Plays on', plays.length ? plays.join(', ') : 'No platform is enabled'],
									['Tags', (room.Tags ?? []).map((t) => t.Tag).join(', ') || 'None'],
									['Created', localDate(room.CreatedAt, ', ')],
								]}
							/>
						</CardContent>
					</Card>
					<AnticheatCard room={room} onRoom={setRoom} />
					<ClearInstancesCard room={room} />
				</aside>
			</div>
		</Page>
	)
}

/** The caller's cheer and favourite on a room: `rooms`' `InteractionDto`. */
export interface RoomInteraction {
	Cheered: boolean
	Favorited: boolean
}

export function asInteraction(v: unknown): RoomInteraction | null {
	if (!v || typeof v !== 'object') return null
	const o = v as Record<string, unknown>
	if (typeof o.Cheered !== 'boolean' || typeof o.Favorited !== 'boolean') return null
	return { Cheered: o.Cheered, Favorited: o.Favorited }
}

type InteractionKind = 'cheer' | 'favorite'

/**
 * The room's favourite and cheer counts (ported from RecFlare). Signed in, each is a button that
 * favourites or cheers the room as the game does: `GET {rooms}/rooms/<id>/interactionby/me` reads
 * my state, `PUT …/interactionby/me/<kind>` sets one (it toggles, so it's only sent when the flag
 * is clear) and `DELETE` clears it. Both answer the resulting flags, not the room's totals, so a
 * count moves by one when its flag changed. Signed out they're plain counts.
 */
function RoomInteractions({ room, onScrim = false }: { room: Room; onScrim?: boolean }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const signedIn = session.status === 'signedIn'
	const [delta, setDelta] = useState({ cheer: 0, favorite: 0 })
	const [pending, setPending] = useState<InteractionKind | null>(null)
	const mine = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/${room.RoomId}/interactionby/me`, { auth: true, signal })
				.then(asInteraction)
				.catch(() => null),
		[room.RoomId],
		signedIn
	)
	const state = signedIn ? (mine.data ?? null) : null
	const s = room.Stats ?? {}
	const favorites = Math.max(0, (s.FavoriteCount ?? 0) + delta.favorite)
	const cheers = Math.max(0, (s.CheerCount ?? 0) + delta.cheer)

	const toggle = async (kind: InteractionKind) => {
		if (!state || pending) return
		const field = kind === 'cheer' ? 'Cheered' : 'Favorited'
		const was = state[field]
		setPending(kind)
		try {
			const next = asInteraction(
				await call<unknown>(`${hosts.rooms}/rooms/${room.RoomId}/interactionby/me/${kind}`, {
					method: was ? 'DELETE' : 'PUT',
					auth: true,
				})
			)
			if (!next) throw new Error("The server didn't say what changed.")
			mine.set(next)
			if (next[field] !== was) setDelta((d) => ({ ...d, [kind]: d[kind] + (next[field] ? 1 : -1) }))
		} catch (e) {
			const what = kind === 'cheer' ? 'cheer' : 'favourite'
			toast.error(`Couldn't ${was ? `remove your ${what}` : what} this room. ${messageOf(e)}`)
		} finally {
			setPending(null)
		}
	}

	const favoriteLabel = plural(favorites, 'favourite')
	const cheerLabel = plural(cheers, 'cheer')
	if (!state)
		return (
			<>
				<span className="inline-flex items-center gap-1.5">
					<Star className="size-4" aria-hidden /> {favoriteLabel}
				</span>
				<span className="inline-flex items-center gap-1.5">
					<Heart className="size-4" aria-hidden /> {cheerLabel}
				</span>
			</>
		)
	const button = cn(
		'-mx-2 inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60',
		onScrim ? 'hover:bg-scrim/50' : 'hover:bg-muted'
	)
	return (
		<>
			<button
				type="button"
				className={button}
				aria-pressed={state.Favorited}
				title={state.Favorited ? 'Remove from favourites' : 'Favourite this room'}
				disabled={pending !== null}
				onClick={() => void toggle('favorite')}
			>
				<Star className={cn('size-4', state.Favorited && 'fill-current')} aria-hidden />{' '}
				{favoriteLabel}
			</button>
			<button
				type="button"
				className={button}
				aria-pressed={state.Cheered}
				title={state.Cheered ? 'Remove cheer' : 'Cheer this room'}
				disabled={pending !== null}
				onClick={() => void toggle('cheer')}
			>
				<Heart className={cn('size-4', state.Cheered && 'fill-current')} aria-hidden /> {cheerLabel}
			</button>
		</>
	)
}

/**
 * The room's anticheat switch (ported from RecFlare): `PUT {rooms}/rooms/<id>/anticheat` with form
 * `enabled`, for the owner or a co-owner. Answers `{success, error, value}` with the stored room;
 * only the flag is taken from it, since it lacks the live counters the page shows.
 */
function AnticheatCard({ room, onRoom }: { room: Room; onRoom: (r: Room) => void }) {
	const { hosts } = useConfig()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const on = room.hasAnticheat === true

	const change = async (enabled: boolean) => {
		if (pending || enabled === on) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			const res = await call<{ success?: unknown; error?: unknown; value?: unknown }>(
				`${hosts.rooms}/rooms/${room.RoomId}/anticheat`,
				{ method: 'PUT', auth: true, body: { form: { enabled: String(enabled) } } }
			)
			if (res.success !== true || !res.value || typeof res.value !== 'object')
				throw new Error(
					typeof res.error === 'string' && res.error
						? res.error
						: "The room's anticheat setting couldn't be changed."
				)
			const now = (res.value as { hasAnticheat?: unknown }).hasAnticheat === true
			onRoom({ ...room, hasAnticheat: now })
			setDone(now ? 'Anticheat is on.' : 'Anticheat is off.')
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>Anticheat</CardTitle>
			</CardHeader>
			<CardContent className="grid gap-3">
				<div className="flex items-center justify-between gap-6">
					<label htmlFor={`anticheat-${room.RoomId}`} className="text-sm font-medium">
						Anticheat in this room
					</label>
					<Switch
						id={`anticheat-${room.RoomId}`}
						checked={on}
						disabled={pending}
						onCheckedChange={(v) => void change(v)}
					/>
				</div>
				<ErrorText>{error}</ErrorText>
				<SuccessText>{done}</SuccessText>
			</CardContent>
		</Card>
	)
}

/**
 * Clear the room's live instances (ported from RecFlare): `POST {match}/room/<id>/instances/clear`,
 * which lets the room's managers and staff through. Everyone inside is matchmade into a fresh
 * instance: the fix for a room whose sessions are stuck. Hidden on a server without a match host.
 */
function ClearInstancesCard({ room }: { room: Room }) {
	const match = useConfig().hosts.match || null
	const [done, setDone] = useState<string | null>(null)
	if (!match) return null
	const name = roomName(room.Name)
	return (
		<Card>
			<CardHeader>
				<CardTitle>Instances</CardTitle>
				<CardDescription>
					Ends every running copy and moves players into a fresh one. Use it when the room is stuck.
				</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-3">
				<div>
					<ConfirmButton
						label={
							<>
								<RotateCcw /> Clear instances
							</>
						}
						title={`Clear the instances of ${name}?`}
						description="Everyone in the room is moved into a fresh instance."
						confirmLabel="Clear instances"
						pendingLabel="Clearing…"
						onConfirm={async () => {
							setDone(null)
							const res = await call<{ deleted?: unknown; players?: unknown }>(
								`${match}/room/${room.RoomId}/instances/clear`,
								{ method: 'POST', auth: true }
							)
							setDone(clearedMessage(name, res))
						}}
					/>
				</div>
				<SuccessText>{done}</SuccessText>
			</CardContent>
		</Card>
	)
}

/** What a clear did, from `{deleted: number[], players: {playerId, roomInstanceId?}[]}`. */
export function clearedMessage(name: string, res: { deleted?: unknown; players?: unknown }) {
	const n = Array.isArray(res.deleted) ? res.deleted.length : 0
	const players = Array.isArray(res.players)
		? (res.players as Array<{ roomInstanceId?: unknown }>)
		: []
	const moved = players.filter((p) => p && p.roomInstanceId !== undefined).length
	const refused = players.length - moved
	return [
		n === 0 ? `${name} had no instances.` : `Cleared ${plural(n, 'instance')} of ${name}.`,
		moved > 0 ? `Moved ${plural(moved, 'player')} into a fresh instance.` : null,
		refused > 0 ? `${plural(refused, 'player')} couldn't be moved.` : null,
	]
		.filter(Boolean)
		.join(' ')
}

/** The room's name without the game's leading caret and stray spaces, as the rename sends it. */
export function cleanRoomName(raw: string): string {
	return raw.trim().replace(/^\^/, '').trim()
}

/** Rename the room (ported from RecFlare): through the same permission and moderation checks as the game. */
function RoomNameForm({ room, onRoom }: { room: Room; onRoom: (room: Room) => void }) {
	const { hosts } = useConfig()
	const [name, setName] = useState(room.Name ?? '')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const next = cleanRoomName(name)

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending) return
		setError(null)
		setDone(null)
		if (!next) return setError('Enter a room name.')
		setPending(true)
		try {
			const res = await call<{ Success?: unknown; Error?: unknown }>(
				`${hosts.rooms}/rooms/${room.RoomId}/name`,
				{ method: 'PUT', auth: true, body: { form: { name: next } } }
			)
			if (res.Success !== true)
				throw new Error(
					typeof res.Error === 'string' && res.Error ? res.Error : 'That name was refused.'
				)
			onRoom({ ...room, Name: next })
			setName(next)
			setDone('Room name saved.')
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>Name</CardTitle>
				<CardDescription>The name players use to find this room.</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={(e) => void submit(e)} className="grid gap-3">
					<LabeledField label="Room name" htmlFor="room-name">
						<Input
							id="room-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							disabled={pending}
							required
						/>
					</LabeledField>
					<ErrorText>{error}</ErrorText>
					<SuccessText>{done}</SuccessText>
					<div>
						<Button
							type="submit"
							disabled={pending || !next || next === cleanRoomName(room.Name ?? '')}
						>
							{pending ? <Spinner aria-hidden /> : null}
							{pending ? 'Saving…' : 'Save name'}
						</Button>
					</div>
				</form>
			</CardContent>
		</Card>
	)
}

/** The rename card for staff on someone else's room. It keeps its own copy so its note outlives the save. */
function StaffRoomRename({ room, onSaved }: { room: Room; onSaved: (r: Room) => void }) {
	const [current, setCurrent] = useState(room)
	return (
		<RoomNameForm
			room={current}
			onRoom={(next) => {
				setCurrent(next)
				onSaved(next)
			}}
		/>
	)
}

function SubroomBlock({
	room,
	sub,
	onRoom,
}: {
	room: Room
	sub: SubRoom
	onRoom: (r: Room) => void
}) {
	const { hosts } = useConfig()
	const subName = sub.Name || `Subroom ${sub.SubRoomId}`
	const save = sub.CurrentSave ?? null
	const downloads: Array<{ label: string; blobKey: string }> = []
	if (save?.DataBlob) downloads.push({ label: 'Save DataBlob', blobKey: save.DataBlob })
	if (sub.DataBlob) downloads.push({ label: 'Subroom DataBlob', blobKey: sub.DataBlob })
	return (
		<Card>
			<CardHeader>
				<CardTitle className="flex flex-wrap items-center gap-2">
					{subName} <VisibilityBadge value={sub.Accessibility} />
					{sub.IsSandbox ? <Badge variant="outline">Sandbox</Badge> : null}
				</CardTitle>
				<CardDescription>
					<span className="font-mono text-xs">#{sub.SubRoomId}</span> · up to{' '}
					{sub.MaxPlayers ?? '?'} players
				</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-4">
				{save ? (
					<p className="text-sm">
						Published save #{save.SubRoomDataSaveId}, saved{' '}
						{localDateTime(save.CreatedAt, 'at an unknown time')}
						{save.Description ? <>, “{save.Description}”</> : null}
					</p>
				) : (
					<Callout variant="warning" title="Never published">
						Players who load this subroom get an empty scene.
					</Callout>
				)}
				{sub.StagedSubRoomDataSaveId !== null && sub.StagedSubRoomDataSaveId !== undefined ? (
					<Callout variant="info">
						A newer save is staged and waiting to be published in game.
					</Callout>
				) : null}
				{downloads.length ? (
					<div className="grid gap-2">
						<h3 className="text-sm font-medium">Downloads</h3>
						{downloads.map((d) => (
							<BlobDownload
								key={d.label}
								label={d.label}
								blobKey={d.blobKey}
								href={`${hosts.cdn}/room/${d.blobKey}`}
							/>
						))}
					</div>
				) : null}
				<Separator />
				<ReplaceSceneForm room={room} sub={sub} onRoom={onRoom} />
			</CardContent>
		</Card>
	)
}

/**
 * A plain link, not a fetch: the CDN host can be the bucket's own domain, which sends no CORS
 * header, so this page can't read the bytes to save them itself. The browser ignores `download`
 * on another origin for the same reason, so the file saves under its key's last segment. The
 * blobs are served as binary, so the link downloads instead of opening.
 */
function BlobDownload({ label, blobKey, href }: { label: string; blobKey: string; href: string }) {
	return (
		<div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted/50 px-3 py-2 text-sm">
			<span className="font-medium">{label}</span>
			<code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
				{blobKey}
			</code>
			<Button asChild size="sm" variant="outline">
				<a href={href} download>
					<Download /> Download
				</a>
			</Button>
		</div>
	)
}

export function sceneExtension(name: string): '.room' | '.binpb' | null {
	const n = name.toLowerCase()
	if (n.endsWith('.binpb')) return '.binpb'
	if (n.endsWith('.room')) return '.room'
	return null
}

/** The Studio build a save is drawn with, as `POST …/data` takes it. */
interface StudioBuild {
	UnityAssetId?: string
	ReferencedUnityAssetIds?: string[]
}

/**
 * The Studio build of the save a new one builds on (the staged save when there is one, else the
 * published one). `rooms` carries nothing forward by itself: a save sent without it loses its
 * build. Read fresh, since the room may have been saved in game after this page opened.
 */
async function currentStudioBuild(
	rooms: string,
	roomId: number,
	subRoomId: number
): Promise<StudioBuild> {
	const room = await call<unknown>(`${rooms}/rooms?id=${roomId}`, { auth: true }).then(asRoom)
	const sub = room?.SubRooms?.find((s) => s.SubRoomId === subRoomId)
	if (!sub) throw new Error("Couldn't read this subroom's current save. Nothing was changed.")
	const staged = sub.StagedSubRoomDataSaveId
	const save =
		staged === null || staged === undefined
			? sub.CurrentSave
			: await call<NonNullable<SubRoom['CurrentSave']>>(
					`${rooms}/rooms/${roomId}/subrooms/${subRoomId}/saves/${staged}`,
					{ auth: true }
				)
	return {
		UnityAssetId: save?.UnityAssetId || undefined,
		ReferencedUnityAssetIds: save?.ReferencedUnityAssetIds ?? undefined,
	}
}

function ReplaceSceneForm({
	room,
	sub,
	onRoom,
}: {
	room: Room
	sub: SubRoom
	onRoom: (r: Room) => void
}) {
	const { hosts } = useConfig()
	const [file, setFile] = useState<File | null>(null)
	const [comment, setComment] = useState('')
	const [publish, setPublish] = useState(true)
	const [downgrade, setDowngrade] = useState(false)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const input = useRef<HTMLInputElement>(null)

	const pick = (f: File | undefined) => {
		setError(null)
		setDone(null)
		if (!f) {
			setFile(null)
			return
		}
		const ext = sceneExtension(f.name)
		if (!ext) {
			if (input.current) input.current.value = ''
			setFile(null)
			setError('Pick a .room or .binpb scene file.')
			return
		}
		setFile(f)
		setDowngrade(ext === '.binpb')
	}

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (!file || pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			let bytes: Uint8Array = new Uint8Array(await file.arrayBuffer())
			let converted = false
			if (downgrade) {
				const out = downgradeScene(bytes)
				bytes = out.bytes
				converted = true
			}
			const build = await currentStudioBuild(hosts.rooms, room.RoomId, sub.SubRoomId)
			const fd = new FormData()
			fd.append('FileType', '1')
			fd.append('File', new Blob([bytes as BlobPart]), file.name)
			const [up, hash] = await Promise.all([
				call<{ filename?: unknown }>(`${hosts.storage}/upload`, {
					auth: true,
					body: { multipart: fd },
				}),
				sha256Base64(bytes),
			])
			if (typeof up.filename !== 'string' || !up.filename)
				throw new Error("The upload didn't return a file name.")
			const res = await call<{ success?: unknown; error?: unknown; value?: { room?: unknown } }>(
				`${hosts.rooms}/rooms/${room.RoomId}/subrooms/${sub.SubRoomId}/data`,
				{
					auth: true,
					body: {
						json: {
							SubRoomData: { Filename: up.filename, Hash: hash },
							...build,
							Description: comment.trim(),
							AutoPublish: publish,
						},
					},
				}
			)
			if (res.success !== true)
				throw new Error(
					typeof res.error === 'string' && res.error ? res.error : 'The scene was refused.'
				)
			const next = asRoom(res.value?.room)
			if (!next) throw new Error("The server didn't send the updated room back.")
			onRoom(next)
			setFile(null)
			setComment('')
			setPublish(true)
			setDowngrade(false)
			if (input.current) input.current.value = ''
			setDone(
				`${publish ? 'The new scene is live now.' : 'The new scene is staged, publish it in game.'}${converted ? ' It was converted for compatibility.' : ''}`
			)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<form onSubmit={submit} className="grid gap-4">
			<div className="flex items-center gap-2">
				<h3 className="text-base font-semibold">Replace scene data</h3>
				<StatusBadge tone="warning">Beta</StatusBadge>
			</div>
			<Callout variant="warning" title="Download and keep the current save first">
				The server doesn't check this file. Scene data from a newer client build may not load, and
				converting it removes its circuits.
			</Callout>
			<LabeledField label="Scene file (.room or .binpb)" htmlFor={`scene-${sub.SubRoomId}`}>
				<Input
					ref={input}
					id={`scene-${sub.SubRoomId}`}
					type="file"
					accept=".room,.binpb"
					onChange={(e) => pick(e.target.files?.[0])}
				/>
			</LabeledField>
			<LabeledField label="Save comment (optional)" htmlFor={`comment-${sub.SubRoomId}`}>
				<Input
					id={`comment-${sub.SubRoomId}`}
					maxLength={200}
					value={comment}
					onChange={(e) => setComment(e.target.value)}
				/>
			</LabeledField>
			<CheckRow label="Publish it straight away" checked={publish} onCheckedChange={setPublish} />
			<CheckRow
				label="Downgrade for compatibility"
				hint="On for .binpb files, off for .room. Removes circuits."
				checked={downgrade}
				onCheckedChange={setDowngrade}
				disabled={!file}
			/>
			<ErrorText>{error}</ErrorText>
			<SuccessText>{done}</SuccessText>
			<div>
				<Button type="submit" disabled={!file || pending}>
					{pending ? <Spinner aria-hidden /> : <Upload />} {pending ? 'Uploading…' : 'Upload scene'}
				</Button>
			</div>
		</form>
	)
}
