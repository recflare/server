/**
 * The staff console's frame: a floating sidebar that can be hidden, and a translucent toolbar over
 * the page (sidebar button, search, theme, account). The toolbar shows the page's name once the
 * page's own title has scrolled away.
 */
import { ChevronRight, PanelLeft, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { AccountMenu } from '@/components/account-menu'
import { ThemeToggle, Wordmark } from '@/components/brand'
import { Button } from '@/components/ui/button'
import { Kbd } from '@/components/ui/kbd'
import { Link, useLocation } from '@/lib/router'
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'
import type { NavGroup, NavItem } from '@/components/layout'

const SIDEBAR_KEY = 'recflare_staff_sidebar'
const GROUPS_KEY = 'recflare_staff_groups'

function load(key: string): string | null {
	try {
		return localStorage.getItem(key)
	} catch {
		return null
	}
}

function save(key: string, value: string) {
	try {
		localStorage.setItem(key, value)
	} catch {
		// storage blocked: the choice lasts for this page only
	}
}

/** Which groups were opened or closed by hand, by label. */
function loadGroups(): Record<string, boolean> {
	try {
		const v: unknown = JSON.parse(load(GROUPS_KEY) ?? '{}')
		return v && typeof v === 'object' ? (v as Record<string, boolean>) : {}
	} catch {
		return {}
	}
}

const focusRing = 'outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

function Count({ n }: { n: number | null | undefined }) {
	if (!n) return null
	return (
		<span className="text-xs font-semibold text-primary tabular-nums">
			{n.toLocaleString()}
			<span className="sr-only"> waiting</span>
		</span>
	)
}

function NavRow({ item, on, onNavigate }: { item: NavItem; on: boolean; onNavigate: () => void }) {
	const Icon = item.icon
	const row = cn(
		'flex h-8 items-center gap-2.5 rounded-md px-2.5 text-sm no-underline transition-colors',
		focusRing,
		on ? 'bg-muted font-semibold text-foreground' : 'text-foreground/85 hover:bg-muted/60'
	)
	const body = (
		<>
			<Icon
				className={cn('size-4 shrink-0', on ? 'text-primary' : 'text-muted-foreground')}
				aria-hidden
			/>
			<span className="min-w-0 flex-1 truncate">{item.label}</span>
			<Count n={item.badge} />
		</>
	)
	return (
		<li>
			{item.external ? (
				<a href={item.href} className={row}>
					{body}
				</a>
			) : (
				<Link
					href={item.href}
					aria-current={on ? 'page' : undefined}
					onClick={onNavigate}
					className={row}
				>
					{body}
				</Link>
			)}
		</li>
	)
}

/** A named section of the sidebar that opens and closes; closed, its header carries the counts. */
function NavSection({
	group,
	open,
	onToggle,
	isActive,
	onNavigate,
}: {
	group: NavGroup
	open: boolean
	onToggle: () => void
	isActive: (i: NavItem) => boolean
	onNavigate: () => void
}) {
	const waiting = group.items.reduce((n, i) => n + (i.badge ?? 0), 0)
	return (
		<div className="mt-3">
			<h2>
				<button
					type="button"
					aria-expanded={open}
					onClick={onToggle}
					className={cn(
						'flex h-7 w-full items-center gap-2 rounded-md px-2.5 text-left text-xs font-semibold tracking-normal text-muted-foreground hover:text-foreground',
						focusRing
					)}
				>
					<span className="flex-1 truncate">{group.label}</span>
					{open ? null : <Count n={waiting} />}
					<ChevronRight
						className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
						aria-hidden
					/>
				</button>
			</h2>
			{open ? (
				<ul className="mt-0.5 grid gap-px">
					{group.items.map((item) => (
						<NavRow key={item.href} item={item} on={isActive(item)} onNavigate={onNavigate} />
					))}
				</ul>
			) : null}
		</div>
	)
}

/** `under`: content is behind the toolbar. `past`: the page's own title is, too. */
function useScrolled() {
	const [step, setStep] = useState(0)
	useEffect(() => {
		const read = () => setStep(window.scrollY > 64 ? 2 : window.scrollY > 4 ? 1 : 0)
		read()
		window.addEventListener('scroll', read, { passive: true })
		return () => window.removeEventListener('scroll', read)
	}, [])
	return { under: step > 0, past: step > 1 }
}

export function StaffLayout({
	groups,
	title,
	onSearch,
	children,
}: {
	/** a group with an empty label is listed first, without a header */
	groups: NavGroup[]
	title: string
	onSearch: () => void
	children: ReactNode
}) {
	const { pathname } = useLocation()
	const [hidden, setHidden] = useState(() => load(SIDEBAR_KEY) === 'hidden')
	const [drawer, setDrawer] = useState(false)
	const [chosen, setChosen] = useState(loadGroups)
	const { under, past } = useScrolled()

	const isActive = (i: NavItem) =>
		i.match ? i.match(pathname) : i.href === '/' ? pathname === '/' : pathname.startsWith(i.href)
	const top = groups.filter((g) => !g.label).flatMap((g) => g.items)
	const sections = groups.filter((g) => g.label && !g.secondary)
	const links = groups.filter((g) => g.secondary).flatMap((g) => g.items)
	const close = () => setDrawer(false)
	const isOpen = (g: NavGroup) =>
		chosen[g.label] ?? (!!g.defaultOpen || g.items.some((i) => isActive(i)))
	const toggle = (g: NavGroup) => {
		const next = { ...chosen, [g.label]: !isOpen(g) }
		setChosen(next)
		save(GROUPS_KEY, JSON.stringify(next))
	}
	const hide = (v: boolean) => {
		setHidden(v)
		save(SIDEBAR_KEY, v ? 'hidden' : 'shown')
	}

	// a page low in the list (opened by a link or a reload) is still shown as selected
	const nav = useRef<HTMLElement>(null)
	useEffect(() => {
		nav.current?.querySelector('[aria-current=page]')?.scrollIntoView?.({ block: 'nearest' })
	}, [pathname])

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key === '\\') {
				e.preventDefault()
				if (window.matchMedia('(min-width: 64rem)').matches) hide(!hidden)
				else setDrawer((d) => !d)
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	})

	useEffect(() => {
		if (!drawer) return
		const onKey = (e: KeyboardEvent) => {
			if (e.key === 'Escape') setDrawer(false)
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [drawer])

	return (
		<div className="flex min-h-dvh">
			<aside
				className={cn(
					'fixed inset-y-0 left-0 z-50 w-64 transition-transform lg:sticky lg:top-0 lg:z-auto lg:h-dvh lg:shrink-0 lg:translate-x-0',
					// off-screen on a small screen, it must leave the tab order too
					drawer ? 'translate-x-0' : '-translate-x-full max-lg:invisible',
					hidden && 'lg:hidden'
				)}
			>
				<div className="staff-sidebar flex h-full flex-col border-r border-border bg-sidebar/80 backdrop-blur-xl max-lg:shadow-xl">
					{/* same height as the toolbar, so the wordmark and the toggle line up with it */}
					<div className="flex h-14 shrink-0 items-center gap-1 pr-2 pl-3">
						<Link
							href="/"
							onClick={close}
							aria-label="Staff home"
							className={cn(
								'min-w-0 flex-1 rounded-md px-1.5 text-foreground no-underline',
								focusRing
							)}
						>
							<Wordmark staff className="text-base" />
						</Link>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="text-muted-foreground max-lg:hidden"
							aria-label="Hide sidebar"
							title="Hide sidebar (Ctrl+\\)"
							onClick={() => hide(true)}
						>
							<PanelLeft />
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="text-muted-foreground lg:hidden"
							aria-label="Close the menu"
							onClick={close}
						>
							<PanelLeft />
						</Button>
					</div>
					<nav
						ref={nav}
						aria-label="Sections"
						className="min-h-0 flex-1 overflow-y-auto px-2.5 pb-16 [scrollbar-color:var(--border)_transparent] [scrollbar-width:thin]"
					>
						<ul className="grid gap-px">
							{top.map((item) => (
								<NavRow key={item.href} item={item} on={isActive(item)} onNavigate={close} />
							))}
						</ul>
						{sections.map((g) => (
							<NavSection
								key={g.label}
								group={g}
								open={isOpen(g)}
								onToggle={() => toggle(g)}
								isActive={isActive}
								onNavigate={close}
							/>
						))}
						{links.length ? (
							<ul className="mt-3 grid gap-px border-t pt-3">
								{links.map((item) => (
									<NavRow key={item.href} item={item} on={false} onNavigate={close} />
								))}
							</ul>
						) : null}
					</nav>
				</div>
			</aside>
			{drawer ? (
				<button
					type="button"
					aria-label="Close the menu"
					onClick={close}
					className="fixed inset-0 z-40 bg-scrim/50 lg:hidden"
				/>
			) : null}

			<div className="flex min-w-0 flex-1 flex-col">
				<header
					className={cn(
						'staff-toolbar sticky top-0 z-30 flex h-14 shrink-0 items-center gap-1 border-b border-transparent px-3 transition-colors md:px-5',
						under && 'border-border bg-background/75 backdrop-blur-xl'
					)}
				>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						className="lg:hidden"
						aria-label="Open the menu"
						onClick={() => setDrawer(true)}
					>
						<PanelLeft />
					</Button>
					{hidden ? (
						<Button
							type="button"
							variant="ghost"
							size="icon"
							className="max-lg:hidden"
							aria-label="Show sidebar"
							title="Show sidebar (Ctrl+\\)"
							onClick={() => hide(false)}
						>
							<PanelLeft />
						</Button>
					) : null}
					<span
						aria-hidden
						className={cn(
							'min-w-0 flex-1 truncate px-2 text-sm font-semibold transition-opacity',
							past ? 'opacity-100' : 'opacity-0'
						)}
					>
						{title}
					</span>
					<button
						type="button"
						onClick={onSearch}
						className={cn(
							'flex h-9 items-center gap-2 rounded-control bg-fill px-3 text-sm text-muted-foreground transition-colors hover:bg-fill-hover md:w-56',
							focusRing
						)}
					>
						<Search className="size-4" aria-hidden />
						<span className="flex-1 text-left max-md:sr-only">Search</span>
						<Kbd className="max-md:hidden">Ctrl K</Kbd>
					</button>
					<ThemeToggle />
					<AccountMenu staffSite />
				</header>
				<main className="mx-auto w-full max-w-screen-2xl min-w-0 flex-1 px-4 pt-2 pb-16 md:px-8">
					{children}
				</main>
			</div>
		</div>
	)
}
