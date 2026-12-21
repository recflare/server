/**
 * Page structure for both sites: every page is a `Page` that starts
 * with a `PageHeader`; content is grouped in `Section`s (title + description + content) or cards.
 */
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'

/** A page's column: sections `gap-6` apart; `narrow` for long-form text and forms (`max-w-3xl`). */
export function Page({
	children,
	className,
	narrow,
}: {
	children: ReactNode
	className?: string
	narrow?: boolean
}) {
	return (
		<div
			className={cn(
				'grid min-w-0 grid-cols-1 content-start gap-6',
				narrow && 'mx-auto w-full max-w-3xl',
				className
			)}
		>
			{children}
		</div>
	)
}

/**
 * The top of every page: [back] · title + badges · description · actions on the right (they wrap
 * below on phones) · an optional meta row · optional tabs underneath.
 */
export function PageHeader({
	title,
	description,
	badges,
	actions,
	back,
	leading,
	meta,
	tabs,
	size,
	className,
}: {
	title: ReactNode
	description?: ReactNode
	/** status badges beside the title */
	badges?: ReactNode
	/** secondary actions then the one primary action (right on desktop) */
	actions?: ReactNode
	/** a Back link above the title */
	back?: ReactNode
	/** an avatar / icon tile left of the title */
	leading?: ReactNode
	/** a row of facts under the description */
	meta?: ReactNode
	/** line tabs under the header */
	tabs?: ReactNode
	/** `hero`: the player home's larger title */
	size?: 'hero'
	className?: string
}) {
	return (
		<header className={cn('grid min-w-0 grid-cols-1 gap-5 pt-1', className)}>
			{back}
			<div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
				<div className="flex min-w-0 items-start gap-4">
					{leading}
					<div className="grid min-w-0 gap-2">
						<div className="flex min-w-0 flex-wrap items-center gap-3">
							<h1
								data-slot="page-title"
								className={cn(
									'text-4xl leading-none font-extrabold tracking-tighter break-words sm:text-5xl',
									size === 'hero' && 'md:text-6xl'
								)}
							>
								{title}
							</h1>
							{badges}
						</div>
						{description ? (
							<div data-slot="page-description" className="max-w-prose text-muted-foreground">
								{description}
							</div>
						) : null}
					</div>
				</div>
				{actions ? (
					<div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>
				) : null}
			</div>
			{meta ? (
				<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-muted-foreground">
					{meta}
				</div>
			) : null}
			{tabs}
		</header>
	)
}

/** A titled region of a page (no card): title, one line of description, actions on the right. */
export function Section({
	title,
	description,
	actions,
	children,
	className,
	id,
	as: H = 'h2',
}: {
	title: ReactNode
	description?: ReactNode
	actions?: ReactNode
	children?: ReactNode
	className?: string
	id?: string
	as?: 'h2' | 'h3'
}) {
	return (
		<section id={id} className={cn('grid min-w-0 grid-cols-1 gap-4', className)}>
			<div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
				<div className="grid min-w-0 gap-1">
					<H className={cn('font-bold tracking-tight', H === 'h2' ? 'text-2xl' : 'text-lg')}>
						{title}
					</H>
					{description ? (
						<div className="max-w-prose text-sm text-muted-foreground">{description}</div>
					) : null}
				</div>
				{actions ? (
					<div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div>
				) : null}
			</div>
			{children}
		</section>
	)
}
