import { CalendarDays, Camera, DoorOpen, House, UserRound, Users } from 'lucide-react'
import { useEffect, useState } from 'react'

import { PlayerAvatar } from '@/components/app/data'
import { EmptyState, ErrorState } from '@/components/app/feedback'
import { Page } from '@/components/app/page'
import { IconTabs } from '@/components/app/tab-bars'
import { BLEED, FadeBackdrop } from '@/components/backdrop'
import { StaffNotice } from '@/components/media'
import { PhotoFeedSkeleton, RecordFeed } from '@/components/photo-feed'
import { RoomCard, RoomCardSkeleton, RoomGrid } from '@/components/room-card'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDate, plural } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { findPlayer, useNames } from '@/lib/names'
import { useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'

import type { GridPhoto } from '@/components/media'
import type { ImageRecord } from '@/components/photo-feed'
import type { PlayerSummary } from '@/lib/names'
import type { Room } from './rooms'

/** Raw saved-image records → grid photos (`v4/player` uses `SavedImageId`, `v4/room` uses `Id`). */
export function toGridPhotos(list: unknown, idKey: 'SavedImageId' | 'Id'): GridPhoto[] {
	if (!Array.isArray(list)) return []
	return list
		.filter((p): p is Record<string, unknown> => !!p && typeof p === 'object')
		.map((p) => ({
			id: Number(p[idKey]),
			imageName: typeof p.ImageName === 'string' ? p.ImageName : '',
			createdAt: typeof p.CreatedAt === 'string' ? p.CreatedAt : undefined,
			cheerCount: typeof p.CheerCount === 'number' ? p.CheerCount : 0,
			accessibility: typeof p.Accessibility === 'number' ? p.Accessibility : undefined,
			locked: p.AccessibilityLocked === true,
		}))
		.filter((p) => p.imageName)
}

export function ProfilePage({ username }: { username: string }) {
	const { hosts } = useConfig()
	const player = useResource(() => findPlayer(hosts.accounts, username), [username])
	if (player.loading) return <ProfileSkeleton />
	if (player.error) {
		return (
			<ErrorState title="Couldn't load this profile" error={player.error} onRetry={player.reload} />
		)
	}
	if (!player.data) {
		return <EmptyState icon={UserRound}>{`There's no player called @${username}.`}</EmptyState>
	}
	return <Profile player={player.data} />
}

export type ProfileTab = 'photos' | 'rooms'

/** `?tab=` → the profile tab; unknown or absent → Photos. */
export function profileTab(raw: string | null): ProfileTab {
	return raw === 'rooms' ? raw : 'photos'
}

function profileTabs(username: string) {
	const base = `/u/${encodeURIComponent(username)}`
	return [
		{ key: 'photos', label: 'Photos', icon: Camera, href: base },
		{ key: 'rooms', label: 'Rooms', icon: House, href: `${base}?tab=rooms` },
	]
}

/** A placeholder shaped like the profile: banner, avatar, name lines and the tab row. */
function ProfileSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-6">
			<div>
				<Skeleton className="h-40 w-full rounded-xl sm:h-56" />
				<Skeleton className="relative -mt-12 ml-4 size-24 rounded-full border-4 border-background sm:ml-6" />
			</div>
			<div className="grid gap-2">
				<Skeleton className="h-8 w-56 max-w-full" />
				<Skeleton className="h-4 w-32" />
			</div>
			<Skeleton className="h-9 w-full" />
		</div>
	)
}

/**
 * A wide banner: the image, or a subtle tiled pattern of the RecFlare logo face on a muted background
 * (also used by the room page).
 */
export function Banner({
	src,
	className,
	alt = '',
}: {
	src: string | null
	className?: string
	alt?: string
}) {
	const [broken, setBroken] = useState(false)
	return (
		<div className={cn('relative overflow-hidden rounded-xl border bg-muted', className)}>
			{src && !broken ? (
				<img
					src={src}
					alt={alt}
					onError={() => setBroken(true)}
					className="absolute inset-0 size-full object-cover"
				/>
			) : (
				<div
					aria-hidden
					className="absolute inset-0 bg-[url(/brand/nav-logos.png)] bg-[length:51px_102px] bg-center bg-repeat opacity-10"
				/>
			)}
		</div>
	)
}

