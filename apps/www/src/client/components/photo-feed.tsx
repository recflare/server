import { Flag, Heart, ImageIcon, MessageCircle, Share2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/app/confirm'
import { PlayerAvatar, RelativeTime } from '@/components/app/data'
import { EmptyState } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { OptionSelect } from '@/components/app/option-select'
import { StatusBadge } from '@/components/app/status'
import { ImageBox, ImageDialog } from '@/components/media'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Textarea } from '@/components/ui/textarea'
import { ApiError, call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDateTime, plural, roomName } from '@/lib/format'
import { useNearViewport, useNow, useResource } from '@/lib/hooks'
import { PHOTO_REPORT_CATEGORIES } from '@/lib/labels'
import { roomHref } from '@/lib/links'
import { useNames } from '@/lib/names'
import { Link, navigate } from '@/lib/router'
import { useSession } from '@/lib/session'

export interface Person {
	accountId: number
	username: string
	displayName: string
	profileImage: string | null
}

/** One photo as the feed cards show it (the home feed's shape). */
export interface FeedPhoto {
	id: number
	imageName: string
	description: string | null
	createdAt: string
	cheerCount: number
	commentCount: number
	author: Person
	tagged: Person[]
	room: { roomId: number; name: string } | null
	/** only an owner's own list has private photos */
	accessibility?: number
}

/**
 * Cheering: only a session verified with account/me may cheer; signed out → sign in; a 401
 * clears the token (the request helper does) and goes to sign in. `next` is where sign-in returns.
 */
export function useCheers(next: string) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const signedIn = session.status === 'signedIn'
	const [cheered, setCheered] = useState<Set<number>>(new Set())
	const [delta, setDelta] = useState<Map<number, number>>(new Map())
	const [inFlight, setInFlight] = useState<Set<number>>(new Set())
	const loginHref = `/login?next=${encodeURIComponent(next)}`

	/** Which of these photos I cheered (signed in only; failure is silent). */
	const loadCheered = useCallback(
		(ids: number[]) => {
			if (!signedIn || ids.length === 0) return
			call<Array<{ SavedImageId: number; IsCheered: boolean }>>(
				`${hosts.api}/api/images/v5/cheered/bulk?id=${ids.join(',')}`,
				{ auth: true }
			)
				.then((list) => {
					if (!Array.isArray(list)) return
					setCheered((prev) => {
						const s = new Set(prev)
						for (const c of list) if (c.IsCheered) s.add(c.SavedImageId)
						return s
					})
				})
				.catch(() => {})
		},
		[hosts.api, signedIn]
	)

	const toggle = async (id: number) => {
		if (session.status === 'unknown') return
		if (!signedIn) {
			navigate(loginHref)
			return
		}
		if (inFlight.has(id)) return
		const on = !cheered.has(id)
		const apply = (state: boolean, d: number) => {
			setCheered((prev) => {
				const s = new Set(prev)
				if (state) s.add(id)
				else s.delete(id)
				return s
			})
			setDelta((prev) => new Map(prev).set(id, (prev.get(id) ?? 0) + d))
		}
		apply(on, on ? 1 : -1)
		setInFlight((s) => new Set(s).add(id))
		try {
			await call(`${hosts.api}/api/images/v1/cheer`, {
				auth: true,
				body: { json: { SavedImageId: id, Cheer: on } },
			})
		} catch (e) {
			apply(!on, on ? -1 : 1)
			if (e instanceof ApiError && e.status === 401) {
				// The token was refused: call() has already cleared it. Sign in again.
				navigate(loginHref)
				return
			}
			toast.error(`Couldn't ${on ? 'cheer' : 'un-cheer'} that photo. ${messageOf(e)}`)
		} finally {
			setInFlight((s) => {
				const n = new Set(s)
				n.delete(id)
				return n
			})
		}
	}

	return {
		isCheered: (id: number) => cheered.has(id),
		count: (id: number, base: number) => Math.max(0, base + (delta.get(id) ?? 0)),
		toggle,
		loadCheered,
	}
}

export type Cheers = ReturnType<typeof useCheers>

const REPORT_OPTIONS = PHOTO_REPORT_CATEGORIES.map(([v, l]) => [String(v), l] as const)

