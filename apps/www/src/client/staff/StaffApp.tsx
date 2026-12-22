import {
	Clapperboard,
	Coins,
	DoorOpen,
	ExternalLink,
	FileQuestion,
	Flag,
	KeyRound,
	ListOrdered,
	Megaphone,
	ShieldBan,
	UserRound,
} from 'lucide-react'
import { useEffect, useState } from 'react'

import { ErrorBoundary } from '@/components/app/error-boundary'
import { EmptyState, Loading } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Wordmark } from '@/components/brand'
import { ConfigFailedBanner } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { useConfig, useConfigMaybe } from '@/lib/config'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, Redirect, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'
import { LoginPage } from '@/site/login'

import { StaffCommandPalette } from './command-palette'
import { CuratedListsPage } from './curated-lists'
import { BroadcastsPage, TokenDropsPage } from './dashboard'
import { PlaceContext } from './kit'
import { BanPage, BansPage, ReportsPage } from './moderation'
import {
	BroadcastAccessPage,
	MiscAccessPage,
	ProgramsPage,
	SandboxPage,
	StaffRolesPage,
} from './permissions'
import { PlayerPage } from './player'
import { ReportPage } from './report-page'
import { RoomPage } from './room'
import {
	matchStaffRoute,
	movedTo,
	pageAvailable,
	placeFor,
	placeOf,
	placesFor,
	sectionAt,
	staffGate,
} from './routes'
import { PlayerSearchPage, RoomSearchPage } from './search'
import { StaffLayout } from './shell'
import { StudioAccessListPage } from './studio-access'
import { VideosPage } from './videos'

import type { LucideIcon } from 'lucide-react'
import type { NavGroup } from '@/components/layout'
import type { Place, PlaceKey, StaffAccess, StaffRoute } from './routes'

/** The toolbar's name for a page that isn't a section of a place. */
const RECORD_TITLES: Partial<Record<StaffRoute['page'], string>> = {
	reports: 'File a report',
	report: 'Report',
	ban: 'Report',
	player: 'Player',
	room: 'Room',
}

/** A place's icon in the sidebar. */
const ICONS: Record<PlaceKey, LucideIcon> = {
	reports: Flag,
	bans: ShieldBan,
	players: UserRound,
	rooms: DoorOpen,
	lists: ListOrdered,
	messages: Megaphone,
	videos: Clapperboard,
	tokens: Coins,
	access: KeyRound,
}

/** The sidebar, by what someone came to do: decide what's waiting, look something up, run the game. */
const GROUPS: Array<{ label: string; places: PlaceKey[]; defaultOpen?: boolean }> = [
	{ label: 'Review', places: ['reports', 'bans'], defaultOpen: true },
	{ label: 'Library', places: ['players', 'rooms'], defaultOpen: true },
	{ label: 'In the game', places: ['lists', 'messages', 'videos', 'tokens'], defaultOpen: true },
	{ label: 'System', places: ['access'], defaultOpen: true },
]

export default function StaffApp() {
	useDocumentTitle('RecFlare Staff')
	const config = useConfigMaybe()
	const { session } = useSession()
	const { pathname, search } = useLocation()
	const gate = staffGate(session, pathname, search)
	const loginNext = gate.kind === 'toLogin' ? gate.next : ''

	useEffect(() => {
		if (gate.kind === 'toLogin')
			navigate(`/login?next=${encodeURIComponent(loginNext)}`, { replace: true })
	}, [gate.kind, loginNext])

	if (!config) return <Loading />
	if (gate.kind === 'login') {
		return (
			<div className="min-h-dvh">
				<ConfigFailedBanner />
				<div className="px-4 py-10">
					<LoginPage tab="login" staffSite />
				</div>
			</div>
		)
	}
	if (gate.kind === 'notStaff') return <NotStaff />
	if (gate.kind !== 'ok') return <Loading />
	return <StaffShell />
}

/** Who is looking, for hiding the pages their role can't use (routes.ts). */
function useStaffAccess(): StaffAccess {
	const { session } = useSession()
	return { developer: session.status === 'signedIn' && session.roles.developer === true }
}

function NotStaff() {
	const { hosts } = useConfig()
	const { session, signOut } = useSession()
	const username = session.status === 'signedIn' ? session.account.username : ''
	return (
		<div className="flex min-h-dvh items-center justify-center px-4">
			<Card className="w-full max-w-md">
				<CardHeader>
					<Wordmark staff />
					<CardTitle className="pt-4">Staff only</CardTitle>
					<CardDescription>
						You're signed in as <strong>@{username}</strong>, who isn't on staff. If you were just
						added, sign out and back in.
					</CardDescription>
				</CardHeader>
				<CardContent className="flex flex-wrap gap-2">
					<Button asChild>
						<a href={`${hosts.www}/`}>Go to the player site</a>
					</Button>
					<Button
						variant="outline"
						onClick={() => {
							signOut()
							navigate('/login')
						}}
					>
						Sign out
					</Button>
				</CardContent>
			</Card>
		</div>
	)
}

