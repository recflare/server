import { CalendarDays, Plus, Podcast, Radio, X } from 'lucide-react'

import { EmptyState, ErrorState } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Page } from '@/components/app/page'
import { BigTabs } from '@/components/app/tab-bars'
import { isBroadcastEvent } from '@/components/broadcast'
import { EventCards, EventCardSkeleton, EventGrid } from '@/components/event-card'
import { Badge } from '@/components/ui/badge'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { useResource } from '@/lib/hooks'
import { normalTag } from '@/lib/rich-text'
import { useLocation } from '@/lib/router'

import type { GameEvent } from '@/components/event-card'

export type EventsTab = 'active' | 'soon' | 'broadcast'

/** `?tab=` → Events tab; unknown → Active. */
export function eventsTab(raw: string | null): EventsTab {
	return raw === 'soon' || raw === 'broadcast' ? raw : 'active'
}

function asEvents(v: unknown): GameEvent[] {
	return Array.isArray(v)
		? (v as GameEvent[]).filter((e) => e && typeof e.PlayerEventId === 'number')
		: []
}

/** Live now: public, soonest-ending first. */
export function activeEvents(list: GameEvent[]) {
	return list
		.filter((e) => e.Accessibility === 1)
		.sort((a, b) => Date.parse(a.EndTime) - Date.parse(b.EndTime))
}

/** Coming up: public, starting after now, soonest first, the first 50. */
export function soonEvents(list: GameEvent[], now = Date.now()) {
	return list
		.filter((e) => e.Accessibility === 1 && Date.parse(e.StartTime) > now)
		.sort((a, b) => Date.parse(a.StartTime) - Date.parse(b.StartTime))
		.slice(0, 50)
}

/**
 * Broadcast events, public: live and coming up together (not yet ended), merged by id,
 * the ones live now first, then by start time.
 */
export function broadcastEvents(list: GameEvent[], now = Date.now()) {
	const seen = new Map<number, GameEvent>()
	for (const e of list) {
		if (e.Accessibility === 1 && isBroadcastEvent(e) && Date.parse(e.EndTime) > now)
			seen.set(e.PlayerEventId, seen.get(e.PlayerEventId) ?? e)
	}
	const live = (e: GameEvent) => Date.parse(e.StartTime) <= now
	return [...seen.values()].sort(
		(a, b) => Number(live(b)) - Number(live(a)) || Date.parse(a.StartTime) - Date.parse(b.StartTime)
	)
}

/** Live now among tagged search results (records): public, started, not ended. */
export function liveNow(list: GameEvent[], now = Date.now()) {
	return activeEvents(
		list.filter((e) => Date.parse(e.StartTime) <= now && now <= Date.parse(e.EndTime))
	)
}

export function EventsPage() {
	const { hosts } = useConfig()
	const { query } = useLocation()
	const tab = eventsTab(query.get('tab'))
	// `?tag=`: both tabs come from the tag search, split by time
	const tag = normalTag(query.get('tag'))
	const tagged = tag ? `&tag=${encodeURIComponent(tag)}` : ''
	const res = useResource(
		(signal) =>
			tag
				? call<unknown>(
						`${hosts.api}/api/playerevents/v1/search?query=${encodeURIComponent(`#${tag}`)}&take=100`,
						{ signal }
					).then((r) =>
						tab === 'active'
							? liveNow(asEvents(r))
							: tab === 'broadcast'
								? broadcastEvents(asEvents(r))
								: soonEvents(asEvents(r))
					)
				: tab === 'broadcast'
					? // no broadcast-only route: read what is live and what is coming, keep the broadcast ones
						Promise.all([
							call<unknown>(`${hosts.api}/api/playerevents/v1/searchlive`, { signal }),
							call<unknown>(`${hosts.api}/api/playerevents/v1?skip=0&take=100`, { signal }),
						]).then(([a, b]) => broadcastEvents([...asEvents(a), ...asEvents(b)]))
					: tab === 'active'
						? call<unknown>(`${hosts.api}/api/playerevents/v1/searchlive`, { signal }).then((r) =>
								activeEvents(asEvents(r))
							)
						: call<unknown>(`${hosts.api}/api/playerevents/v1?skip=0&take=100`, { signal }).then(
								(r) => soonEvents(asEvents(r))
							),
		[tab, tag, hosts.api]
	)
	const list = res.data ?? []
	const shown = list
	return (
		<Page className="gap-8">
			<header className="grid gap-6 pt-2 md:pt-6">
				<div className="grid gap-2">
					<div className="flex flex-wrap items-center gap-3">
						<h1 className="text-5xl leading-none font-extrabold tracking-tighter sm:text-6xl">
							Events
						</h1>
						{tag ? (
							<Badge variant="secondary" className="gap-1 pr-0.5 text-sm">
								#{tag}
								<ButtonLink
									href={tab === 'active' ? '/events' : `/events?tab=${tab}`}
									variant="ghost"
									size="icon-xs"
									aria-label={`Clear the #${tag} filter`}
									className="size-5 rounded-full"
								>
									<X />
								</ButtonLink>
							</Badge>
						) : null}
					</div>
					<p className="max-w-prose text-muted-foreground">
						{tag
							? 'Public events with this tag, live now and coming up.'
							: 'Public events live in game now and coming up.'}
					</p>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<BigTabs
						active={tab}
						tabs={[
							{
								key: 'active',
								label: 'Active',
								icon: Radio,
								href: tag ? `/events?${tagged.slice(1)}` : '/events',
							},
							{
								key: 'soon',
								label: 'Soon',
								icon: CalendarDays,
								href: `/events?tab=soon${tagged}`,
							},
							{
								key: 'broadcast',
								label: 'Broadcast',
								icon: Podcast,
								href: `/events?tab=broadcast${tagged}`,
							},
						]}
					/>
					<ButtonLink href="/account/events/new">
						<Plus /> Create event
					</ButtonLink>
				</div>
			</header>
			{shown.length ? (
				<EventCards
					events={shown}
					live={(e) =>
						tab === 'broadcast' ? Date.parse(e.StartTime) <= Date.now() : tab === 'active'
					}
				/>
			) : res.loading ? (
				<div role="status" aria-label="Loading events">
					<EventGrid>
						{[0, 1, 2, 3].map((i) => (
							<li key={i}>
								<EventCardSkeleton />
							</li>
						))}
					</EventGrid>
				</div>
			) : res.error ? (
				<ErrorState title="Couldn't load events" error={res.error} onRetry={res.reload} />
			) : (
				<EmptyState icon={CalendarDays}>
					{tab === 'broadcast'
						? `No broadcast events${tag ? ` tagged #${tag}` : ''} right now. Check back soon.`
						: tab === 'active'
							? `No live events${tag ? ` tagged #${tag}` : ''} right now. Soon lists what's coming up.`
							: `Nothing${tag ? ` tagged #${tag}` : ''} coming up.`}
				</EmptyState>
			)}
		</Page>
	)
}
