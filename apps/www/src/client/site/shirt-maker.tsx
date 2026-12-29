/**
 * Shirt maker (the dashboard's Shirt maker section, ported from the previous client): make a custom
 * shirt from pictures.
 *
 * The game builds a shirt from three things the client already sends to
 * `POST /api/customAvatarItems/v1` (api): a base item and colour, a 1024 x 1024 transparent
 * `design` PNG, and a `thumbnail`. The design holds the template's front and back side by side,
 * scaled to the width of the square (placed as GAME_BOX says), with nothing outside the shirt's
 * shape. Nothing on a server turns pictures into that, so this page does it in the browser with a
 * canvas and posts the same request. The shirt exists, owned by the signed-in player, when that
 * answers.
 *
 * The thumbnail the game sends is a 3D render. A flat picture of the front stands in for it here.
 */
import { Download, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Callout, ErrorText, Loading, SuccessText } from '@/components/app/feedback'
import { CheckRow } from '@/components/app/fields'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Slider } from '@/components/ui/slider'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { Link } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

import type { FormEvent } from 'react'

/** `public/shirt-template.png`: the cut-out sheet. Opaque outside the shirt, clear inside. */
const TEMPLATE_URL = '/shirt-template.png'
const TEMPLATE_W = 1331
const TEMPLATE_H = 1000
/** The saved design is a square. */
const DESIGN_SIZE = 1024
const MAX_FILE_BYTES = 12 * 1024 * 1024
/** `MIN_PLAYER_ITEM_PRICE` and `MAX_PLAYER_ITEM_PRICE` in api. */
const MIN_PRICE = 100
const MAX_PRICE = 1000

type Area = 'game' | 'both' | 'front' | 'back'
type Fit = 'fit' | 'fill' | 'stretch'

interface Box {
	x: number
	y: number
	w: number
	h: number
}

/**
 * Where the saved design's square sits on the sheet, in sheet pixels: as wide as the sheet, a
 * little left of and above where centring it would put it. Fitted to a finished design by
 * matching its outline to the sheet's.
 */
const GAME_BOX: Box = { x: -4, y: -177.5, w: TEMPLATE_W, h: TEMPLATE_W }

/** Where each part of the template sheet sits, in template pixels. */
const BOXES: Record<Area, Box> = {
	game: GAME_BOX,
	both: { x: 0, y: 0, w: TEMPLATE_W, h: TEMPLATE_H },
	front: { x: 0, y: 0, w: 669, h: TEMPLATE_H },
	back: { x: 674, y: 0, w: TEMPLATE_W - 674, h: TEMPLATE_H },
}

const AREAS: Array<{ area: Area; label: string; hint: string; exact?: boolean }> = [
	{
		area: 'game',
		label: 'Game design',
		hint: "A finished square game design, like the one on a shirt's page. It's used as is. The other pictures draw over it.",
		exact: true,
	},
	{
		area: 'both',
		label: 'Both sides',
		hint: 'One picture already laid out on the template, front and back together.',
	},
	{ area: 'front', label: 'Front', hint: 'Drawn over "Both sides".' },
	{ area: 'back', label: 'Back', hint: 'Drawn over "Both sides".' },
]

interface Layer {
	image: HTMLImageElement | null
	name: string
	fit: Fit
	/** 0.2 to 3, on top of the fit. */
	zoom: number
	/** Shifts, as a percentage of the area's width and height. */
	x: number
	y: number
}

const emptyLayer = (area: Area): Layer => ({
	image: null,
	name: '',
	// A game design fills its square exactly.
	fit: area === 'game' ? 'stretch' : 'fit',
	zoom: 1,
	x: 0,
	y: 0,
})

type Layers = Record<Area, Layer>

const ORDER: Area[] = ['game', 'both', 'front', 'back']

function loadImage(src: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image()
		image.onload = () => resolve(image)
		image.onerror = () => reject(new Error('That file could not be read as a picture.'))
		image.src = src
	})
}