/**
 * Report a photo: signed-in players other than the photo's owner; signed
 * out → sign in. Sends `POST {api}/api/images/v1/<id>/report` with `{ReportCategory, Details}`,
 * the same route the game uses, so it lands in the staff review queue as a photo case.
 */
function ReportPhotoButton({ photoId, authorId }: { photoId: number; authorId: number }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const [open, setOpen] = useState(false)
	const [category, setCategory] = useState('')
	const [details, setDetails] = useState('')
	if (session.status === 'unknown') return null
	if (session.status === 'signedIn' && session.account.accountId === authorId) return null
	const start = () => {
		if (session.status !== 'signedIn') {
			navigate(`/login?next=${encodeURIComponent(window.location.pathname)}`)
			return
		}
		setCategory('')
		setDetails('')
		setOpen(true)
	}
	return (
		<>
			<Button size="sm" variant="ghost" aria-label="Report photo" onClick={start}>
				<Flag /> Report
			</Button>
			<ConfirmDialog
				open={open}
				onOpenChange={setOpen}
				title="Report this photo?"
				description="Moderators review every report. The player isn't told who reported them."
				confirmLabel="Send report"
				pendingLabel="Sending…"
				confirmVariant="default"
				confirmDisabled={category === ''}
				onConfirm={async () => {
					try {
						await call(`${hosts.api}/api/images/v1/${photoId}/report`, {
							auth: true,
							body: {
								json: { ReportCategory: Number(category), Details: details.trim() || null },
							},
						})
					} catch (e) {
						if (e instanceof ApiError && e.status === 401) {
							navigate(`/login?next=${encodeURIComponent(window.location.pathname)}`)
							return
						}
						if (e instanceof ApiError && e.status === 404) {
							toast.info('That photo is already gone.')
							setOpen(false)
							return
						}
						throw e
					}
					toast.success('Thanks. Your report was sent to the moderators.')
					setOpen(false)
				}}
			>
				<div className="grid gap-3">
					<LabeledField label="What's wrong with it?" htmlFor={`report-cat-${photoId}`}>
						<OptionSelect
							id={`report-cat-${photoId}`}
							value={category}
							onValueChange={setCategory}
							options={REPORT_OPTIONS}
							placeholder="Pick a reason"
						/>
					</LabeledField>
					<LabeledField label="Anything else? (optional)" htmlFor={`report-details-${photoId}`}>
						<Textarea
							id={`report-details-${photoId}`}
							rows={3}
							maxLength={1000}
							value={details}
							onChange={(e) => setDetails(e.target.value)}
						/>
					</LabeledField>
				</div>
			</ConfirmDialog>
		</>
	)
}

