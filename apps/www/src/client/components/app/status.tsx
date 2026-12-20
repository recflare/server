/**
 * The one status component: a badge with a leading dot, its tone mapped
 * to tokens only. A status is never colour alone: the dot sits beside a word.
 */
import { Tip } from '@/components/app/data'
import { Badge } from '@/components/ui/badge'
import { banEnd } from '@/lib/format'
import { useNow } from '@/lib/hooks'
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'

export type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

const TONE: Record<Tone, string> = {
	success: 'bg-success/10 text-success-foreground',
	warning: 'bg-warning/15 text-warning-foreground',
	danger: 'bg-destructive/10 text-destructive',
	info: 'bg-info/10 text-info-foreground',
	neutral: 'bg-muted text-muted-foreground',
}

export function StatusBadge({
	tone = 'neutral',
	children,
	dot = true,
	pulse,
	className,
	title,
}: {
	tone?: Tone
	children: ReactNode
	/** the leading dot (off for count badges) */
	dot?: boolean
	/** a pulsing dot, for something happening right now */
	pulse?: boolean
	className?: string
	title?: string
}) {
	return (
		<Badge
			variant="outline"
			title={title}
			data-tone={tone}
			className={cn('border-transparent font-sans font-medium', TONE[tone], className)}
		>
			{dot ? (
				<span
					className={cn('size-1.5 shrink-0 rounded-full bg-current', pulse && 'animate-pulse')}
					aria-hidden
				/>
			) : null}
			{children}
		</Badge>
	)
}

/** A Yes/No (or custom) state as a StatusBadge. */
export function StateBadge({
	on,
	yes = 'Yes',
	no = 'No',
}: {
	on: boolean
	yes?: ReactNode
	no?: ReactNode
}) {
	return <StatusBadge tone={on ? 'success' : 'neutral'}>{on ? yes : no}</StatusBadge>
}

/**
 * A ban's end as a badge: "Permanent" / "7d remaining" in red, "Expired 2d
 * ago" muted, the exact local end on hover. Re-reads the clock every minute.
 */
export function BanEndBadge({
	expires,
	className,
}: {
	expires: string | null
	className?: string
}) {
	const end = banEnd(expires, useNow(60_000))
	const badge = (
		<StatusBadge tone={end.state === 'expired' ? 'neutral' : 'danger'} className={className}>
			{expires ? <time dateTime={expires}>{end.label}</time> : end.label}
		</StatusBadge>
	)
	return end.exact ? (
		<Tip content={end.exact}>
			<span className="inline-flex">{badge}</span>
		</Tip>
	) : (
		badge
	)
}

/**
 * A ban's end inside a sentence ("…, 7d remaining."): the same words as BanEndBadge, lower-case
 * "permanently" for no end, the exact local end on hover.
 */
export function BanEndText({ expires }: { expires: string | null }) {
	const end = banEnd(expires, useNow(60_000))
	if (!expires) return <>permanently</>
	return (
		<Tip content={end.exact}>
			<time dateTime={expires} className="underline decoration-dotted underline-offset-2">
				{end.label.replace(/^E/, 'e')}
			</time>
		</Tip>
	)
}
