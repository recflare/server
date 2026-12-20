import { CornerDownLeft, Search } from 'lucide-react'
import { useEffect, useState } from 'react'

import { PlayerAvatar } from '@/components/app/data'
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from '@/components/ui/command'
import { Spinner } from '@/components/ui/spinner'
import { useConfig } from '@/lib/config'
import { useDebounced } from '@/lib/hooks'
import { navigate } from '@/lib/router'

import { paletteSearch } from './search'

import type { LucideIcon } from 'lucide-react'
import type { NavGroup } from '@/components/layout'

/**
 * The staff console's search (Ctrl/⌘ K): one box over everything. With nothing typed it lists the
 * pages. With something typed it offers to run that search on each page that has one
 * ("Search “bob” in Players"), the pages whose name matches, and live matches from the data itself
 * (players and rooms).
 */

/** Pages with their own search box, and the address that runs a search there. */
const SCOPES: Array<[label: string, path: string]> = [
	['Players', '/players'],
	['Rooms', '/rooms'],
]

interface Hit {
	key: string
	title: string
	meta?: string
	href: string
	/** another site (a full page load in a new tab) */
	external?: boolean
	image?: string | null
	icon: LucideIcon
}

interface Found {
	players: Hit[]
	rooms: Hit[]
}

const NOTHING: Found = { players: [], rooms: [] }

/** Live matches for `text` from every source; a source that fails just has none. */
function useFound(text: string): { found: Found; loading: boolean } {
	const { hosts } = useConfig()
	const [found, setFound] = useState<Found>(NOTHING)
	const [loading, setLoading] = useState(false)
	useEffect(() => {
		if (text.length < 2) {
			setFound(NOTHING)
			setLoading(false)
			return
		}
		const ctl = new AbortController()
		const { signal } = ctl
		setLoading(true)
		// no staff search on this server: the game services' name lookups
		const hits = paletteSearch(hosts, text, signal)
		void Promise.all([hits.players, hits.rooms]).then(([players, rooms]) => {
			if (signal.aborted) return
			setFound({ players, rooms })
			setLoading(false)
		})
		return () => ctl.abort()
	}, [text, hosts])
	return { found, loading }
}

export function StaffCommandPalette({
	open,
	onOpenChange,
	groups,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	groups: NavGroup[]
}) {
	const [value, setValue] = useState('')
	const text = value.trim()
	const { found, loading } = useFound(useDebounced(text, 250))

	// Ctrl/⌘ K from anywhere on the staff site
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
				e.preventDefault()
				onOpenChange(!open)
			}
		}
		window.addEventListener('keydown', onKey)
		return () => window.removeEventListener('keydown', onKey)
	}, [open, onOpenChange])

	const go = (href: string, external?: boolean) => {
		onOpenChange(false)
		setValue('')
		if (external) window.open(href, '_blank', 'noopener')
		else navigate(href)
	}

	const needle = text.toLowerCase()
	// only the search pages this build and role have
	const hrefs = new Set(
		groups.flatMap((g) => g.items.flatMap((i) => [i.href, ...(i.items ?? []).map((s) => s.href)]))
	)
	const scopes = SCOPES.filter(([, path]) => hrefs.has(path))
	const pages = groups
		.filter((g) => !g.secondary)
		.flatMap((g) =>
			g.items.flatMap((item) => {
				const own = { href: item.href, label: item.label, icon: item.icon, group: g.label }
				if (!needle) return [own]
				// a place's sections are found by their own name or by the place's
				const named = item.label.toLowerCase().includes(needle)
				const sections = (item.items ?? [])
					.filter((s) => named || s.label.toLowerCase().includes(needle))
					.map((s) => ({ href: s.href, label: s.label, icon: item.icon, group: item.label }))
				// the first section is the place itself
				return named ? [own, ...sections.filter((s) => s.href !== own.href)] : sections
			})
		)
	const live: Array<[string, Hit[]]> = [
		['Players', found.players],
		['Rooms', found.rooms],
	]

	return (
		<CommandDialog
			open={open}
			onOpenChange={onOpenChange}
			title="Search the staff console"
			description="Find a page, or search players and rooms."
			className="top-24 translate-y-0 rounded-3xl sm:max-w-2xl"
			showCloseButton={false}
		>
			{/* the lists below are already narrowed to what was typed */}
			<Command shouldFilter={false} className="rounded-3xl">
				<CommandInput
					value={value}
					onValueChange={setValue}
					placeholder="Search players, rooms, pages…"
				/>
				<CommandList>
					<CommandEmpty>Nothing matches that.</CommandEmpty>
					{text ? (
						<CommandGroup heading={`Search “${text}” in`}>
							{scopes.map(([label, path]) => (
								<CommandItem
									key={path}
									value={`scope ${path}`}
									onSelect={() => go(`${path}?q=${encodeURIComponent(text)}`)}
								>
									<Search />
									<span>
										Search <span className="font-semibold">“{text}”</span> in {label}
									</span>
									<CommandShortcut>
										<CornerDownLeft className="size-3.5" aria-hidden />
									</CommandShortcut>
								</CommandItem>
							))}
						</CommandGroup>
					) : null}
					{live.map(([heading, hits]) =>
						hits.length ? (
							<CommandGroup key={heading} heading={heading}>
								{hits.map((h) => (
									<CommandItem key={h.key} value={h.key} onSelect={() => go(h.href, h.external)}>
										{h.image !== undefined ? (
											<PlayerAvatar src={h.image} name={h.title} className="size-7" />
										) : (
											<h.icon />
										)}
										<span className="min-w-0 flex-1 truncate font-medium">{h.title}</span>
										{h.meta ? (
											<span className="shrink-0 text-xs text-muted-foreground">{h.meta}</span>
										) : null}
									</CommandItem>
								))}
							</CommandGroup>
						) : null
					)}
					{text.length >= 2 && loading ? (
						<div
							role="status"
							className="flex items-center gap-2 px-5 py-3 text-sm text-muted-foreground"
						>
							<Spinner className="size-4" /> Searching players and rooms
						</div>
					) : null}
					{pages.length ? (
						<CommandGroup heading="Pages">
							{pages.map((item) => (
								<CommandItem
									key={item.href}
									value={`page ${item.href}`}
									onSelect={() => go(item.href)}
								>
									<item.icon />
									<span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
									<span className="shrink-0 text-xs text-muted-foreground">{item.group}</span>
								</CommandItem>
							))}
						</CommandGroup>
					) : null}
				</CommandList>
			</Command>
		</CommandDialog>
	)
}
