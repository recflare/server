import { CalendarDays, DoorOpen, Footprints, Search, Users } from 'lucide-react'
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'

import { PlayerAvatar } from '@/components/app/data'
import { EmptyState, ErrorState } from '@/components/app/feedback'
import { StatusBadge } from '@/components/app/status'
import { ImageBox } from '@/components/media'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Kbd } from '@/components/ui/kbd'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { compact, localDateTime, plural, roomName } from '@/lib/format'
import { roomHref } from '@/lib/links'
import { searchPlayers } from '@/lib/names'
import { navigate } from '@/lib/router'
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'
import type { GameEvent } from './event-card'

type SearchKind = 'people' | 'rooms' | 'events' | 'clubs'
export type SearchTab = 'all' | SearchKind

const TABS: Array<[SearchTab, string]> = [
	['all', 'All'],
	['people', 'People'],
	['rooms', 'Rooms'],
	['events', 'Events'],
	['clubs', 'Clubs'],
]

/** What All searches, in the order it lists them. */
const KINDS = TABS.filter((t): t is [SearchKind, string] => t[0] !== 'all')
/** How many of each kind All lists; a kind's own tab lists `TAKE`. */
const TAKE_EACH = 5
const TAKE = 10

const HINTS: Record<SearchTab, string> = {
	all: 'Search players, rooms, events and clubs.',
	people: 'Search players by username.',
	events: 'Search public events by name or description.',
	rooms: 'Search rooms by name.',
	clubs: 'Search clubs by name or description.',
}

const TAB_KEY = 'recflare_search_tab'
// What was typed last time, for this page view.
let lastText = ''

function readTab(): SearchTab {
	try {
		const v = sessionStorage.getItem(TAB_KEY)
		return TABS.some(([k]) => k === v) ? (v as SearchTab) : 'all'
	} catch {
		return 'all'
	}
}

/** One row as the modal lists it. */
export interface SearchRow {
	/** the heading above this row: the first of its kind in All */
	heading?: string
	key: string
	/** where Enter / a click goes; null = show `details` inline instead */
	href: string | null
	media: ReactNode
	title: ReactNode
	meta?: ReactNode
	details?: ReactNode
}

interface Club {
	ClubId: number
	Name: string
	MainImageName?: string | null
	MemberCount?: number
}

interface FoundRoom {
	RoomId: number
	Name: string
	ImageName?: string
	Stats?: { VisitCount?: number }
}

