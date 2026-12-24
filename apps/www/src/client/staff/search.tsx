/**
 * Player and room search. the www worker has no staff search, so these use the game
 * services' own name lookups, as RecFlare's admin page does: `{accounts}/account/search`
 * (username prefix) and `{rooms}/rooms/search/name` (room name prefix). An id goes straight to the
 * record.
 */
import { DoorOpen, SearchX, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'

import { PlayerAvatar } from '@/components/app/data'
import { ErrorState, ListSkeleton } from '@/components/app/feedback'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { roomName } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { searchPlayers } from '@/lib/names'
import { Link, navigate, qs, useLocation } from '@/lib/router'

import { Page, PageHeader, Panel, PanelBody, PanelEmpty, SearchForm } from './kit'

import type { ReactNode } from 'react'

const TAKE = 25

/** A search box whose query lives in the URL (`?q=`); `children` are filters beside it. */
export function SearchBox({
	path,
	placeholder,
	children,
	className,
}: {
	path: string
	placeholder: string
	children?: ReactNode
	className?: string
}) {
	const { query } = useLocation()
	const urlQ = query.get('q') ?? ''
	const [q, setQ] = useState(urlQ)
	useEffect(() => setQ(urlQ), [urlQ])
	return (
		<SearchForm
			value={q}
			onChange={setQ}
			placeholder={placeholder}
			className={className}
			onSubmit={() => navigate(`${path}${qs({ q: q.trim() })}`)}
		>
			{children}
		</SearchForm>
	)
}

/** One room from `{rooms}/rooms/search/name` (the public room shape). */
export interface RoomHit {
	RoomId: number
	Name: string
	ImageName?: string | null
}

/**
 * Rooms whose name starts with `query` (a leading `^` is dropped). The name search only lists
 * public rooms, so the exact name is looked up too, as staff: that one answers a private room.
 */
export function searchRoomsByName(
	rooms: string,
	query: string,
	take = TAKE,
	signal?: AbortSignal
): Promise<RoomHit[]> {
	const q = query.trim().replace(/^\^/, '')
	if (!q) return Promise.resolve([])
	const isRoom = (x: unknown): x is RoomHit => typeof (x as RoomHit | null)?.RoomId === 'number'
	const listed = call<unknown>(
		`${rooms}/rooms/search/name?query=${encodeURIComponent(q)}&take=${take}`,
		{ signal }
	).then((r) => (Array.isArray(r) ? r.filter(isRoom) : []))
	const exact = call<unknown>(`${rooms}/rooms?name=${encodeURIComponent(q)}`, {
		auth: true,
		signal,
	})
		.then((r) => (isRoom(r) ? [r] : []))
		// an extra: the list still shows without it
		.catch(() => [] as RoomHit[])
	return Promise.all([exact, listed]).then(([first, rest]) =>
		[...first, ...rest.filter((r) => r.RoomId !== first[0]?.RoomId)].slice(0, take)
	)
}

const asId = (q: string) => {
	const t = q.trim().replace(/^#/, '')
	return /^\d+$/.test(t) ? Number(t) : null
}

/** `/players`: find a player by username or id. */
export function PlayerSearchPage() {
	const { hosts } = useConfig()
	const { query } = useLocation()
	const q = (query.get('q') ?? '').trim()
	const id = asId(q)
	const res = useResource(
		(signal) => searchPlayers(hosts.accounts, q.replace(/^@/, ''), signal),
		[q, hosts.accounts],
		q !== '' && id === null
	)
	const hits = res.data ?? []
	return (
		<Page>
			<PageHeader title="Players" description="Find a player by username or account id." />
			<SearchBox path="/players" placeholder="@username or id" />
			{q === '' ? null : (
				<Panel flush title="Results">
					{id !== null ? (
						<PanelBody>
							<Link href={`/players/${id}`}>Open player #{id}</Link>
						</PanelBody>
					) : res.loading && !res.data ? (
						<PanelBody>
							<ListSkeleton />
						</PanelBody>
					) : res.error ? (
						<PanelBody>
							<ErrorState title="Couldn't search players" error={res.error} onRetry={res.reload} />
						</PanelBody>
					) : hits.length === 0 ? (
						<PanelEmpty icon={SearchX}>No player's username starts with that.</PanelEmpty>
					) : (
						<ul className="divide-y border-t">
							{hits.map((p) => (
								<li key={p.accountId} className="flex items-center gap-3 px-6 py-3">
									<PlayerAvatar
										src={imageUrl(hosts.img, p.profileImage ?? null, 64)}
										name={p.displayName || p.username}
										className="size-8"
									/>
									<span className="grid min-w-0 leading-tight">
										<Link href={`/players/${p.accountId}`} className="truncate font-medium">
											{p.displayName || p.username}
										</Link>
										<span className="truncate text-xs text-muted-foreground">
											@{p.username} <span className="font-mono">#{p.accountId}</span>
										</span>
									</span>
								</li>
							))}
						</ul>
					)}
				</Panel>
			)}
		</Page>
	)
}

/** `/rooms`: find a room by name or id. */
export function RoomSearchPage() {
	const { hosts } = useConfig()
	const { query } = useLocation()
	const q = (query.get('q') ?? '').trim()
	const id = asId(q)
	const res = useResource(
		(signal) => searchRoomsByName(hosts.rooms, q, TAKE, signal),
		[q, hosts.rooms],
		q !== '' && id === null
	)
	const hits = res.data ?? []
	return (
		<Page>
			<PageHeader title="Rooms" description="Find a room by name or id." />
			<SearchBox path="/rooms" placeholder="^RoomName or id" />
			{q === '' ? null : (
				<Panel flush title="Results">
					{id !== null ? (
						<PanelBody>
							<Link href={`/rooms/${id}`}>Open room #{id}</Link>
						</PanelBody>
					) : res.loading && !res.data ? (
						<PanelBody>
							<ListSkeleton />
						</PanelBody>
					) : res.error ? (
						<PanelBody>
							<ErrorState title="Couldn't search rooms" error={res.error} onRetry={res.reload} />
						</PanelBody>
					) : hits.length === 0 ? (
						<PanelEmpty icon={SearchX}>No room's name starts with that.</PanelEmpty>
					) : (
						<ul className="divide-y border-t">
							{hits.map((r) => (
								<li key={r.RoomId} className="flex items-center gap-3 px-6 py-3">
									<DoorOpen className="size-4 text-muted-foreground" aria-hidden />
									<Link href={`/rooms/${r.RoomId}`} className="truncate font-medium">
										{roomName(r.Name)}
									</Link>
									<span className="font-mono text-xs text-muted-foreground">#{r.RoomId}</span>
								</li>
							))}
						</ul>
					)}
				</Panel>
			)}
		</Page>
	)
}

/** Command palette hits: players and rooms by name prefix. */
export function paletteSearch(
	hosts: { accounts: string; rooms: string; img: string },
	text: string,
	signal: AbortSignal
) {
	const players = searchPlayers(hosts.accounts, text.replace(/^@/, ''), signal)
		.then((list) =>
			list.slice(0, 5).map((p) => ({
				key: `p${p.accountId}`,
				title: p.displayName || p.username,
				meta: `@${p.username}`,
				href: `/players/${p.accountId}`,
				image: imageUrl(hosts.img, p.profileImage ?? null, 64),
				icon: UserRound,
			}))
		)
		.catch(() => [])
	const rooms = searchRoomsByName(hosts.rooms, text, 5, signal)
		.then((list) =>
			list.map((r) => ({
				key: `r${r.RoomId}`,
				title: roomName(r.Name),
				meta: `#${r.RoomId}`,
				href: `/rooms/${r.RoomId}`,
				icon: DoorOpen,
			}))
		)
		.catch(() => [])
	return { players, rooms }
}