function StaffShell() {
	const { hosts } = useConfig()
	const { pathname, search } = useLocation()
	const access = useStaffAccess()
	const route = matchStaffRoute(pathname)
	const at = sectionAt(pathname)
	const atPlace = at ? placeFor(at.place, access) : null
	const active = placeOf(pathname)
	const usable = new Map(placesFor(access))
	const available = pageAvailable(pathname, access)
	const home = [...usable.values()][0]?.sections[0]?.href ?? '/'
	const groups: NavGroup[] = [
		...GROUPS.map(({ label, places, defaultOpen }) => ({
			label,
			defaultOpen,
			items: places.flatMap((key) => {
				const kept = usable.get(key)
				if (!kept) return []
				const { title, sections }: Place = kept
				return {
					href: sections[0]!.href,
					label: title,
					icon: ICONS[key],
					match: () => active === key,
					items: sections.length > 1 ? sections : undefined,
				}
			}),
		})).filter((g) => g.items.length > 0),
		playerSite(hosts.www),
	]
	const [searching, setSearching] = useState(false)
	const moved = movedTo(pathname, search)
	if (moved) return <Redirect to={moved} />
	// there is no dashboard: start on the first page this viewer can use
	if (pathname.replace(/\/+$/, '') === '' && home !== '/') return <Redirect to={home} />
	return (
		<>
			<ConfigFailedBanner />
			<StaffLayout
				groups={groups}
				title={at?.place.title ?? RECORD_TITLES[route.page] ?? 'Not found'}
				onSearch={() => setSearching(true)}
			>
				<ErrorBoundary resetKey={pathname}>
					<PlaceContext.Provider
						value={at && atPlace ? { place: atPlace, href: at.section.href } : null}
					>
						{available ? (
							<StaffPage route={route} pathname={pathname} home={home} />
						) : (
							<NotAvailable home={home} />
						)}
					</PlaceContext.Provider>
				</ErrorBoundary>
			</StaffLayout>
			<StaffCommandPalette open={searching} onOpenChange={setSearching} groups={groups} />
		</>
	)
}

function playerSite(www: string): NavGroup {
	return {
		label: 'RecFlare',
		secondary: true,
		items: [{ href: `${www}/`, label: 'Player site', icon: ExternalLink, external: true }],
	}
}

/** A page this server (or this staff role) doesn't have: a short note instead of errors. */
function NotAvailable({ home }: { home: string }) {
	return (
		<EmptyState
			icon={FileQuestion}
			title="Not available on this server"
			action={
				<ButtonLink href={home} variant="outline">
					Go to the start
				</ButtonLink>
			}
		>
			This server doesn't have this page, or your role can't open it.
		</EmptyState>
	)
}

function StaffPage({
	route,
	pathname,
	home,
}: {
	route: StaffRoute
	pathname: string
	home: string
}) {
	switch (route.page) {
		case 'reports':
			return <ReportsPage view={route.view} />
		case 'report':
			return <ReportPage key={`report-${route.reportId}`} reportId={route.reportId} />
		case 'ban':
			return <BanPage reportId={route.reportId} />
		case 'bans':
			return <BansPage />
		case 'players':
			return <PlayerSearchPage />
		case 'player':
			return <PlayerPage key={`player-${route.id}`} id={route.id} />
		case 'roomSearch':
			return <RoomSearchPage />
		case 'room':
			return <RoomPage key={`room-${route.id}`} id={route.id} />
		case 'curatedLists':
			return <CuratedListsPage />
		case 'broadcasts':
			return <BroadcastsPage />
		case 'videos':
			return <VideosPage />
		case 'tokenDrops':
			return <TokenDropsPage />
		case 'staffRoles':
			return <StaffRolesPage />
		case 'programs':
			return <ProgramsPage />
		case 'studioAccess':
			return <StudioAccessListPage />
		case 'broadcastAccess':
			return <BroadcastAccessPage />
		case 'sandbox':
			return <SandboxPage />
		case 'miscAccess':
			return <MiscAccessPage />
		default:
			return (
				<EmptyState
					icon={FileQuestion}
					title="Page not found"
					action={
						<ButtonLink href={home} variant="outline">
							Go to the start
						</ButtonLink>
					}
				>
					There's no staff page at <code className="font-mono text-xs">{pathname}</code>.
				</EmptyState>
			)
	}
}
