/**
 * The dashboard's Profile section: the banner as the public
 * profile shows it, and three ways to change it: upload (with a 16:9 crop step), pick one of the
 * player's own photos, or remove it.
 */
import { Check, ImageIcon, Images, ImageUp, Trash2, ZoomIn, ZoomOut } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmButton } from '@/components/app/confirm'
import { EmptyState, ErrorState, ErrorText } from '@/components/app/feedback'
import { Section } from '@/components/app/page'
import { Frame } from '@/components/media'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Skeleton } from '@/components/ui/skeleton'
import { Slider } from '@/components/ui/slider'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { isJpegOrPng } from '@/lib/badge'
import { useConfig } from '@/lib/config'
import { cropRect, exportJpeg } from '@/lib/crop'
import { imageUrl } from '@/lib/domain'
import { cn, localDateTime } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { useSignedIn } from '@/lib/session'

import { Banner, toGridPhotos } from './profile'

import type { KeyboardEvent, PointerEvent } from 'react'

const MAX_BYTES = 8 * 1024 * 1024
const MAX_ZOOM = 4

export function ProfileSection() {
	const { hosts } = useConfig()
	const { account, updateAccount } = useSignedIn()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [cropping, setCropping] = useState<File | null>(null)
	const [picking, setPicking] = useState(false)
	const input = useRef<HTMLInputElement>(null)
	const banner = account.bannerImage || null

	/** Run one change; its failure shows under the preview. */
	const run = async (work: () => Promise<void>) => {
		setPending(true)
		setError(null)
		try {
			await work()
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	const save = async (imageName: string) => {
		const res = await call<{ success?: unknown; error?: unknown }>(
			`${hosts.accounts}/account/me/bannerimage`,
			{
				method: 'PUT',
				auth: true,
				body: { form: { imageName } },
				emptyBadRequest: 'That banner was refused.',
			}
		)
		if (res.success !== true)
			throw new Error(
				typeof res.error === 'string' && res.error ? res.error : 'That banner was refused.'
			)
		updateAccount({ bannerImage: imageName })
	}

	const choose = (el: HTMLInputElement) => {
		const file = el.files?.[0]
		el.value = ''
		if (!file) return
		setError(null)
		if (!isJpegOrPng(file)) return setError('Pick a JPEG or PNG picture.')
		if (file.size > MAX_BYTES) return setError('Pick a picture of 8 MB or less.')
		setCropping(file)
	}

	const upload = (blob: Blob) =>
		run(async () => {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 4 }))
			fd.append('image', blob, 'banner.jpg')
			const up = await call<{ ImageName?: unknown }>(`${hosts.api}/api/images/v4/uploadsaved`, {
				auth: true,
				body: { multipart: fd },
			})
			if (typeof up.ImageName !== 'string' || !up.ImageName)
				throw new Error("The upload didn't return an image name.")
			await save(up.ImageName)
			toast.success('Banner updated')
		})

	return (
		<Section
			className="max-w-3xl"
			title="Banner"
			description="Shown across the top of your public profile. Players in game see it too."
			actions={
				<>
					<Button type="button" disabled={pending} onClick={() => input.current?.click()}>
						<ImageUp /> Upload a banner
					</Button>
					<Button
						type="button"
						variant="outline"
						disabled={pending}
						onClick={() => (setError(null), setPicking(true))}
					>
						<Images /> Choose from my photos
					</Button>
					<ConfirmButton
						size="default"
						disabled={pending || !banner}
						label={
							<>
								<Trash2 /> Remove banner
							</>
						}
						title="Remove your banner?"
						description="Your profile goes back to the plain pattern."
						confirmLabel="Remove banner"
						pendingLabel="Removing…"
						onConfirm={() =>
							run(async () => {
								await save('')
								toast.success('Banner removed')
							})
						}
					/>
				</>
			}
		>
			<div className="grid gap-3">
				<div className="relative" aria-busy={pending}>
					<Banner
						src={imageUrl(hosts.img, banner, 1024)}
						className="aspect-video w-full"
						alt={banner ? 'Your current banner' : undefined}
					/>
					{!banner && !pending ? (
						<p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
							No banner yet
						</p>
					) : null}
					{pending ? (
						<div
							role="status"
							className="absolute inset-0 flex items-center justify-center gap-2 rounded-xl bg-background/70 text-sm"
						>
							<Spinner aria-hidden /> Saving your banner…
						</div>
					) : null}
				</div>
				<ErrorText>{error}</ErrorText>
				<p className="text-xs text-muted-foreground">
					JPEG or PNG, up to 8 MB. You crop it to 16:9 before it&rsquo;s uploaded.
				</p>
				<input
					ref={input}
					type="file"
					accept="image/jpeg,image/png"
					className="hidden"
					aria-label="Choose a banner picture"
					onChange={(e) => choose(e.currentTarget)}
				/>
			</div>
			{cropping ? (
				<CropDialog
					file={cropping}
					onCancel={() => setCropping(null)}
					onCrop={(blob) => {
						setCropping(null)
						void upload(blob)
					}}
				/>
			) : null}
			{picking ? (
				<PhotoPicker
					onCancel={() => setPicking(false)}
					onPick={(imageName) => {
						setPicking(false)
						void run(async () => {
							await save(imageName)
							toast.success('Banner updated')
						})
					}}
				/>
			) : null}
		</Section>
	)
}