async function loadFile(file: File): Promise<HTMLImageElement> {
	if (file.size > MAX_FILE_BYTES) throw new Error('That picture is over 12 MB.')
	const url = URL.createObjectURL(file)
	try {
		return await loadImage(url)
	} finally {
		URL.revokeObjectURL(url)
	}
}

function newCanvas(width: number, height: number) {
	const canvas = document.createElement('canvas')
	canvas.width = width
	canvas.height = height
	const ctx = canvas.getContext('2d')
	if (!ctx) throw new Error("This browser can't draw the shirt.")
	ctx.imageSmoothingQuality = 'high'
	return { canvas, ctx }
}

/** Where a picture lands in its area: the scale from the fit, then the zoom and the shifts. */
export function layerRect(
	box: Box,
	w: number,
	h: number,
	layer: Pick<Layer, 'fit' | 'zoom' | 'x' | 'y'>
) {
	let scaleX = box.w / w
	let scaleY = box.h / h
	if (layer.fit !== 'stretch') {
		const scale = (layer.fit === 'fit' ? Math.min : Math.max)(scaleX, scaleY)
		scaleX = scale
		scaleY = scale
	}
	const dw = w * scaleX * layer.zoom
	const dh = h * scaleY * layer.zoom
	return {
		dx: box.x + (box.w - dw) / 2 + (layer.x / 100) * box.w,
		dy: box.y + (box.h - dh) / 2 + (layer.y / 100) * box.h,
		dw,
		dh,
	}
}

/** Draw one picture into its area of the template sheet, cut off at the area's edge. */
function drawLayer(ctx: CanvasRenderingContext2D, area: Area, layer: Layer) {
	const image = layer.image
	if (!image) return
	const box = BOXES[area]
	const { dx, dy, dw, dh } = layerRect(box, image.naturalWidth, image.naturalHeight, layer)
	ctx.save()
	ctx.beginPath()
	ctx.rect(box.x, box.y, box.w, box.h)
	ctx.clip()
	ctx.drawImage(image, dx, dy, dw, dh)
	ctx.restore()
}

/** Offsets the sheet is erased at again to trim the edge by 5 pixels all round. */
const EDGE_TRIM = [
	[-5, 0],
	[5, 0],
	[0, -5],
	[0, 5],
	[-4, -4],
	[4, -4],
	[-4, 4],
	[4, 4],
	[-5, -2],
	[5, -2],
	[-5, 2],
	[5, 2],
	[-2, -5],
	[2, -5],
	[-2, 5],
	[2, 5],
] as const

/**
 * The template sheet with the pictures on it, cut to the shirt's shape. `base` fills what the
 * pictures leave clear, or null leaves it transparent, as the saved design must be.
 */
function paintSheet(
	ctx: CanvasRenderingContext2D,
	template: HTMLImageElement,
	layers: Layers,
	base: string | null
) {
	ctx.clearRect(0, 0, TEMPLATE_W, TEMPLATE_H)
	if (base) {
		ctx.fillStyle = base
		ctx.fillRect(0, 0, TEMPLATE_W, TEMPLATE_H)
	}
	for (const area of ORDER) drawLayer(ctx, area, layers[area])
	// The sheet is opaque outside the shirt: erasing under it leaves only the shirt's shape.
	ctx.globalCompositeOperation = 'destination-out'
	ctx.drawImage(template, 0, 0, TEMPLATE_W, TEMPLATE_H)
	// The shirt colour only shows in the preview and thumbnail (the saved design has none). There
	// it would peek out as a thin fringe where a finished design's outline sits just inside the
	// sheet's, so those two also trim 5 pixels off the edge. The saved design is not trimmed.
	if (base) for (const [x, y] of EDGE_TRIM) ctx.drawImage(template, x, y, TEMPLATE_W, TEMPLATE_H)
	ctx.globalCompositeOperation = 'source-over'
}