/** Search one kind; at most `take` rows. */
async function searchKind(
	tab: SearchKind,
	text: string,
	hosts: ReturnType<typeof useConfig>['hosts'],
	signal: AbortSignal,
	take: number
): Promise<SearchRow[]> {
	const q = encodeURIComponent(text)
	if (tab === 'people') {
		const people = await searchPlayers(hosts.accounts, text, signal)
		return people.slice(0, take).map((p) => ({
			key: `p${p.accountId}`,
			href: `/u/${encodeURIComponent(p.username)}`,
			media: (
				<PlayerAvatar
					src={imageUrl(hosts.img, p.profileImage ?? null, 64)}
					name={p.displayName || p.username}
					className="size-9"
				/>
			),
			title: p.displayName || p.username,
			meta: `@${p.username}`,
		}))
	}
	if (tab === 'events') {
		const list = await call<unknown>(
			`${hosts.api}/api/playerevents/v1/search?query=${q}&take=${take}`,
			{
				signal,
			}
		)
		const now = Date.now()
		return (Array.isArray(list) ? (list as GameEvent[]) : [])
			.filter((e) => e && typeof e.PlayerEventId === 'number' && e.Accessibility === 1)
			.slice(0, take)
			.map((e) => {
				const live = Date.parse(e.StartTime) <= now && now <= Date.parse(e.EndTime)
				return {
					key: `e${e.PlayerEventId}`,
					href: e.RoomId ? `/rooms/${e.RoomId}?tab=events` : null,
					media: (
						<ImageBox
							src={imageUrl(hosts.img, e.ImageName || null, 128)}
							placeholder={CalendarDays}
							className="w-16 shrink-0"
						/>
					),
					title: (
						<span className="flex items-center gap-2">
							<span className="truncate">{e.Name}</span>
							{live ? <StatusBadge tone="success">Live</StatusBadge> : null}
						</span>
					),
					meta: localDateTime(e.StartTime, ', '),
					details: (
						<div className="grid gap-1 text-sm">
							<p>{e.Description || 'No description.'}</p>
							<p className="text-xs text-muted-foreground">
								{localDateTime(e.StartTime, ', ')} – {localDateTime(e.EndTime, ', ')}
							</p>
						</div>
					),
				}
			})
	}
	if (tab === 'rooms') {
		// the prefix search (an index seek) rather than the substring `/rooms/search`, which reads
		// every public room per call
		const r = await call<unknown>(`${hosts.rooms}/rooms/search/name?query=${q}&take=${take}`, {
			signal,
		})
		const list: FoundRoom[] = Array.isArray(r)
			? (r as FoundRoom[])
			: Array.isArray((r as { Results?: unknown }).Results)
				? (r as { Results: FoundRoom[] }).Results
				: []
		return list.slice(0, take).map((room) => ({
			key: `r${room.RoomId}`,
			href: roomHref(room.RoomId, room.Name),
			media: (
				<ImageBox
					src={imageUrl(hosts.img, room.ImageName || null, 128)}
					placeholder={DoorOpen}
					className="w-16 shrink-0"
				/>
			),
			title: roomName(room.Name),
			meta: (
				<span className="inline-flex items-center gap-1">
					<Footprints className="size-3.5" /> {compact(room.Stats?.VisitCount ?? 0)} visits
				</span>
			),
		}))
	}
	if (!hosts.clubs) throw new Error("Club search isn't available yet.")
	const r = await call<{ Clubs?: unknown }>(`${hosts.clubs}/club/search?query=${q}&count=${take}`, {
		signal,
	})
	const clubs = Array.isArray(r.Clubs) ? (r.Clubs as Club[]) : []
	return clubs.slice(0, take).map((c) => ({
		key: `c${c.ClubId}`,
		href: `/clubs/${c.ClubId}`,
		media: (
			<PlayerAvatar
				src={imageUrl(hosts.img, c.MainImageName ?? null, 64)}
				name={c.Name}
				className="size-9 rounded-lg"
			/>
		),
		title: c.Name,
		meta: (
			<span className="inline-flex items-center gap-1">
				<Users className="size-3.5" /> {plural(c.MemberCount ?? 0, 'member')}
			</span>
		),
	}))
}

/**
 * Run a tab's search. All asks for every kind at once and lists what answered; the kinds that
 * didn't are named in `failed`, and it only throws when none did.
 */
async function runSearch(
	tab: SearchTab,
	text: string,
	hosts: ReturnType<typeof useConfig>['hosts'],
	signal: AbortSignal
): Promise<{ rows: SearchRow[]; failed: string[] }> {
	if (tab !== 'all') return { rows: await searchKind(tab, text, hosts, signal, TAKE), failed: [] }
	const kinds = KINDS.filter(([kind]) => kind !== 'clubs' || hosts.clubs)
	const found = await Promise.allSettled(
		kinds.map(([kind]) => searchKind(kind, text, hosts, signal, TAKE_EACH))
	)
	const rows: SearchRow[] = []
	const failed: string[] = []
	let reason: unknown
	found.forEach((r, i) => {
		const label = kinds[i]![1]
		if (r.status === 'fulfilled')
			rows.push(...r.value.map((row, j) => (j === 0 ? { ...row, heading: label } : row)))
		else {
			failed.push(label.toLowerCase())
			reason = r.reason
		}
	})
	if (failed.length === kinds.length) throw reason
	return { rows, failed }
}