function Profile({ player: p }: { player: PlayerSummary }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const { query } = useLocation()
	const tab = profileTab(query.get('tab'))
	const name = p.displayName || p.username
	const joined = localDate(p.createdAt)
	return (
		<Page className="gap-8">
			<section className={cn(BLEED, 'flex min-h-96 flex-col justify-end lg:min-h-112')}>
				<FadeBackdrop src={imageUrl(hosts.img, p.bannerImage || null, 1024)} imageKey={p.accountId}>
					<div
						aria-hidden
						className="absolute inset-0 bg-[url(/brand/nav-logos.png)] bg-[length:51px_102px] bg-center bg-repeat opacity-10"
					/>
				</FadeBackdrop>
				<div className="mx-auto flex w-full max-w-screen-2xl flex-wrap items-end gap-x-8 gap-y-5 px-4 pt-20 pb-32 md:px-8 lg:pb-36 xl:px-12">
					<PlayerAvatar
						src={imageUrl(hosts.img, p.profileImage ?? null, 256)}
						name={name}
						className="size-32 ring-4 ring-scrim-foreground/20 sm:size-40 [&_[data-slot=avatar-fallback]]:text-4xl"
					/>
					<div className="grid min-w-0 flex-1 gap-2">
						<h1 className="text-5xl leading-none font-extrabold tracking-tighter break-words sm:text-6xl">
							{name}
						</h1>
						<p className="text-lg opacity-80">@{p.username}</p>
						<div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm opacity-90">
							{joined ? (
								<span className="inline-flex items-center gap-1.5">
									<CalendarDays className="size-4" aria-hidden /> Joined {joined}
								</span>
							) : null}
							<Subscribers accountId={p.accountId} />
						</div>
					</div>
				</div>
			</section>
			<div className="relative -mt-28 grid gap-6 lg:-mt-32">
				<Bio accountId={p.accountId} />
				<IconTabs active={tab} tabs={profileTabs(p.username)} />
			</div>
			{tab === 'photos' ? <ProfilePhotos accountId={p.accountId} /> : null}
			{tab === 'rooms' ? <ProfileRooms accountId={p.accountId} /> : null}
			{session.status === 'signedIn' && session.roles.developer ? (
				<StaffNotice href={`${hosts.admin}/players/${p.accountId}?tab=moderation`}>
					Gifts, account fixes and moderation history for @{p.username} are on the staff site.
				</StaffNotice>
			) : null}
		</Page>
	)
}

/** `GET {accounts}/account/<id>/bio`; hidden when empty or failed. */
function Bio({ accountId }: { accountId: number }) {
	const { hosts } = useConfig()
	const res = useResource(
		(signal) =>
			call<{ bio?: unknown }>(`${hosts.accounts}/account/${accountId}/bio`, { signal })
				.then((r) => (typeof r.bio === 'string' ? r.bio.trim() : ''))
				.catch(() => ''),
		[accountId]
	)
	if (!res.data) return null
	return <p className="max-w-prose text-base whitespace-pre-line md:text-lg">{res.data}</p>
}

/** `GET {clubs}/subscription/subscriberCount/<id>` (a bare integer); hidden on failure. */
function Subscribers({ accountId }: { accountId: number }) {
	const { hosts } = useConfig()
	const [count, setCount] = useState<number | null>(null)
	useEffect(() => {
		if (!hosts.clubs) return
		const ctl = new AbortController()
		fetch(`${hosts.clubs}/subscription/subscriberCount/${accountId}`, { signal: ctl.signal })
			.then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))))
			.then((t) => {
				const n = Number(t.trim())
				if (Number.isInteger(n) && n >= 0) setCount(n)
			})
			.catch(() => {})
		return () => ctl.abort()
	}, [hosts.clubs, accountId])
	if (count === null) return null
	return (
		<span className="inline-flex items-center gap-1.5">
			<Users className="size-4" aria-hidden /> {plural(count, 'subscriber')}
		</span>
	)
}

function ProfileRooms({ accountId }: { accountId: number }) {
	const { hosts } = useConfig()
	const rooms = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/ownedby/${accountId}`, { signal })
				.then((r) => (Array.isArray(r) ? (r as Room[]) : []))
				.catch(() => [] as Room[]),
		[accountId]
	)
	const list = rooms.data ?? []
	const creator = useNames(
		hosts.accounts,
		list.map((r) => r.CreatorAccountId)
	)
	if (rooms.loading)
		return (
			<div role="status" aria-label="Loading rooms">
				<RoomGrid>
					{[0, 1, 2, 3].map((i) => (
						<li key={i}>
							<RoomCardSkeleton />
						</li>
					))}
				</RoomGrid>
			</div>
		)
	if (list.length === 0) return <EmptyState icon={DoorOpen}>No public rooms.</EmptyState>
	return (
		<RoomGrid>
			{list.map((r) => (
				<li key={r.RoomId}>
					<RoomCard room={r} creator={creator(r.CreatorAccountId)} />
				</li>
			))}
		</RoomGrid>
	)
}

function ProfilePhotos({ accountId }: { accountId: number }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const { pathname, search } = useLocation()
	const signedIn = session.status === 'signedIn'
	const photos = useResource(
		(signal) =>
			// the player's feed: photos they took plus ones they're tagged in (as the previous client's profile tab);
			// with my token my own private ones are in it too
			call<unknown>(`${hosts.api}/api/images/v3/feed/player/${accountId}?skip=0&take=100`, {
				auth: signedIn || undefined,
				signal,
			})
				.then((r) => (Array.isArray(r) ? (r as ImageRecord[]) : []))
				.catch(() => [] as ImageRecord[]),
		[accountId, signedIn]
	)
	// a profile's photos fill the page as a grid of the same cards the home feed uses
	return photos.loading && !photos.data ? (
		<PhotoFeedSkeleton grid cards={3} />
	) : (
		<RecordFeed
			grid
			records={(photos.data ?? []).map((r) => ({ ...r, PlayerId: r.PlayerId ?? accountId }))}
			next={pathname + search}
			empty="No public photos."
		/>
	)
}
