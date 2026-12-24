import { DoorOpen, Flame, Landmark, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { EmptyState, ErrorState } from '@/components/app/feedback'
import { Page } from '@/components/app/page'
import { BigTabs } from '@/components/app/tab-bars'
import { matchesFilter, RoomCard, RoomCardSkeleton, RoomGrid } from '@/components/room-card'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { useNearViewport } from '@/lib/hooks'
import { useNames } from '@/lib/names'
import { useLocation } from '@/lib/router'

/** The room fields the site reads (the rooms service's room object). */
export interface Room {
	RoomId: number
	Name: string
	Description?: string
	ImageName?: string
	CreatorAccountId?: number
	Accessibility?: number
	/** a player's dorm, which is theirs alone whatever its accessibility says */
	IsDorm?: boolean
	MaxPlayers?: number
	CloningAllowed?: boolean
	CreatedAt?: string
	Tags?: Array<{ Tag: string }>
	Stats?: { VisitCount?: number; CheerCount?: number; FavoriteCount?: number }
	SupportsScreens?: boolean
	SupportsWalkVR?: boolean
	SupportsTeleportVR?: boolean
	SupportsQuest2?: boolean
	SupportsMobile?: boolean
	SupportsJuniors?: boolean
	SubRooms?: SubRoom[]
	[k: string]: unknown
}

export interface SubRoom {
	SubRoomId: number
	Name?: string
	Accessibility?: number
	IsSandbox?: boolean
	MaxPlayers?: number
	DataBlob?: string
	CurrentSave?: {
		SubRoomDataSaveId: number
		DataBlob?: string
		/** the Studio build drawn with the scene; null for a maker-pen save */
		UnityAssetId?: string | null
		ReferencedUnityAssetIds?: string[] | null
		Description?: string
		CreatedAt?: string
	} | null
	StagedSubRoomDataSaveId?: number | null
}

export type RoomsTab = 'hot' | 'rros'

/** `?tab=` → Rooms tab; unknown → Hot. */
export function roomsTab(raw: string | null): RoomsTab {
	return raw === 'rros' ? raw : 'hot'
}

const PAGE = 24

export function RoomsGallery() {
	const { query } = useLocation()
	const tab = roomsTab(query.get('tab'))
	const [filter, setFilter] = useState('')
	return (
		<Page className="gap-8">
			<header className="grid gap-6 pt-2 md:pt-6">
				<div className="grid gap-2">
					<h1 className="text-5xl leading-none font-extrabold tracking-tighter sm:text-6xl">
						Rooms
					</h1>
					<p className="max-w-prose text-muted-foreground">
						Popular rooms right now, plus the Rec Room Originals.
					</p>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<BigTabs
						active={tab}
						tabs={[
							{ key: 'hot', label: 'Hot', icon: Flame, href: '/rooms' },
							{ key: 'rros', label: 'RROs', icon: Landmark, href: '/rooms?tab=rros' },
						]}
					/>
					<InputGroup className="h-10 w-full rounded-full border-transparent bg-muted/70 shadow-none sm:w-80 dark:bg-muted/70">
						<InputGroupAddon>
							<Search aria-hidden />
						</InputGroupAddon>
						<InputGroupInput
							id="room-filter"
							type="search"
							aria-label="Filters"
							placeholder="Filter by name"
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
						/>
					</InputGroup>
				</div>
			</header>
			{tab === 'hot' ? (
				<FeedRooms key="hot" feed="hot" filter={filter} empty="No rooms here yet." />
			) : (
				<OfficialRooms key="rros" filter={filter} />
			)}
		</Page>
	)
}

function Grid({ rooms, filter, boosts }: { rooms: Room[]; filter: string; boosts?: boolean }) {
	const { hosts } = useConfig()
	const creator = useNames(
		hosts.accounts,
		rooms.map((r) => r.CreatorAccountId)
	)
	const shown = rooms.filter((r) => matchesFilter(r.Name ?? '', filter))
	if (rooms.length > 0 && shown.length === 0) {
		return <EmptyState icon={DoorOpen}>No loaded rooms match that filter.</EmptyState>
	}
	return (
		<RoomGrid>
			{shown.map((r) => (
				<li key={r.RoomId}>
					<RoomCard room={r} boosts={boosts} creator={creator(r.CreatorAccountId)} />
				</li>
			))}
		</RoomGrid>
	)
}

function LoadingGrid({ n }: { n: number }) {
	return (
		<div role="status" aria-label="Loading rooms">
			<RoomGrid>
				{Array.from({ length: n }, (_, i) => (
					<li key={i}>
						<RoomCardSkeleton />
					</li>
				))}
			</RoomGrid>
		</div>
	)
}

function Retry({ onRetry }: { onRetry: () => void }) {
	return <ErrorState title="Couldn't load rooms" onRetry={onRetry} />
}

/**
 * Hot / Boosted: `GET {rooms}/rooms/<feed>?skip=&take=24`, endless scroll (paused while
 * filtering).
 */
function FeedRooms({
	feed,
	filter,
	empty,
	boosts,
}: {
	feed: 'hot' | 'boosted'
	filter: string
	empty: string
	boosts?: boolean
}) {
	const { hosts } = useConfig()
	const [rooms, setRooms] = useState<Room[]>([])
	const [done, setDone] = useState(false)
	const [loading, setLoading] = useState(false)
	const [failed, setFailed] = useState(false)
	const busy = useRef(false)
	const shown = useRef(0)
	const sentinel = useRef<HTMLDivElement>(null)

	const load = useCallback(async () => {
		if (busy.current || done) return
		busy.current = true
		setLoading(true)
		setFailed(false)
		try {
			const url = `${hosts.rooms}/rooms/${feed}?skip=${shown.current}&take=${PAGE}`
			const r = await call<{ Results?: Room[]; TotalResults?: number }>(url)
			const page = Array.isArray(r.Results) ? r.Results : []
			shown.current += page.length
			setRooms((prev) => {
				const seen = new Set(prev.map((x) => x.RoomId))
				return [...prev, ...page.filter((x) => !seen.has(x.RoomId))]
			})
			const total = typeof r.TotalResults === 'number' ? r.TotalResults : Infinity
			if (page.length < PAGE || shown.current >= total) setDone(true)
		} catch {
			setFailed(true)
		} finally {
			busy.current = false
			setLoading(false)
		}
	}, [done, hosts.rooms, feed])

	useEffect(() => {
		void load()
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])
	useNearViewport(
		sentinel,
		() => void load(),
		!done && !failed && !loading && rooms.length > 0 && filter.trim() === ''
	)

	const display = rooms

	return (
		<div className="grid gap-6">
			{display.length === 0 && done && !loading ? (
				<EmptyState icon={DoorOpen}>{empty}</EmptyState>
			) : null}
			{display.length ? <Grid rooms={display} filter={filter} boosts={boosts} /> : null}
			{loading && display.length === 0 ? <LoadingGrid n={8} /> : null}
			<div ref={sentinel} />
			{failed && display.length === 0 ? <Retry onRetry={() => void load()} /> : null}
		</div>
	)
}

/** RROs: the Coach's (account 1) rooms, most visited first. */
function OfficialRooms({ filter }: { filter: string }) {
	const { hosts } = useConfig()
	const [rooms, setRooms] = useState<Room[] | null>(null)
	const [failed, setFailed] = useState(false)
	const [tick, setTick] = useState(0)
	useEffect(() => {
		let live = true
		setFailed(false)
		setRooms(null)
		call<unknown>(`${hosts.rooms}/rooms/ownedby/1`)
			.then((r) => {
				if (!live) return
				const list = Array.isArray(r) ? (r as Room[]) : []
				setRooms([...list].sort((a, b) => (b.Stats?.VisitCount ?? 0) - (a.Stats?.VisitCount ?? 0)))
			})
			.catch(() => live && setFailed(true))
		return () => {
			live = false
		}
	}, [hosts.rooms, tick])
	if (failed) return <Retry onRetry={() => setTick((t) => t + 1)} />
	if (!rooms) return <LoadingGrid n={8} />
	if (rooms.length === 0) return <EmptyState icon={DoorOpen}>No rooms here yet.</EmptyState>
	return <Grid rooms={rooms} filter={filter} />
}