/** A feed card: author header, the photo, cheer (and share) footer, room and tagged players. */
export function PhotoCard({
	photo: p,
	cheers,
	share = false,
}: {
	photo: FeedPhoto
	cheers: Cheers
	share?: boolean
}) {
	const { hosts } = useConfig()
	const img = hosts.img
	// the relative time refreshes every minute
	useNow(60_000)
	const [open, setOpen] = useState(false)
	const profile = `/u/${encodeURIComponent(p.author.username)}`
	const cheered = cheers.isCheered(p.id)
	const original = imageUrl(img, p.imageName)
	return (
		<Card className="gap-0 overflow-hidden py-0">
			<CardHeader className="flex items-center gap-3 px-4 py-3">
				<Link href={profile} aria-label={`${p.author.displayName}'s profile`}>
					<PlayerAvatar
						src={imageUrl(img, p.author.profileImage, 128)}
						name={p.author.displayName}
					/>
				</Link>
				<div className="grid min-w-0 flex-1 text-sm leading-tight">
					<Link
						href={profile}
						className="truncate font-medium text-foreground underline-offset-4 hover:underline"
					>
						{p.author.displayName}
					</Link>
					<span className="truncate text-xs text-muted-foreground">@{p.author.username}</span>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{p.accessibility !== undefined && p.accessibility !== 1 ? (
						<StatusBadge tone="neutral">Private</StatusBadge>
					) : null}
					<RelativeTime iso={p.createdAt} className="text-xs text-muted-foreground" />
				</div>
			</CardHeader>
			<button
				type="button"
				onClick={() => setOpen(true)}
				className="block outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
				aria-label="Open photo"
			>
				<ImageBox
					src={imageUrl(img, p.imageName, 1024)}
					placeholder={ImageIcon}
					className="rounded-none"
				/>
			</button>
			<CardContent className="grid gap-3 px-4 py-3">
				<div className="flex flex-wrap items-center gap-2">
					<Button
						size="sm"
						variant="outline"
						className={cn(
							cheered &&
								'border-primary/40 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary'
						)}
						aria-pressed={cheered}
						onClick={() => void cheers.toggle(p.id)}
						aria-label={cheered ? 'Remove cheer' : 'Cheer'}
					>
						<Heart className={cn(cheered && 'fill-current')} />{' '}
						{cheers.count(p.id, p.cheerCount).toLocaleString()}
					</Button>
					{p.commentCount > 0 ? (
						<Badge variant="secondary">
							<MessageCircle /> {plural(p.commentCount, 'comment')}
						</Badge>
					) : null}
					{share && original ? (
						<Button
							size="sm"
							variant="ghost"
							className="ml-auto"
							aria-label="Copy photo link"
							onClick={() =>
								navigator.clipboard?.writeText(original).then(
									() => toast.success('Photo link copied.'),
									() => toast.error("Couldn't copy the link.")
								)
							}
						>
							<Share2 /> Share
						</Button>
					) : null}
					<span className={cn(!(share && original) && 'ml-auto')}>
						<ReportPhotoButton photoId={p.id} authorId={p.author.accountId} />
					</span>
				</div>
				{p.description ? <p className="text-sm md:text-base">{p.description}</p> : null}
				{p.room ? (
					<p className="text-sm text-muted-foreground">
						in <Link href={roomHref(p.room.roomId, p.room.name)}>{roomName(p.room.name)}</Link>
					</p>
				) : null}
				{p.tagged.length ? (
					<div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
						In this photo:
						{p.tagged.map((t) => (
							<Link
								key={t.accountId}
								href={`/u/${encodeURIComponent(t.username)}`}
								className="inline-flex items-center gap-1.5 rounded-md border p-1 pr-2 text-foreground transition-colors outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50"
							>
								<PlayerAvatar
									src={imageUrl(img, t.profileImage, 64)}
									name={t.displayName}
									className="size-6"
								/>
								@{t.username}
							</Link>
						))}
					</div>
				) : null}
			</CardContent>
			<ImageDialog
				imageName={p.imageName}
				open={open}
				onOpenChange={setOpen}
				caption={
					<>
						{p.author.displayName} (@{p.author.username})
						{p.room ? ` in ${roomName(p.room.name)}` : ''} · {localDateTime(p.createdAt)}
					</>
				}
			/>
		</Card>
	)
}

/** A placeholder shaped like a photo feed card. */
export function PhotoCardSkeleton() {
	return (
		<div className="overflow-hidden rounded-xl border bg-card shadow-xs">
			<div className="flex items-center gap-3 px-4 py-3">
				<Skeleton className="size-9 rounded-full" />
				<div className="grid flex-1 gap-1.5">
					<Skeleton className="h-4 w-32" />
					<Skeleton className="h-3 w-20" />
				</div>
			</div>
			<Skeleton className="aspect-video rounded-none" />
			<div className="px-4 py-3">
				<Skeleton className="h-8 w-16" />
			</div>
		</div>
	)
}

/** A grid of cards across the page, instead of one reading column. */
const FEED_GRID = 'grid items-start gap-6 sm:grid-cols-2 xl:grid-cols-3'

/** Photo feed placeholders while the first page loads. */
export function PhotoFeedSkeleton({ cards = 2, grid = false }: { cards?: number; grid?: boolean }) {
	return (
		<div role="status" aria-label="Loading" className={grid ? FEED_GRID : 'grid gap-6'}>
			{Array.from({ length: cards }, (_, i) => (
				<PhotoCardSkeleton key={i} />
			))}
		</div>
	)
}

/** A saved-image record as the photo APIs answer (raw record or ImagesPlayer projection). */
export interface ImageRecord {
	Id?: number
	SavedImageId?: number
	ImageName?: string
	Description?: string | null
	CreatedAt?: string
	CheerCount?: number
	CommentCount?: number
	Accessibility?: number
	PlayerId?: number
	RoomId?: number | null
	TaggedPlayerIds?: number[]
}

