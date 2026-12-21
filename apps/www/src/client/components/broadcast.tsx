import { Podcast } from 'lucide-react'

import { cn } from '@/lib/utils'

/**
 * The broadcast fields every event read carries (the record and the base projection both
 * keep them). `Default…` is who may broadcast, `CanRequest…` who may ask to; each is the
 * client's permission enum (None 0, RoomOwners 256, All 2147483647), so only "above 0"
 * means anything.
 */
export interface BroadcastFields {
	IsMultiInstance?: boolean
	DefaultBroadcastPermissions?: number
	CanRequestBroadcastPermissions?: number
	BroadcastingRoomInstanceId?: number | string | null
}

/**
 * An event with broadcast on: it runs in several room copies (multi-instance), and its host
 * either lets someone broadcast or take requests, or a broadcast is running right now.
 */
export function isBroadcastEvent(e: BroadcastFields): boolean {
	if (!e.IsMultiInstance) return false
	return (
		(e.DefaultBroadcastPermissions ?? 0) > 0 ||
		(e.CanRequestBroadcastPermissions ?? 0) > 0 ||
		(e.BroadcastingRoomInstanceId ?? null) !== null
	)
}

/** A small orange "Broadcast" mark; the word is there for screen readers and tooltips. */
export function BroadcastBadge({
	className,
	label = false,
}: {
	className?: string
	/** show the word next to the icon */
	label?: boolean
}) {
	return (
		<span
			title="Broadcast event"
			className={cn(
				'inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-1 text-xs font-medium text-primary ring-1 ring-primary/30 backdrop-blur',
				className
			)}
		>
			<Podcast className="size-3.5" aria-hidden />
			{label ? <span>Broadcast</span> : <span className="sr-only">Broadcast</span>}
		</span>
	)
}

/** The banner on a broadcast event's page. */
export function BroadcastBanner({ className }: { className?: string }) {
	return (
		<aside
			aria-label="Broadcast event"
			className={cn(
				'flex w-full max-w-2xl items-center gap-4 rounded-2xl bg-background/80 p-4 text-foreground shadow-xs ring-1 ring-primary/40 backdrop-blur-xl',
				className
			)}
		>
			<span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary text-primary-foreground">
				<Podcast className="size-6" aria-hidden />
			</span>
			<div className="grid gap-0.5">
				<p className="font-display text-base font-semibold">Broadcast event</p>
				<p className="text-sm text-muted-foreground">
					This event runs in several copies of the room, and the host can broadcast to all of them.
				</p>
			</div>
		</aside>
	)
}