/** The header's one search bar: looks like an input, opens the search modal. */
export function SearchBar({ className }: { className?: string }) {
	const [open, setOpen] = useState(false)
	// focus returns to the bar when the modal closes: don't reopen on that
	const closedAt = useRef(0)
	const close = () => {
		closedAt.current = Date.now()
		setOpen(false)
	}
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault()
				setOpen(true)
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [])
	return (
		<>
			<button
				type="button"
				aria-label="Search"
				aria-haspopup="dialog"
				onClick={() => setOpen(true)}
				onFocus={(e) => {
					// a keyboard focus opens it too (a click already does)
					if (Date.now() - closedAt.current > 500 && e.currentTarget.matches(':focus-visible')) {
						setOpen(true)
					}
				}}
				className={cn(
					'flex h-9 w-full min-w-0 items-center gap-2 rounded-md border border-input bg-transparent px-3 text-sm text-muted-foreground shadow-xs transition-[color,box-shadow] outline-none hover:bg-accent/50 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30',
					className
				)}
			>
				<Search className="size-4 shrink-0" />
				<span className="truncate">Search…</span>
				<Kbd className="ml-auto hidden lg:inline-flex">Ctrl K</Kbd>
			</button>
			{open ? <SearchDialog onClose={close} /> : null}
		</>
	)
}