/** The 1024 x 1024 design: the sheet, scaled to the square's width and placed by GAME_BOX. */
function designCanvas(template: HTMLImageElement, layers: Layers) {
	// A game design on its own goes out untouched, not redrawn through the sheet.
	const alone = ORDER.every((area) => area === 'game' || !layers[area].image)
	if (alone && layers.game.image) {
		const exact = newCanvas(DESIGN_SIZE, DESIGN_SIZE)
		exact.ctx.drawImage(layers.game.image, 0, 0, DESIGN_SIZE, DESIGN_SIZE)
		return exact.canvas
	}
	const sheet = newCanvas(TEMPLATE_W, TEMPLATE_H)
	paintSheet(sheet.ctx, template, layers, null)
	const out = newCanvas(DESIGN_SIZE, DESIGN_SIZE)
	const scale = DESIGN_SIZE / GAME_BOX.w
	out.ctx.drawImage(
		sheet.canvas,
		-GAME_BOX.x * scale,
		-GAME_BOX.y * scale,
		TEMPLATE_W * scale,
		TEMPLATE_H * scale
	)
	return out.canvas
}

/** A flat stand-in for the thumbnail: the front, on the base colour, centred in a square. */
function thumbnailCanvas(template: HTMLImageElement, layers: Layers, base: string) {
	const sheet = newCanvas(TEMPLATE_W, TEMPLATE_H)
	paintSheet(sheet.ctx, template, layers, base)
	const front = BOXES.front
	const out = newCanvas(DESIGN_SIZE, DESIGN_SIZE)
	const height = Math.round(DESIGN_SIZE * 0.92)
	const width = Math.round((front.w / front.h) * height)
	out.ctx.drawImage(
		sheet.canvas,
		front.x,
		front.y,
		front.w,
		front.h,
		Math.round((DESIGN_SIZE - width) / 2),
		Math.round((DESIGN_SIZE - height) / 2),
		width,
		height
	)
	return out.canvas
}

