import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'

/**
 * Classes for a section that runs edge to edge, flush under the site header: it breaks out of the
 * page column and cancels the column's top padding. Pair with `FadeBackdrop`.
 */
export const BLEED =
	'relative left-1/2 isolate -mt-6 w-screen -translate-x-1/2 text-scrim-foreground md:-mt-10'

/**
 * A picture behind a bleed section's content, on a dark scrim, dissolving into the page below (the
 * `fade-out-b` mask in styles.css: eased, so no edge shows). `children` is drawn when there is no
 * picture.
 */
export function FadeBackdrop({
	src,
	imageKey,
	className,
	children,
}: {
	src: string | null
	/** changes when the picture does, so the new one fades in */
	imageKey?: string | number
	className?: string
	children?: ReactNode
}) {
	return (
		<div className={cn('fade-out-b absolute inset-0 -z-10', className)}>
			<div className="absolute inset-0 bg-scrim" />
			{src ? (
				<img
					key={imageKey}
					src={src}
					alt=""
					className="absolute inset-0 size-full animate-in object-cover duration-1000 fade-in motion-reduce:animate-none"
				/>
			) : (
				children
			)}
			<div className="absolute inset-0 bg-scrim/25" />
			<div className="absolute inset-0 bg-linear-to-r from-scrim/85 via-scrim/30 to-transparent" />
		</div>
	)
}