function SearchDialog({ onClose }: { onClose: () => void }) {
	const { hosts } = useConfig()
	const [text, setText] = useState(lastText)
	const [tab, setTabState] = useState<SearchTab>(readTab)
	const [rows, setRows] = useState<SearchRow[] | null>(null)
	const [failed, setFailed] = useState<string[]>([])
	const [loading, setLoading] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [active, setActive] = useState(0)
	const [expanded, setExpanded] = useState<string | null>(null)
	const listRef = useRef<HTMLUListElement>(null)

	const setTab = (t: SearchTab) => {
		setTabState(t)
		try {
			sessionStorage.setItem(TAB_KEY, t)
		} catch {
			// ignore
		}
	}

	useEffect(() => {
		lastText = text
	}, [text])

	useEffect(() => {
		const q = text.trim()
		setActive(0)
		setExpanded(null)
		setError(null)
		setFailed([])
		if (!q) {
			setRows(null)
			setLoading(false)
			return
		}
		const ctl = new AbortController()
		setLoading(true)
		const t = window.setTimeout(() => {
			runSearch(tab, q, hosts, ctl.signal)
				.then((r) => {
					if (ctl.signal.aborted) return
					setRows(r.rows)
					setFailed(r.failed)
					setLoading(false)
				})
				.catch((e: unknown) => {
					if (ctl.signal.aborted) return
					setRows([])
					setLoading(false)
					setError(e instanceof Error ? e.message : String(e))
				})
		}, 250)
		return () => {
			window.clearTimeout(t)
			ctl.abort()
		}
	}, [text, tab, hosts])

	const open = useCallback(
		(row: SearchRow | undefined) => {
			if (!row) return
			if (row.href) {
				onClose()
				navigate(row.href)
			} else {
				setExpanded((k) => (k === row.key ? null : row.key))
			}
		},
		[onClose]
	)

	useEffect(() => {
		listRef.current
			?.querySelector<HTMLElement>(`[data-index="${active}"]`)
			?.scrollIntoView({ block: 'nearest' })
	}, [active])

	const onKeyDown = (e: React.KeyboardEvent) => {
		const n = rows?.length ?? 0
		if (e.key === 'ArrowDown' && n) {
			e.preventDefault()
			setActive((a) => (a + 1) % n)
		} else if (e.key === 'ArrowUp' && n) {
			e.preventDefault()
			setActive((a) => (a - 1 + n) % n)
		} else if (e.key === 'Enter') {
			e.preventDefault()
			open(rows?.[active])
		}
	}

	const q = text.trim()
	return (
		<Dialog open onOpenChange={(v) => !v && onClose()}>
			<DialogContent
				showCloseButton={false}
				className="flex flex-col gap-0 overflow-hidden p-0 max-sm:inset-0 max-sm:top-0 max-sm:left-0 max-sm:h-dvh max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none sm:max-w-xl"
				onKeyDown={onKeyDown}
			>
				<DialogTitle className="sr-only">Search</DialogTitle>
				<DialogDescription className="sr-only">
					Search people, rooms, events and clubs. Use the arrow keys to move and Enter to open.
				</DialogDescription>
				<div className="flex items-center gap-2 border-b px-3">
					<Search className="size-4 shrink-0 text-muted-foreground" />
					<Input
						autoFocus
						aria-label="Search text"
						placeholder="Search…"
						value={text}
						onChange={(e) => setText(e.target.value)}
						className="h-12 border-0 bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
					/>
					<Button type="button" variant="ghost" size="sm" onClick={onClose} className="sm:hidden">
						Close
					</Button>
				</div>
				<Tabs value={tab} onValueChange={(v) => setTab(v as SearchTab)} className="px-3 pt-3">
					<TabsList className="w-full">
						{TABS.map(([k, label]) => (
							<TabsTrigger key={k} value={k}>
								{label}
							</TabsTrigger>
						))}
					</TabsList>
				</Tabs>
				<div className="min-h-40 flex-1 overflow-y-auto p-2 sm:max-h-[60vh]">
					{!q ? (
						<p className="px-2 py-8 text-center text-sm text-muted-foreground">{HINTS[tab]}</p>
					) : loading ? (
						<div role="status" aria-label="Searching" className="grid gap-1 p-1">
							{[0, 1, 2].map((i) => (
								<div key={i} className="flex items-center gap-3 px-2 py-2">
									<Skeleton className="size-9 shrink-0 rounded-lg" />
									<div className="grid flex-1 gap-1.5">
										<Skeleton className="h-4 w-1/2" />
										<Skeleton className="h-3 w-1/3" />
									</div>
								</div>
							))}
						</div>
					) : error ? (
						<ErrorState title="Search failed" error={error} className="m-1 w-auto" />
					) : rows && rows.length === 0 ? (
						<EmptyState icon={Search} className="border-0 py-8">
							No results for “{q}”.
							{failed.length ? ` Couldn't search ${failed.join(' or ')}.` : null}
						</EmptyState>
					) : (
						<>
							<ul
								ref={listRef}
								role="listbox"
								aria-label={`${tab} results`}
								className="grid gap-0.5"
							>
								{(rows ?? []).map((r, i) => (
									<Fragment key={r.key}>
										{r.heading ? (
											<li
												role="presentation"
												className="px-2 pt-3 pb-1 text-xs font-semibold text-muted-foreground first:pt-1"
											>
												{r.heading}
											</li>
										) : null}
										<li
											role="option"
											data-index={i}
											aria-selected={i === active}
											onMouseEnter={() => setActive(i)}
											onClick={() => open(r)}
											className={cn(
												'cursor-pointer rounded-lg px-2 py-2',
												i === active && 'bg-accent text-accent-foreground'
											)}
										>
											<div className="flex items-center gap-3">
												{r.media}
												<div className="grid min-w-0 flex-1 leading-tight">
													<span className="truncate font-medium">{r.title}</span>
													{r.meta ? (
														<span className="truncate text-xs text-muted-foreground">{r.meta}</span>
													) : null}
												</div>
											</div>
											{expanded === r.key && r.details ? (
												<div className="mt-2 rounded-lg bg-muted/50 p-3">{r.details}</div>
											) : null}
										</li>
									</Fragment>
								))}
							</ul>
							{failed.length ? (
								<p className="px-2 pt-3 pb-1 text-xs text-muted-foreground">
									Couldn't search {failed.join(' or ')}.
								</p>
							) : null}
						</>
					)}
				</div>
			</DialogContent>
		</Dialog>
	)
}