const PAGE = 12

/**
 * Room names a photo card may show, from a `rooms/bulk` answer: only public (`Accessibility` 1),
 * non-dorm rooms. A private, unlisted or dorm room, or one missing from the answer, gets no room
 * line.
 */
export function publicRoomNames(list: unknown): Map<number, string> {
	const out = new Map<number, string>()
	if (!Array.isArray(list)) return out
	for (const r of list as Array<Record<string, unknown>>) {
		if (!r || typeof r.RoomId !== 'number' || typeof r.Name !== 'string') continue
		if (r.Accessibility === 1 && r.IsDorm !== true) out.set(r.RoomId, r.Name)
	}
	return out
}

/** The card's room: only a room `publicRoomNames` kept; anything else (or still loading) → none. */
function publicRoom(roomId: number | null | undefined, names: Map<number, string> | undefined) {
	const name = roomId ? names?.get(roomId) : undefined
	return roomId && name !== undefined ? { roomId, name } : null
}

/**
 * Photo records as feed cards (the profile and room pages): names via the bulk lookup, room names via
 * `rooms/bulk`, 12 at a time with endless scroll, share button, cheers.
 */
export function RecordFeed({
	records,
	next,
	empty,
	grid = false,
}: {
	records: ImageRecord[]
	next: string
	empty: string
	/** lay the cards out as a grid across the page (a profile) rather than one column (a feed) */
	grid?: boolean
}) {
	const { hosts } = useConfig()
	const cheers = useCheers(next)
	const [shown, setShown] = useState(PAGE)
	const sentinel = useRef<HTMLDivElement>(null)
	const valid = useMemo(
		() =>
			records.filter(
				(r) => typeof (r.SavedImageId ?? r.Id) === 'number' && typeof r.ImageName === 'string'
			),
		[records]
	)
	const page = valid.slice(0, shown)
	const ids = page.flatMap((r) => [r.PlayerId, ...(r.TaggedPlayerIds ?? [])])
	const names = useNames(hosts.accounts, ids)
	const roomIds = [...new Set(page.map((r) => r.RoomId).filter((n): n is number => !!n))]
	const roomKey = roomIds.sort((a, b) => a - b).join(',')
	const rooms = useResource(
		(signal) =>
			roomKey
				? call<unknown>(`${hosts.rooms}/rooms/bulk?id=${roomKey}`, { signal })
						.then(publicRoomNames)
						.catch(() => new Map<number, string>())
				: Promise.resolve(new Map<number, string>()),
		[roomKey]
	)
	const { loadCheered } = cheers
	const pageKey = page.map((r) => r.SavedImageId ?? r.Id).join(',')
	useEffect(() => {
		if (pageKey) loadCheered(pageKey.split(',').map(Number))
	}, [pageKey, loadCheered])
	useNearViewport(sentinel, () => setShown((n) => n + PAGE), shown < valid.length)

	if (valid.length === 0) return <EmptyState icon={ImageIcon}>{empty}</EmptyState>
	const person = (id: number | undefined): Person => {
		const p = id ? names(id) : undefined
		return {
			accountId: id ?? 0,
			username: p?.username ?? `${id ?? '?'}`,
			displayName: p?.displayName || p?.username || `#${id ?? '?'}`,
			profileImage: p?.profileImage ?? null,
		}
	}
	const feed: FeedPhoto[] = page.map((r) => ({
		id: (r.SavedImageId ?? r.Id)!,
		imageName: r.ImageName!,
		description: r.Description ?? null,
		createdAt: r.CreatedAt ?? '',
		cheerCount: r.CheerCount ?? 0,
		commentCount: r.CommentCount ?? 0,
		author: person(r.PlayerId),
		tagged: (r.TaggedPlayerIds ?? []).filter((t) => t !== r.PlayerId).map((t) => person(t)),
		room: publicRoom(r.RoomId, rooms.data),
		accessibility: r.Accessibility,
	}))
	return (
		<div className={grid ? FEED_GRID : 'grid gap-6'}>
			{feed.map((p) => (
				<PhotoCard key={p.id} photo={p} cheers={cheers} share />
			))}
			<div ref={sentinel} className="col-span-full" />
			{shown < valid.length ? <PhotoCardSkeleton /> : null}
		</div>
	)
}