function toPng(canvas: HTMLCanvasElement): Promise<Blob> {
	return new Promise((resolve, reject) =>
		canvas.toBlob(
			(blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be saved.'))),
			'image/png'
		)
	)
}

const HEX = /^#[0-9a-f]{6}$/i
/** Canvas paint and the colour input's starting value: pixel data, not styling. */
const WHITE = '#ffffff' // style-ok

/** A square picture is more likely a finished game design than art drawn on the template. */
const looksLikeGameDesign = (image: HTMLImageElement) => {
	const ratio = image.naturalWidth / image.naturalHeight
	return ratio > 0.95 && ratio < 1.05
}

/** The price a player may set: free, or between the two limits. Null when it is neither. */
export function shirtPrice(raw: string): number | null {
	const cost = Number(raw)
	if (!Number.isInteger(cost) || cost < 0) return null
	if (cost > 0 && (cost < MIN_PRICE || cost > MAX_PRICE)) return null
	return cost
}

interface ShirtItem {
	CustomAvatarItemId: string
	Name: string
	BaseAvatarItemId?: number | null
	BaseAvatarItemColor?: string | null
	DesignFilename?: string | null
}

interface Access {
	granted: boolean
	avatar: boolean
}

/**
 * The shirt maker, for accounts with Avatar Studio access (what `/api/studio-access` reports).
 * That is a courtesy that hides the form and nothing more: a shirt is made through the route the
 * game's own clothing customizer posts to for every player.
 */
export function ShirtMakerSection() {
	const { account } = useSignedIn()
	const [access, setAccess] = useState<Access | null>(null)

	useEffect(() => {
		let live = true
		call<Access>('/api/studio-access', { auth: true })
			.then((a) => live && setAccess(a))
			.catch(() => live && setAccess({ granted: false, avatar: false }))
		return () => {
			live = false
		}
	}, [account.accountId])

	if (access === null) return <Loading />
	if (!access.granted || !access.avatar) {
		return (
			<Callout title="The shirt maker needs Avatar Studio access">
				This account doesn&apos;t have it yet. Ask staff to add you, and check the{' '}
				<Link href="/settings/recroomstudio">Studio access</Link> page.
			</Callout>
		)
	}
	return <ShirtMakerForm accountId={account.accountId} />
}

function ShirtMakerForm({ accountId }: { accountId: number }) {
	const { hosts } = useConfig()
	const [template, setTemplate] = useState<HTMLImageElement | null>(null)
	const [templateError, setTemplateError] = useState('')
	const [layers, setLayers] = useState<Layers>({
		game: emptyLayer('game'),
		both: emptyLayer('both'),
		front: emptyLayer('front'),
		back: emptyLayer('back'),
	})
	const [name, setName] = useState('')
	const [description, setDescription] = useState('')
	const [price, setPrice] = useState('0')
	const [baseId, setBaseId] = useState('')
	const [baseColor, setBaseColor] = useState(WHITE)
	const [publishNow, setPublishNow] = useState(true)
	const [baseFound, setBaseFound] = useState<boolean | null>(null)
	const [made, setMade] = useState<ShirtItem | null>(null)
	const [pickError, setPickError] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const preview = useRef<HTMLCanvasElement>(null)

	useEffect(() => {
		loadImage(TEMPLATE_URL).then(setTemplate, () =>
			setTemplateError('The shirt template could not be loaded. Reload the page.')
		)
	}, [])

	// The base item is whatever the game uses for a shirt, which nothing on the server says: it is
	// copied from a shirt this account has already made.
	useEffect(() => {
		let stale = false
		void (async () => {
			let found = false
			try {
				const page = await call<{ Results?: ShirtItem[] }>(
					`${hosts.api}/api/customAvatarItems/v2/fromCreator/${accountId}`,
					{ auth: true }
				)
				const own = (page.Results ?? []).find(
					(item) => typeof item.BaseAvatarItemId === 'number' && item.DesignFilename
				)
				if (own && !stale) {
					found = true
					setBaseId(String(own.BaseAvatarItemId))
					if (own.BaseAvatarItemColor && HEX.test(own.BaseAvatarItemColor)) {
						setBaseColor(own.BaseAvatarItemColor.toLowerCase())
					}
				}
			} catch {
				// No shirt found reads the same as none made: the id can be typed in.
			}
			if (!stale) setBaseFound(found)
		})()
		return () => {
			stale = true
		}
	}, [accountId, hosts.api])

	useEffect(() => {
		const canvas = preview.current
		if (!canvas || !template) return
		const ctx = canvas.getContext('2d')
		if (ctx) paintSheet(ctx, template, layers, baseColor)
	}, [template, layers, baseColor])

	const change = (area: Area, patch: Partial<Layer>) =>
		setLayers((current) => ({ ...current, [area]: { ...current[area], ...patch } }))

	const hasPicture = ORDER.some((area) => layers[area].image)

	const downloadTemplate = async () => {
		if (!template) return
		try {
			const { canvas, ctx } = newCanvas(TEMPLATE_W, TEMPLATE_H)
			ctx.fillStyle = WHITE
			ctx.fillRect(0, 0, TEMPLATE_W, TEMPLATE_H)
			ctx.globalCompositeOperation = 'destination-out'
			ctx.drawImage(template, 0, 0, TEMPLATE_W, TEMPLATE_H)
			const url = URL.createObjectURL(await toPng(canvas))
			const link = document.createElement('a')
			link.href = url
			link.download = 'shirt-template.png'
			link.click()
			URL.revokeObjectURL(url)
		} catch (err) {
			setPickError(messageOf(err))
		}
	}

	const pickFile = async (area: Area, file: File | undefined) => {
		if (!file) return
		setPickError('')
		try {
			change(area, { image: await loadFile(file), name: file.name })
		} catch (err) {
			setPickError(messageOf(err))
		}
	}

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || !template) return
		setError(null)
		setMade(null)
		const id = Number(baseId)
		const cost = shirtPrice(price)
		if (!hasPicture) return setError('Add a picture first.')
		if (name.trim() === '') return setError('Give the shirt a name.')
		if (baseId === '' || !Number.isInteger(id) || id < 0) return setError('Enter the base item id.')
		if (cost === null) return setError(`The price is 0, or ${MIN_PRICE} to ${MAX_PRICE} tokens.`)
		setPending(true)
		try {
			const [design, thumbnail] = await Promise.all([
				toPng(designCanvas(template, layers)),
				toPng(thumbnailCanvas(template, layers, baseColor)),
			])
			const form = new FormData()
			form.set(
				'metadata',
				JSON.stringify({
					Name: name.trim(),
					Description: description.trim(),
					Price: cost,
					BaseAvatarItemId: id,
					BaseAvatarItemColor: baseColor.toUpperCase(),
					// 1 is what published shirts carry; a private one is published later from its page.
					Accessibility: publishNow ? 1 : 0,
				})
			)
			form.set('thumbnailImage', thumbnail, 'thumbnail.png')
			form.set('design', design, 'design.png')
			const res = await call<{ Value: ShirtItem | null; Success: boolean; Error: string | null }>(
				`${hosts.api}/api/customAvatarItems/v1`,
				{ auth: true, body: { multipart: form } }
			)
			if (!res.Success || !res.Value) throw new Error(res.Error ?? 'The shirt could not be made.')
			setMade(res.Value)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_24rem]">
			<div className="grid gap-6">
				<Card>
					<CardContent className="grid gap-4">
						<div className="flex flex-wrap items-center justify-between gap-3">
							<p className="text-sm text-muted-foreground">
								The preview shows the shirt sheet: front on the left, back on the right.
							</p>
							<Button
								type="button"
								variant="outline"
								disabled={!template}
								onClick={() => void downloadTemplate()}
							>
								<Download /> Download the template
							</Button>
						</div>
						<canvas
							ref={preview}
							width={TEMPLATE_W}
							height={TEMPLATE_H}
							aria-label="Shirt preview"
							className="h-auto w-full rounded-2xl bg-muted"
						/>
						<ErrorText>{templateError || pickError}</ErrorText>
					</CardContent>
				</Card>

				{AREAS.map(({ area, label, hint, exact }) => {
					const layer = layers[area]
					return (
						<Card key={area}>
							<CardContent className="grid gap-4">
								<div className="grid gap-1">
									<h2 className="text-lg font-bold">{label}</h2>
									<p className="text-sm text-muted-foreground">{hint}</p>
								</div>
								{area === 'both' && layer.image && looksLikeGameDesign(layer.image) ? (
									<Callout variant="warning" title="This picture looks like a finished game design">
										It's square, so here it would shrink and sit in the wrong place.{' '}
										<Button
											type="button"
											variant="outline"
											size="sm"
											onClick={() => {
												const image = layer.image
												setLayers((current) => ({
													...current,
													game: { ...emptyLayer('game'), image, name: layer.name },
													both: emptyLayer('both'),
												}))
											}}
										>
											Use it as a game design
										</Button>
									</Callout>
								) : null}
								<FieldGroup className="gap-4">
									<Field>
										<FieldLabel htmlFor={`shirt-file-${area}`}>Picture</FieldLabel>
										<Input
											id={`shirt-file-${area}`}
											type="file"
											accept="image/png,image/jpeg,image/webp,image/gif"
											onChange={(e) => void pickFile(area, e.target.files?.[0])}
										/>
									</Field>
									{layer.image && !exact ? (
										<>
											<Field>
												<FieldLabel htmlFor={`shirt-fit-${area}`}>Fit</FieldLabel>
												<Select
													value={layer.fit}
													onValueChange={(v) => change(area, { fit: v as Fit })}
												>
													<SelectTrigger id={`shirt-fit-${area}`} className="w-48">
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														<SelectItem value="fit">Fit inside</SelectItem>
														<SelectItem value="fill">Fill and crop</SelectItem>
														<SelectItem value="stretch">Stretch</SelectItem>
													</SelectContent>
												</Select>
											</Field>
											<Field>
												<FieldLabel>Size</FieldLabel>
												<Slider
													aria-label={`${label} size`}
													min={0.2}
													max={3}
													step={0.01}
													value={[layer.zoom]}
													onValueChange={([v]) => change(area, { zoom: v ?? 1 })}
												/>
											</Field>
											<Field>
												<FieldLabel>Left and right</FieldLabel>
												<Slider
													aria-label={`${label} left and right`}
													min={-100}
													max={100}
													step={1}
													value={[layer.x]}
													onValueChange={([v]) => change(area, { x: v ?? 0 })}
												/>
											</Field>
											<Field>
												<FieldLabel>Up and down</FieldLabel>
												<Slider
													aria-label={`${label} up and down`}
													min={-100}
													max={100}
													step={1}
													value={[layer.y]}
													onValueChange={([v]) => change(area, { y: v ?? 0 })}
												/>
											</Field>
										</>
									) : null}
									{layer.image ? (
										<div>
											<Button
												type="button"
												variant="ghost"
												onClick={() => change(area, emptyLayer(area))}
											>
												<Trash2 /> Remove {layer.name}
											</Button>
										</div>
									) : null}
								</FieldGroup>
							</CardContent>
						</Card>
					)
				})}
			</div>

			<Card className="xl:sticky xl:top-24">
				<CardContent>
					<form onSubmit={(e) => void submit(e)}>
						<FieldGroup className="gap-4">
							<Field>
								<FieldLabel htmlFor="shirt-name">Name</FieldLabel>
								<Input
									id="shirt-name"
									value={name}
									maxLength={64}
									required
									onChange={(e) => setName(e.target.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="shirt-description">Description</FieldLabel>
								<Input
									id="shirt-description"
									value={description}
									maxLength={200}
									onChange={(e) => setDescription(e.target.value)}
								/>
							</Field>
							<Field>
								<FieldLabel htmlFor="shirt-price">Price in tokens</FieldLabel>
								<Input
									id="shirt-price"
									type="number"
									min={0}
									max={MAX_PRICE}
									step={1}
									value={price}
									onChange={(e) => setPrice(e.target.value)}
								/>
								<FieldDescription className="text-xs">
									0 is free. Selling ({MIN_PRICE} to {MAX_PRICE}) needs Rec Room Plus.
								</FieldDescription>
							</Field>
							<Field>
								<FieldLabel htmlFor="shirt-colour">Shirt colour</FieldLabel>
								<input
									id="shirt-colour"
									type="color"
									value={baseColor}
									onChange={(e) => setBaseColor(e.target.value)}
									className="h-10 w-16 cursor-pointer rounded-xl border border-input bg-transparent p-1"
								/>
								<FieldDescription className="text-xs">
									Shows where your picture is see-through.
								</FieldDescription>
							</Field>
							{baseFound === false ? (
								<Field>
									<FieldLabel htmlFor="shirt-base">Base item id</FieldLabel>
									<Input
										id="shirt-base"
										type="number"
										min={0}
										step={1}
										value={baseId}
										onChange={(e) => setBaseId(e.target.value)}
									/>
									<FieldDescription className="text-xs">
										No shirt of yours to copy from. Make one in the game&apos;s clothing customizer
										and reload, or enter the id.
									</FieldDescription>
								</Field>
							) : null}
							<CheckRow
								label="Publish it now, so it shows in the store"
								checked={publishNow}
								onCheckedChange={setPublishNow}
							/>
							<ErrorText>{error}</ErrorText>
							{made ? (
								<SuccessText>
									Your shirt is made.{' '}
									<Link href={`/d/store/customavataritem/${made.CustomAvatarItemId}`}>
										Open {made.Name}
									</Link>
								</SuccessText>
							) : null}
							<Button
								type="submit"
								disabled={pending || !template || !hasPicture || baseFound === null}
							>
								{pending ? <Spinner /> : null}
								{pending ? 'Making…' : 'Make shirt'}
							</Button>
							{publishNow ? null : (
								<p className="text-xs text-muted-foreground">
									It starts private. Publish it from its page when you want to sell or share it.
								</p>
							)}
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</div>
	)
}
