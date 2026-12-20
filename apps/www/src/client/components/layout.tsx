import { CalendarDays, DoorOpen, House } from 'lucide-react'
import { useEffect, useRef } from 'react'

import { ButtonLink } from '@/components/app/links'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useConfigMaybe } from '@/lib/config'
import { Link, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'

import { AccountMenu } from './account-menu'
import { ThemeToggle, Wordmark } from './brand'
import { LinkNagBanner } from './link-nag-banner'
import { SearchBar } from './search'

import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

export function DiscordIcon({ className }: { className?: string }) {
	return (
		<svg viewBox="0 0 24 24" aria-hidden className={cn('size-4', className)} fill="currentColor">
			<path d="M19.6 5.3A17 17 0 0 0 15.4 4l-.5 1a15.7 15.7 0 0 0-5.8 0L8.6 4a17 17 0 0 0-4.2 1.3C1.7 9.3 1 13.2 1.3 17a17 17 0 0 0 5.2 2.6l1.1-1.8c-.6-.2-1.2-.5-1.7-.9l.4-.3a12 12 0 0 0 11.4 0l.4.3-1.7.9 1.1 1.8a17 17 0 0 0 5.2-2.6c.4-4.4-.7-8.3-3.1-11.7ZM8.7 14.7c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1Zm6.6 0c-1 0-1.9-1-1.9-2.1s.8-2.1 1.9-2.1 1.9 1 1.9 2.1-.8 2.1-1.9 2.1Z" />
		</svg>
	)
}

function HeaderLink({
	href,
	label,
	icon: Icon,
	active,
	wideLabel,
	className,
}: {
	href: string
	label: string
	icon: LucideIcon
	active: boolean
	/** show the label on wide screens only (the icon carries it until then), to keep the bar from crowding */
	wideLabel?: boolean
	className?: string
}) {
	return (
		<Link
			href={href}
			aria-label={label}
			aria-current={active ? 'page' : undefined}
			className={cn(
				// Icon + label links; the current page is full-strength with an orange bar on the header's edge.
				'relative inline-flex h-16 items-center gap-2 px-3 text-sm font-medium no-underline transition-colors outline-none focus-visible:text-foreground focus-visible:underline sm:px-2.5 lg:px-4',
				active
					? 'text-foreground after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary sm:after:inset-x-2.5 lg:after:inset-x-4'
					: 'text-muted-foreground hover:text-foreground',
				className
			)}
		>
			<Icon className="size-5 sm:size-4" />
			<span className={wideLabel ? 'hidden xl:inline' : 'hidden sm:inline'}>{label}</span>
		</Link>
	)
}

/**
 * Player site header: a quiet translucent bar. The mark and name on the left, the sections as
 * plain text beside it, search and the account on the right; the page shows through it, blurred.
 */
export function SiteHeader() {
	const config = useConfigMaybe()
	const { session } = useSession()
	const { pathname } = useLocation()
	return (
		<header className="sticky top-0 z-40 w-full border-b border-border/60 bg-background/75 backdrop-blur-xl">
			<div className="mx-auto flex h-16 max-w-screen-2xl items-center gap-2 px-4 sm:gap-6 md:px-8 xl:px-12">
				<Link
					href="/"
					aria-label="RecFlare home"
					className="shrink-0 rounded-md text-foreground no-underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					<Wordmark className="text-xl [&>span:last-child]:hidden md:[&>span:last-child]:inline" />
				</Link>
				<nav aria-label="Main" className="flex items-center">
					<HeaderLink href="/" label="Home" icon={House} active={pathname === '/'} />
					<HeaderLink
						href="/rooms"
						label="Rooms"
						icon={DoorOpen}
						active={pathname === '/rooms' || pathname.startsWith('/rooms/')}
					/>
					<HeaderLink
						href="/events"
						label="Events"
						icon={CalendarDays}
						active={pathname === '/events' || pathname.startsWith('/events/')}
					/>
					{/* someone with an account has the game already; what they need here is their own work */}
				</nav>
				<div className="ml-auto flex min-w-0 flex-1 items-center justify-end gap-1 sm:gap-2">
					{config && !config.failed ? (
						<SearchBar className="max-w-72 rounded-full border-transparent bg-muted/70 shadow-none hover:bg-muted dark:bg-muted/70" />
					) : null}
					{config?.links.discordInvite ? (
						<Button
							asChild
							variant="ghost"
							size="icon"
							aria-label="Discord"
							className="hidden text-muted-foreground hover:text-foreground sm:inline-flex"
						>
							<a href={config.links.discordInvite} target="_blank" rel="noopener noreferrer">
								<DiscordIcon />
							</a>
						</Button>
					) : null}
					<ThemeToggle className="text-muted-foreground hover:text-foreground" />
					{session.status === 'signedOut' ? (
						<ButtonLink href="/login" size="sm" className="rounded-full px-4">
							Sign in
						</ButtonLink>
					) : session.status === 'signedIn' ? (
						<AccountMenu staffSite={false} />
					) : null}
				</div>
			</div>
		</header>
	)
}

export function SiteFooter() {
	const config = useConfigMaybe()
	const links = config?.links
	const linkClass = 'text-muted-foreground transition-colors hover:text-foreground'
	return (
		<footer className="border-t">
			<div className="mx-auto flex max-w-screen-2xl flex-col gap-4 px-4 py-10 text-sm sm:flex-row sm:items-center sm:justify-between md:px-8 xl:px-12">
				<div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
					<Wordmark />
					<span className="text-muted-foreground">
						A fan project, not affiliated with Rec Room Inc.
					</span>
				</div>
				<nav className="flex flex-wrap gap-x-6 gap-y-1">
					<Link href="/download" className={linkClass}>
						Download
					</Link>
					<Link href="/help" className={linkClass}>
						Help
					</Link>
					<a href="/privacy" className={linkClass}>
						Privacy
					</a>
					<Link href="/stats" className={linkClass}>
						Stats
					</Link>
					{links?.discordInvite ? (
						<a
							href={links.discordInvite}
							target="_blank"
							rel="noopener noreferrer"
							className={linkClass}
						>
							Discord
						</a>
					) : null}
				</nav>
			</div>
		</footer>
	)
}

export function ConfigFailedBanner() {
	const config = useConfigMaybe()
	if (!config?.failed) return null
	return (
		<div
			role="alert"
			className="border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-center text-sm text-destructive"
		>
			Couldn't reach the RecFlare server. Most of this site won't work. Try reloading in a minute.
		</div>
	)
}

export function PublicLayout({ children }: { children: ReactNode }) {
	return (
		<div className="flex min-h-dvh flex-col overflow-x-clip">
			<ConfigFailedBanner />
			<LinkNagBanner />
			<SiteHeader />
			<main className="mx-auto w-full max-w-screen-2xl flex-1 px-4 py-6 md:px-8 md:py-10 xl:px-12">
				{children}
			</main>
			<SiteFooter />
		</div>
	)
}

export interface NavItem {
	href: string
	label: string
	icon: LucideIcon
	/** a full page load to another host */
	external?: boolean
	/** lights up for these path prefixes (default: `href`) */
	match?: (path: string) => boolean
	/** the page's tabs: search finds them, the sidebar doesn't list them */
	items?: Array<{ href: string; label: string }>
	/** a count shown at the right (e.g. items waiting); hidden when 0 or absent */
	badge?: number | null
}

export interface NavGroup {
	label: string
	items: NavItem[]
	/** open until someone closes it (the group of the current page opens by itself) */
	defaultOpen?: boolean
	/** links that leave the site, under a divider at the end of the sidebar */
	secondary?: boolean
}

/** The page header lives with the shared blocks. */
export { PageHeader } from '@/components/app/page'

/**
 * Underline tabs: shadcn Tabs, `line` variant, a hairline under the row, the
 * active tab marked in the primary colour; the row scrolls sideways on phones.
 */
// A segmented track with the current tab raised. (The names are from the earlier underline look.)
export const LINE_TABS_LIST =
	'h-auto w-fit max-w-full justify-start gap-1 overflow-x-auto rounded-control-outer bg-muted/70 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden'
export const LINE_TABS_TRIGGER =
	'h-8 flex-none rounded-control px-4 text-muted-foreground no-underline hover:text-foreground data-[state=active]:bg-tab-active! data-[state=active]:text-tab-active-foreground! data-[state=active]:shadow-none [&_svg]:size-4'

/** Keeps the current tab in view when its row scrolls sideways (phones). */
export function useActiveInView<T extends HTMLElement>(active: string) {
	const row = useRef<T>(null)
	useEffect(() => {
		const on = row.current?.querySelector('[data-state=active], [aria-current=page]')
		on?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
	}, [active])
	return row
}

/** URL tabs: each tab is a link (shadcn Tabs look, History-routed). */
export function LinkTabs({
	tabs,
	active,
	className,
}: {
	tabs: Array<{ key: string; label: ReactNode; href: string; icon?: LucideIcon }>
	active: string
	className?: string
}) {
	const row = useActiveInView<HTMLDivElement>(active)
	return (
		<Tabs value={active} className={cn('min-w-0 max-w-full', className)}>
			<TabsList ref={row} className={LINE_TABS_LIST}>
				{tabs.map((t) => (
					<TabsTrigger key={t.key} value={t.key} asChild className={LINE_TABS_TRIGGER}>
						<Link href={t.href}>
							{t.icon ? <t.icon aria-hidden /> : null}
							{t.label}
						</Link>
					</TabsTrigger>
				))}
			</TabsList>
		</Tabs>
	)
}

/** In-page tabs (state, not URL). */
export function StateTabs<K extends string>({
	tabs,
	active,
	onChange,
}: {
	tabs: Array<[K, ReactNode]>
	active: K
	onChange: (k: K) => void
}) {
	return (
		<Tabs value={active} onValueChange={(v) => onChange(v as K)} className="max-w-full min-w-0">
			<TabsList className={LINE_TABS_LIST}>
				{tabs.map(([k, label]) => (
					<TabsTrigger key={k} value={k} className={LINE_TABS_TRIGGER}>
						{label}
					</TabsTrigger>
				))}
			</TabsList>
		</Tabs>
	)
}
