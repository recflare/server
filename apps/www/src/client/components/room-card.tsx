import { DoorOpen, Footprints, Heart, Rocket } from 'lucide-react'

import { PlayerAvatar } from '@/components/app/data'
import { ImageBox } from '@/components/media'
import { Skeleton } from '@/components/ui/skeleton'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { compact, roomName, roomTags } from '@/lib/format'
import { roomHref } from '@/lib/links'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'

import type { RoomTag } from '@/lib/format'
import type { PlayerSummary } from '@/lib/names'

export interface RoomCardData {
	RoomId: number
	Name: string
	Description?: string
	ImageName?: string
	CreatorAccountId?: number
	Tags?: RoomTag[]
	Stats?: { VisitCount?: number; CheerCount?: number }
	/** active boost units */
	BoostCount?: number
}

/**
 * A room content card: the picture on top, then `^Name`, the creator, the
 * cheer / visit counts and the room's tags; the whole card links to the room. `boosts` adds the
 * active boost count (Boosted tab). `creator` fills the creator row when resolved.
 */
export function RoomCard({
	room: r,
	boosts = false,
	creator,
}: {
	room: RoomCardData
	boosts?: boolean
	creator?: PlayerSummary
}) {
	const { hosts } = useConfig()
	// a list resolves its creators in one lookup and passes them in; a lone card looks its own up
	const lookup = useNames(creator ? '' : hosts.accounts, [creator ? null : r.CreatorAccountId])
	const by = creator ?? lookup(r.CreatorAccountId)
	const tags = roomTags(r.Tags).slice(0, 3)
	return (
		<Link
			href={roomHref(r.RoomId, r.Name)}
			className="group block rounded-2xl text-foreground no-underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
		>
			<div className="relative overflow-hidden rounded-2xl bg-muted ring-1 ring-border transition group-hover:ring-2 group-hover:ring-primary">
				<ImageBox
					src={imageUrl(hosts.img, r.ImageName || null, 1024)}
					placeholder={DoorOpen}
					className="rounded-none"
				/>
				<div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-3 bg-linear-to-t from-scrim/90 to-transparent px-3 pt-10 pb-2.5 text-xs font-medium text-scrim-foreground tabular-nums">
					<span className="flex items-center gap-3">
						<span className="inline-flex items-center gap-1" title="Visits">
							<Footprints className="size-3.5" aria-hidden /> {compact(r.Stats?.VisitCount ?? 0)}
						</span>
						<span className="inline-flex items-center gap-1" title="Cheers">
							<Heart className="size-3.5" aria-hidden /> {compact(r.Stats?.CheerCount ?? 0)}
						</span>
					</span>
					{boosts ? (
						<span
							className="inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-primary-foreground"
							title="Active boosts"
						>
							<Rocket className="size-3.5" aria-hidden /> {compact(r.BoostCount ?? 0)}
						</span>
					) : null}
				</div>
			</div>
			<div className="grid gap-1.5 px-1 pt-3">
				<span className="truncate font-display text-base font-semibold transition-colors group-hover:text-primary">
					{roomName(r.Name)}
				</span>
				<div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
					<PlayerAvatar
						src={imageUrl(hosts.img, by?.profileImage, 48)}
						name={by?.displayName || by?.username}
						className="size-5"
					/>
					<span className="max-w-[55%] shrink-0 truncate">
						{by?.username ? `@${by.username}` : `#${r.CreatorAccountId ?? '—'}`}
					</span>
					{tags.length ? (
						// Tags that don't fit fade out at the card's edge instead of spilling over the next
						// card: the row clips, and the mask's fade covers only the padding when they all fit.
						<span className="-mr-1 ml-auto flex min-w-0 flex-1 justify-start gap-1 overflow-hidden mask-r-from-[calc(100%-2rem)] pr-8 pl-2">
							{tags.map((t) => (
								<span
									key={t}
									className="shrink-0 rounded-full bg-muted px-2 py-0.5 font-medium whitespace-nowrap"
								>
									#{t}
								</span>
							))}
						</span>
					) : null}
				</div>
			</div>
		</Link>
	)
}

/** A placeholder shaped like a room card. */
export function RoomCardSkeleton() {
	return (
		<div>
			<Skeleton className="aspect-video rounded-2xl" />
			<div className="grid gap-2 px-1 pt-3">
				<Skeleton className="h-5 w-3/4" />
				<Skeleton className="h-4 w-1/2" />
			</div>
		</div>
	)
}

/** Room cards in a list. */
export function RoomGrid({ children }: { children: React.ReactNode }) {
	return (
		<ul className="grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
			{children}
		</ul>
	)
}

/** Filter by name: case-insensitive substring, `^` ignored. */
export function matchesFilter(name: string, filter: string) {
	const f = filter.trim().replace(/^\^/, '').toLowerCase()
	return !f || name.toLowerCase().includes(f)
}