/** The crop step: a 16:9 frame over the picture; drag (or arrow keys) to move, zoom to show less. */
export function CropDialog({
	file,
	onCancel,
	onCrop,
	noun = 'banner',
}: {
	file: File
	onCancel: () => void
	onCrop: (blob: Blob) => void
	/** what is being cropped, for the dialog's words */
	noun?: string
}) {
	// Made in the effect (not in state) so a dev-mode remount can't revoke the URL the img uses.
	const [url, setUrl] = useState<string | null>(null)
	useEffect(() => {
		const u = URL.createObjectURL(file)
		setUrl(u)
		return () => URL.revokeObjectURL(u)
	}, [file])
	const img = useRef<HTMLImageElement>(null)
	const frame = useRef<HTMLDivElement>(null)
	const [size, setSize] = useState<{ w: number; h: number } | null>(null)
	const [zoom, setZoom] = useState(1)
	const [centre, setCentre] = useState({ x: 0, y: 0 })
	const [error, setError] = useState<string | null>(null)
	const [busy, setBusy] = useState(false)
	const drag = useRef<{ px: number; py: number; x: number; y: number } | null>(null)
	const rect = size ? cropRect(size.w, size.h, zoom, centre.x, centre.y) : null

	/** Move the centre, kept so the frame stays on the picture. */
	const moveTo = (x: number, y: number, z = zoom) => {
		if (!size) return
		const r = cropRect(size.w, size.h, z, x, y)
		setCentre({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
	}
	const zoomTo = (z: number) => {
		const next = Math.min(MAX_ZOOM, Math.max(1, z))
		setZoom(next)
		moveTo(centre.x, centre.y, next)
	}

	const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
		if (!rect) return
		e.currentTarget.setPointerCapture(e.pointerId)
		drag.current = { px: e.clientX, py: e.clientY, x: centre.x, y: centre.y }
	}
	const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
		const d = drag.current
		const width = frame.current?.getBoundingClientRect().width
		if (!d || !rect || !width) return
		const k = rect.width / width // picture pixels per screen pixel
		moveTo(d.x - (e.clientX - d.px) * k, d.y - (e.clientY - d.py) * k)
	}
	const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
		if (!rect) return
		const step = rect.width * 0.05
		const moves: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step],
		}
		const move = moves[e.key]
		if (move) {
			e.preventDefault()
			moveTo(centre.x + move[0], centre.y + move[1])
		} else if (e.key === '+' || e.key === '=') {
			e.preventDefault()
			zoomTo(zoom + 0.25)
		} else if (e.key === '-') {
			e.preventDefault()
			zoomTo(zoom - 0.25)
		}
	}

	const crop = async () => {
		if (!rect || !img.current) return
		setBusy(true)
		setError(null)
		try {
			onCrop(await exportJpeg(img.current, rect))
		} catch (e) {
			setError(messageOf(e))
			setBusy(false)
		}
	}

	return (
		<Dialog open onOpenChange={(v) => !v && !busy && onCancel()}>
			<DialogContent className="sm:max-w-2xl">
				<DialogHeader>
					<DialogTitle>Crop your {noun}</DialogTitle>
					<DialogDescription>
						Drag the picture to choose what shows, and zoom in to show less of it.
					</DialogDescription>
				</DialogHeader>
				<div
					ref={frame}
					tabIndex={0}
					role="group"
					aria-label={`Crop of the ${noun}. Drag or use the arrow keys to move; plus and minus zoom.`}
					className={cn(
						'relative aspect-video w-full touch-none overflow-hidden rounded-lg bg-muted outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
						rect ? 'cursor-grab active:cursor-grabbing' : null
					)}
					onPointerDown={onPointerDown}
					onPointerMove={onPointerMove}
					onPointerUp={() => (drag.current = null)}
					onPointerCancel={() => (drag.current = null)}
					onKeyDown={onKeyDown}
				>
					{!size && !error ? <Skeleton className="absolute inset-0 rounded-none" /> : null}
					<img
						ref={img}
						src={url ?? undefined}
						alt="The picture you chose"
						draggable={false}
						onLoad={(e) => {
							const { naturalWidth: w, naturalHeight: h } = e.currentTarget
							if (!w || !h) return setError("Couldn't read that picture.")
							setSize({ w, h })
							setCentre({ x: w / 2, y: h / 2 })
						}}
						onError={() => setError("Couldn't read that picture.")}
						className={cn('absolute max-w-none', rect ? null : 'invisible')}
						// style-ok: the picture's place and size inside the frame are computed from the crop
						style={
							rect && size
								? {
										width: `${(size.w / rect.width) * 100}%`,
										left: `${(-rect.x / rect.width) * 100}%`,
										top: `${(-rect.y / rect.height) * 100}%`,
									}
								: undefined
						}
					/>
					{/* the rule-of-thirds guide, as in most croppers */}
					<div
						aria-hidden
						className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 rounded-lg ring-1 ring-background/60 ring-inset"
					>
						{Array.from({ length: 9 }, (_, i) => (
							<span key={i} className="border-r border-b border-background/30" />
						))}
					</div>
				</div>
				<div className="flex items-center gap-3">
					<ZoomOut className="size-4 shrink-0 text-muted-foreground" aria-hidden />
					<Slider
						aria-label="Zoom"
						min={1}
						max={MAX_ZOOM}
						step={0.01}
						value={[zoom]}
						disabled={!rect}
						onValueChange={(v) => zoomTo(v[0] ?? 1)}
					/>
					<ZoomIn className="size-4 shrink-0 text-muted-foreground" aria-hidden />
				</div>
				<ErrorText>{error}</ErrorText>
				<DialogFooter>
					<Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
						Cancel
					</Button>
					<Button type="button" disabled={!rect || busy} onClick={() => void crop()}>
						{busy ? <Spinner aria-hidden /> : null}
						Use this {noun}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

/** Pick one of the player's own photos (the photo grid, in a dialog). */
function PhotoPicker({
	onCancel,
	onPick,
}: {
	onCancel: () => void
	onPick: (imageName: string) => void
}) {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const [chosen, setChosen] = useState<string | null>(null)
	const photos = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/images/v4/player/${account.accountId}`, {
				auth: true,
				signal,
			}).then((r) => toGridPhotos(r, 'SavedImageId')),
		[account.accountId]
	)
	return (
		<Dialog open onOpenChange={(v) => !v && onCancel()}>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>Choose from my photos</DialogTitle>
					<DialogDescription>
						The photo is used as is. Your profile shows it cropped to 16:9.
					</DialogDescription>
				</DialogHeader>
				{photos.loading ? (
					<div role="status" aria-label="Loading" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
						{Array.from({ length: 6 }, (_, i) => (
							<Skeleton key={i} className="aspect-[4/3] rounded-lg" />
						))}
					</div>
				) : photos.error ? (
					<ErrorState
						title="Couldn't load your photos"
						error={photos.error}
						onRetry={photos.reload}
					/>
				) : !photos.data?.length ? (
					<EmptyState icon={ImageIcon} title="No photos yet">
						Photos you take in game appear here.
					</EmptyState>
				) : (
					<ul
						aria-label="Your photos"
						className="grid max-h-96 grid-cols-2 gap-3 overflow-y-auto p-1 sm:grid-cols-3"
					>
						{photos.data.map((p) => {
							const on = chosen === p.imageName
							return (
								<li key={p.id}>
									<button
										type="button"
										aria-pressed={on}
										aria-label={p.createdAt ? `Photo taken ${localDateTime(p.createdAt)}` : 'Photo'}
										onClick={() => setChosen(p.imageName)}
										onDoubleClick={() => onPick(p.imageName)}
										className={cn(
											'relative block w-full rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
											on && 'ring-2 ring-primary'
										)}
									>
										<Frame src={imageUrl(hosts.img, p.imageName, 256)} ratio="4/3" />
										{on ? (
											<span className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground">
												<Check className="size-4" aria-hidden />
											</span>
										) : null}
									</button>
								</li>
							)
						})}
					</ul>
				)}
				<DialogFooter>
					<Button type="button" variant="outline" onClick={onCancel}>
						Cancel
					</Button>
					<Button type="button" disabled={!chosen} onClick={() => chosen && onPick(chosen)}>
						Use as banner
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
