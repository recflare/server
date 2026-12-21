import { ImageOff, Shield } from 'lucide-react'
import { useState } from 'react'

import { StatusBadge } from '@/components/app/status'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDateTime } from '@/lib/format'

import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'

const RATIO: Record<string, string> = {
	'16/9': 'aspect-video',
	'1/1': 'aspect-square',
	'4/3': 'aspect-[4/3]',
}

/**
 * A picture in a fixed-ratio box with `object-cover` ("ImageBox"); a muted
 * placeholder with the kind's icon when there is no picture or it fails to load.
 */
export function ImageBox({
	src,
	ratio = '16/9',
	className,
	fit = 'cover',
	alt = '',
	placeholder: Placeholder = ImageOff,
}: {
	src: string | null
	ratio?: string
	className?: string
	fit?: 'cover' | 'contain'
	alt?: string
	/** icon shown when there is no picture */
	placeholder?: LucideIcon | null
}) {
	const [broken, setBroken] = useState(false)
	const known = RATIO[ratio]
	return (
		<div
			className={cn('relative overflow-hidden rounded-lg bg-muted', known, className)}
			style={known ? undefined : { aspectRatio: ratio }} // style-ok: an uncommon ratio
		>
			{src && !broken ? (
				<img
					src={src}
					alt={alt}
					loading="lazy"
					onError={() => setBroken(true)}
					className={cn('size-full', fit === 'cover' ? 'object-cover' : 'object-contain')}
				/>
			) : (
				<div className="flex size-full items-center justify-center text-muted-foreground">
					{Placeholder ? <Placeholder className="size-6 opacity-60" aria-hidden /> : null}
				</div>
			)}
		</div>
	)
}

/** The older name of `ImageBox`. */
export const Frame = ImageBox

/** The original picture in a dialog; it's requested only while the dialog is open. */
export function ImageDialog({
	imageName,
	open,
	onOpenChange,
	caption,
}: {
	imageName: string
	open: boolean
	onOpenChange: (v: boolean) => void
	caption?: ReactNode
}) {
	const { hosts } = useConfig()
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="gap-3 p-3 sm:max-w-4xl sm:p-4">
				<DialogTitle className="sr-only">Photo</DialogTitle>
				{open ? (
					<img
						src={imageUrl(hosts.img, imageName) ?? ''}
						alt=""
						className="max-h-[75dvh] w-full rounded-md bg-muted object-contain"
					/>
				) : null}
				<DialogDescription render={<div />}>{caption}</DialogDescription>
			</DialogContent>
		</Dialog>
	)
}

export interface GridPhoto {
	id: number
	imageName: string
	createdAt?: string
	cheerCount?: number
	accessibility?: number
	/** moderation has fixed its privacy */
	locked?: boolean
}

/**
 * Photo grid. `actions` adds controls under the open photo (an owner's privacy and
 * delete); `close` shuts the dialog.
 */
export function PhotoGrid({
	photos,
	actions,
}: {
	photos: GridPhoto[]
	actions?: (photo: GridPhoto, close: () => void) => ReactNode
}) {
	const { hosts } = useConfig()
	// the open photo is looked up by id, so an edit to the list shows in the dialog at once
	const [openId, setOpenId] = useState<number | null>(null)
	const open = photos.find((p) => p.id === openId) ?? null
	const setOpen = (p: GridPhoto | null) => setOpenId(p ? p.id : null)
	return (
		<>
			<ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
				{photos.map((p) => (
					<li key={p.id}>
						<button
							type="button"
							onClick={() => setOpen(p)}
							className="group relative block w-full rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
							aria-label="Open photo"
						>
							<Frame
								src={imageUrl(hosts.img, p.imageName, 256)}
								ratio="4/3"
								className="transition-opacity group-hover:opacity-90"
							/>
							{p.accessibility !== undefined && p.accessibility !== 1 ? (
								<StatusBadge className="absolute top-2 left-2 bg-background/90">
									Private
								</StatusBadge>
							) : null}
						</button>
					</li>
				))}
			</ul>
			{open ? (
				<ImageDialog
					imageName={open.imageName}
					open
					onOpenChange={(v) => !v && setOpen(null)}
					caption={
						actions ? (
							<span className="grid gap-3">
								{open.createdAt ? <span>Taken {localDateTime(open.createdAt)}</span> : null}
								{actions(open, () => setOpen(null))}
							</span>
						) : open.createdAt ? (
							`Taken ${localDateTime(open.createdAt)}`
						) : null
					}
				/>
			) : null}
		</>
	)
}

/** The small "Staff" card staff see on public pages. */
export function StaffNotice({
	href,
	children,
	className,
}: {
	href: string
	children: ReactNode
	className?: string
}) {
	return (
		<Card className={cn('border-dashed', className)}>
			<CardHeader>
				<CardTitle className="flex items-center gap-2 text-sm">
					<Shield className="size-4 text-primary" /> Staff
				</CardTitle>
				<CardDescription>{children}</CardDescription>
			</CardHeader>
			<CardContent>
				<Button asChild size="sm" variant="outline">
					<a href={href}>Open on the staff site</a>
				</Button>
			</CardContent>
		</Card>
	)
}
