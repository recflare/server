import { Check, Coins, Copy } from 'lucide-react'
import { useState } from 'react'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { compact, localDateTime, relativeTime } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'

/** A player's round picture with an initials fallback. */
export function PlayerAvatar({
	src,
	name,
	className,
}: {
	src?: string | null
	name?: string | null
	className?: string
}) {
	const initials = (name ?? '')
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]!.toUpperCase())
		.join('')
	return (
		<Avatar className={cn('size-9', className)}>
			{src ? <AvatarImage src={src} alt="" className="object-cover" /> : null}
			<AvatarFallback className="text-xs font-medium">{initials || '?'}</AvatarFallback>
		</Avatar>
	)
}

/** A definition list of facts. */
export function Facts({ items }: { items: Array<[ReactNode, ReactNode]> }) {
	return (
		<dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
			{items.map(([k, v], i) => (
				<div key={i} className="contents">
					<dt className="text-muted-foreground">{k}</dt>
					<dd className="min-w-0 break-words">{v}</dd>
				</div>
			))}
		</dl>
	)
}

/** Hover/focus text for `children` (shadcn Tooltip). */
export function Tip({ content, children }: { content: ReactNode; children: ReactNode }) {
	if (content === null || content === undefined || content === '') return <>{children}</>
	return (
		<Tooltip>
			<TooltipTrigger asChild>{children}</TooltipTrigger>
			<TooltipContent className="max-w-xs text-balance">{content}</TooltipContent>
		</Tooltip>
	)
}

/** "3h ago" with the exact local date-time on hover; a dash when unknown. */
export function RelativeTime({
	iso,
	className,
}: {
	iso: string | null | undefined
	className?: string
}) {
	const rel = iso ? relativeTime(iso) : ''
	if (!rel) return <span className={cn('text-muted-foreground', className)}>—</span>
	return (
		<Tip content={localDateTime(iso)}>
			<time dateTime={iso ?? undefined} className={cn('whitespace-nowrap', className)}>
				{rel}
			</time>
		</Tip>
	)
}

/** A token amount: the Coins icon and the grouped number ("12,500"); `compact` shows 12.5K. */
export function TokenAmount({
	value,
	compact: short,
	className,
	unit,
}: {
	value: number
	compact?: boolean
	className?: string
	/** add the word "tokens" after the number */
	unit?: boolean
}) {
	const text = short ? compact(value) : value.toLocaleString()
	const body = (
		<span className={cn('inline-flex items-center gap-1 tabular-nums', className)}>
			<Coins className="size-[0.85em] shrink-0 text-muted-foreground" aria-hidden />
			{text}
			{unit ? ' tokens' : null}
		</span>
	)
	return short && text !== value.toLocaleString() ? (
		<Tip content={`${value.toLocaleString()} tokens`}>{body}</Tip>
	) : (
		body
	)
}

/** An icon button that copies `value` (Tooltip + aria-label; says "Copied" for a moment). */
export function CopyButton({
	value,
	label = 'Copy',
	className,
	children,
}: {
	value: string
	label?: string
	className?: string
	/** show text beside the icon (e.g. the id itself) */
	children?: ReactNode
}) {
	const [copied, setCopied] = useState(false)
	const copy = () =>
		void navigator.clipboard?.writeText(value).then(() => {
			setCopied(true)
			window.setTimeout(() => setCopied(false), 1200)
		})
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					type="button"
					variant={children ? 'outline' : 'ghost'}
					size={children ? 'sm' : 'icon-sm'}
					aria-label={label}
					className={cn(
						children && 'h-6 gap-1 px-1.5 font-mono text-xs text-muted-foreground',
						className
					)}
					onClick={copy}
				>
					{children}
					{copied ? <Check /> : <Copy />}
				</Button>
			</TooltipTrigger>
			<TooltipContent>{copied ? 'Copied' : label}</TooltipContent>
		</Tooltip>
	)
}
