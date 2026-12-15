import { useEffect, useRef, useState } from 'react'

import { call, useAction, where } from './api'

import type { CustomAvatarItem } from '../../../api/src/custom-avatar-items-db'

/**
 * Make a custom shirt from pictures, and publish it straight away.
 *
 * The game builds a shirt from three things the client already sends to
 * `POST /api/customAvatarItems/v1` (api): a base item and colour, a 1024 x 1024 transparent
 * `design` PNG, and a `thumbnail`. The design holds the template's front and back side by
 * side, scaled to the width of the square (placed as GAME_BOX says), with nothing outside
 * the shirt's shape (measured off a finished design). Nothing on a server turns pictures into
 * that, so this page does it in the browser with a canvas and posts the same request. The
 * shirt exists, owned by the signed-in player, when that answers.
 *
 * The thumbnail the game sends is a 3D render. A flat picture of the front stands in for it
 * here.
 */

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
 * Where the saved design's square sits on the sheet, in sheet pixels: as wide as the sheet,
 * a little left of and above where centring it would put it. Fitted to a finished design (a
 * jersey) by matching its outline to the sheet's, which overlap 99% here against 96% with
 * the square centred.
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
		hint: 'A picture that is already a finished game design: the square one the game saves, like the one a shirt’s page shows. It is used exactly as it is, so there is nothing to fit. The others draw over it.',
		exact: true,
	},
	{
		area: 'both',
		label: 'Both sides',
		hint: 'One picture already laid out on the template, front and back together.',
	},
	{ area: 'front', label: 'Front', hint: 'Drawn over “Both sides”.' },
	{ area: 'back', label: 'Back', hint: 'Drawn over “Both sides”.' },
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
	if (!ctx) throw new Error('This browser can’t draw the shirt.')
	ctx.imageSmoothingQuality = 'high'
	return { canvas, ctx }
}

/** Draw one picture into its area of the template sheet, cut off at the area's edge. */
function drawLayer(ctx: CanvasRenderingContext2D, area: Area, layer: Layer) {
	const image = layer.image
	if (!image) return
	const box = BOXES[area]
	const w = image.naturalWidth
	const h = image.naturalHeight
	let scaleX = box.w / w
	let scaleY = box.h / h
	if (layer.fit !== 'stretch') {
		const scale = (layer.fit === 'fit' ? Math.min : Math.max)(scaleX, scaleY)
		scaleX = scale
		scaleY = scale
	}
	const dw = w * scaleX * layer.zoom
	const dh = h * scaleY * layer.zoom
	const dx = box.x + (box.w - dw) / 2 + (layer.x / 100) * box.w
	const dy = box.y + (box.h - dh) / 2 + (layer.y / 100) * box.h
	ctx.save()
	ctx.beginPath()
	ctx.rect(box.x, box.y, box.w, box.h)
	ctx.clip()
	ctx.drawImage(image, dx, dy, dw, dh)
	ctx.restore()
}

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
]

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
	// The sheet goes where the game design's square puts it, so a picture drawn through the
	// sheet lands exactly where the same picture would as a game design.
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

/** A square picture is more likely a finished game design than art drawn on the template. */
const looksLikeGameDesign = (image: HTMLImageElement) => {
	const ratio = image.naturalWidth / image.naturalHeight
	return ratio > 0.95 && ratio < 1.05
}

interface CreateResult {
	Value: CustomAvatarItem | null
	Success: boolean
	Error: string | null
}

function ShirtMakerForm({
	accountId,
	navigate,
}: {
	accountId: number
	navigate: (to: string) => void
}) {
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
	const [baseColor, setBaseColor] = useState('#ffffff')
	const [baseFound, setBaseFound] = useState<boolean | null>(null)
	const [made, setMade] = useState<CustomAvatarItem | null>(null)
	const [publishNow, setPublishNow] = useState(true)
	const preview = useRef<HTMLCanvasElement>(null)
	const pick = useAction()
	const create = useAction()

	useEffect(() => {
		loadImage(TEMPLATE_URL).then(setTemplate, () =>
			setTemplateError('The shirt template could not be loaded. Reload the page.')
		)
	}, [])

	// The base item is whatever the game uses for a shirt, which nothing on the server says:
	// it is copied from a shirt this account has already made.
	useEffect(() => {
		let stale = false
		void (async () => {
			let found = false
			try {
				const page = await call<{ Results: CustomAvatarItem[] }>(
					`${where().api}/api/customAvatarItems/v2/fromCreator/${accountId}`,
					{ authed: true }
				)
				const own = page.Results.find(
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
	}, [accountId])

	useEffect(() => {
		const canvas = preview.current
		if (!canvas || !template) return
		const ctx = canvas.getContext('2d')
		if (ctx) paintSheet(ctx, template, layers, baseColor)
	}, [template, layers, baseColor])

	const change = (area: Area, patch: Partial<Layer>) =>
		setLayers((current) => ({ ...current, [area]: { ...current[area], ...patch } }))

	const hasPicture = ORDER.some((area) => layers[area].image)

	const downloadTemplate = () =>
		void pick.run(async () => {
			if (!template) throw new Error('The template is still loading.')
			const { canvas, ctx } = newCanvas(TEMPLATE_W, TEMPLATE_H)
			ctx.fillStyle = '#ffffff'
			ctx.fillRect(0, 0, TEMPLATE_W, TEMPLATE_H)
			ctx.globalCompositeOperation = 'destination-out'
			ctx.drawImage(template, 0, 0, TEMPLATE_W, TEMPLATE_H)
			const url = URL.createObjectURL(await toPng(canvas))
			const link = document.createElement('a')
			link.href = url
			link.download = 'shirt-template.png'
			link.click()
			URL.revokeObjectURL(url)
			return ''
		})

	const submit = () =>
		void create.run(async () => {
			if (!template) throw new Error('The template is still loading.')
			if (!hasPicture) throw new Error('Add a picture first.')
			if (name.trim() === '') throw new Error('Give the shirt a name.')
			const id = Number(baseId)
			if (!Number.isInteger(id) || id < 0) throw new Error('Enter the base item id.')
			const cost = Number(price)
			if (
				!Number.isInteger(cost) ||
				cost < 0 ||
				(cost > 0 && (cost < MIN_PRICE || cost > MAX_PRICE))
			) {
				throw new Error(`The price is 0, or ${MIN_PRICE} to ${MAX_PRICE} tokens.`)
			}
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
					// 1 is what published shirts carry. A private one is published later from its page.
					Accessibility: publishNow ? 1 : 0,
				})
			)
			form.set('thumbnailImage', thumbnail, 'thumbnail.png')
			form.set('design', design, 'design.png')
			const res = await call<CreateResult>(`${where().api}/api/customAvatarItems/v1`, {
				authed: true,
				multipart: form,
			})
			if (!res.Success || !res.Value) throw new Error(res.Error ?? 'The shirt could not be made.')
			setMade(res.Value)
			return res.Value.Accessibility !== 0
				? 'Your shirt is made and in the store.'
				: 'Your shirt is made. Only you can see it until you publish it from its page.'
		})

	return (
		<section className="card">
			<h2>Shirt maker</h2>
			<p className="muted">
				Upload a picture, line it up on the shirt, and publish. Your shirt is in your avatar items
				the moment it is made. Publish it straight away, or keep it private and publish it later
				from its page.
			</p>
			<p>
				<button type="button" disabled={!template || pick.pending} onClick={downloadTemplate}>
					Download the template
				</button>{' '}
				<span className="muted">A white shirt shape to draw on in any art program.</span>
			</p>
			{(templateError || pick.error) && <p className="error">{templateError || pick.error}</p>}

			<div className="shirt-preview">
				<canvas ref={preview} width={TEMPLATE_W} height={TEMPLATE_H} />
			</div>

			{AREAS.map(({ area, label, hint, exact }) => {
				const layer = layers[area]
				return (
					<fieldset key={area} className="shirt-layer">
						<legend>{label}</legend>
						<p className="muted">{hint}</p>
						{area === 'both' && layer.image && looksLikeGameDesign(layer.image) && (
							<p className="error">
								This picture is square, so it looks like a finished game design rather than art
								drawn on the template. Here it would be shrunk to fit and sit in the wrong place.{' '}
								<button
									type="button"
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
								</button>
							</p>
						)}
						<label>
							Picture
							<input
								type="file"
								accept="image/png,image/jpeg,image/webp,image/gif"
								onChange={(e) => {
									const file = e.target.files?.[0]
									if (!file) return
									void pick.run(async () => {
										change(area, { image: await loadFile(file), name: file.name })
										return ''
									})
								}}
							/>
						</label>
						{layer.image && exact && (
							<button type="button" onClick={() => change(area, emptyLayer(area))}>
								Remove {layer.name}
							</button>
						)}
						{layer.image && !exact && (
							<>
								<label>
									Fit
									<select
										value={layer.fit}
										onChange={(e) => change(area, { fit: e.target.value as Fit })}
									>
										<option value="fit">Fit inside</option>
										<option value="fill">Fill and crop</option>
										<option value="stretch">Stretch</option>
									</select>
								</label>
								<label>
									Size
									<input
										type="range"
										min={0.2}
										max={3}
										step={0.01}
										value={layer.zoom}
										onChange={(e) => change(area, { zoom: Number(e.target.value) })}
									/>
								</label>
								<label>
									Left / right
									<input
										type="range"
										min={-100}
										max={100}
										step={1}
										value={layer.x}
										onChange={(e) => change(area, { x: Number(e.target.value) })}
									/>
								</label>
								<label>
									Up / down
									<input
										type="range"
										min={-100}
										max={100}
										step={1}
										value={layer.y}
										onChange={(e) => change(area, { y: Number(e.target.value) })}
									/>
								</label>
								<button type="button" onClick={() => change(area, emptyLayer(area))}>
									Remove {layer.name}
								</button>
							</>
						)}
					</fieldset>
				)
			})}

			<form
				onSubmit={(e) => {
					e.preventDefault()
					submit()
				}}
			>
				<label>
					Name
					<input
						type="text"
						value={name}
						maxLength={64}
						required
						onChange={(e) => setName(e.target.value)}
					/>
				</label>
				<label>
					Description
					<input
						type="text"
						value={description}
						maxLength={200}
						onChange={(e) => setDescription(e.target.value)}
					/>
				</label>
				<label>
					Price in tokens (0 is free; selling needs Rec Room Plus)
					<input
						type="number"
						min={0}
						max={MAX_PRICE}
						step={1}
						value={price}
						onChange={(e) => setPrice(e.target.value)}
					/>
				</label>
				<label className="shirt-picker">
					Shirt colour (shows where your picture is see-through)
					<input type="color" value={baseColor} onChange={(e) => setBaseColor(e.target.value)} />
				</label>
				{baseFound === false && (
					<>
						<p className="muted">
							No shirt of yours was found to copy the base from. Make one shirt in the game’s
							clothing customizer and reload this page, or enter the base item id if you know it.
						</p>
						<label>
							Base item id
							<input
								type="number"
								min={0}
								step={1}
								value={baseId}
								onChange={(e) => setBaseId(e.target.value)}
							/>
						</label>
					</>
				)}
				<label className="check">
					<input
						type="checkbox"
						checked={publishNow}
						onChange={(e) => setPublishNow(e.target.checked)}
					/>
					Publish it now, so it shows in the store
				</label>
				{create.error && <p className="error">{create.error}</p>}
				{create.done && <p className="ok">{create.done}</p>}
				{made && (
					<p>
						<a
							href={`/d/store/customavataritem/${made.CustomAvatarItemId}`}
							onClick={(e) => {
								e.preventDefault()
								navigate(`/d/store/customavataritem/${made.CustomAvatarItemId}`)
							}}
						>
							Open {made.Name}
						</a>
					</p>
				)}
				<button
					type="submit"
					disabled={create.pending || !template || !hasPicture || baseFound === null}
				>
					{create.pending ? 'Making…' : 'Make shirt'}
				</button>
			</form>
		</section>
	)
}

interface Access {
	granted: boolean
	avatar: boolean
}

/**
 * The shirt maker, for accounts with Avatar Studio access: Studio access (the `hasStudio` flag
 * or the rollout role) and the avatar access bit, which `/api/studio-access` reports, the same
 * pair the "Upload avatar items" tab asks for.
 *
 * That is a courtesy that hides the form and nothing more. A shirt is made through
 * `POST /api/customAvatarItems/v1`, the route the game's own clothing customizer posts to for
 * every player, so `api` can't refuse it on Studio access without breaking the game, and has no
 * way to tell this page's request from the game's.
 */
export function ShirtMaker({
	accountId,
	navigate,
}: {
	accountId: number
	navigate: (to: string) => void
}) {
	const [access, setAccess] = useState<Access | null>(null)

	useEffect(() => {
		call<Access>('/api/studio-access', { authed: true })
			.then(setAccess)
			.catch(() => setAccess({ granted: false, avatar: false }))
	}, [accountId])

	if (access === null) {
		return (
			<section className="card">
				<h2>Shirt maker</h2>
				<p className="muted">Loading…</p>
			</section>
		)
	}
	if (!access.granted || !access.avatar) {
		return (
			<section className="card">
				<h2>Shirt maker</h2>
				<p>
					The shirt maker needs Avatar Studio access, and this account doesn’t have it. Ask staff to
					add you — see{' '}
					<a
						href="/settings/recroomstudio"
						onClick={(e) => {
							e.preventDefault()
							navigate('/settings/recroomstudio')
						}}
					>
						Studio access
					</a>
					.
				</p>
			</section>
		)
	}
	return <ShirtMakerForm accountId={accountId} navigate={navigate} />
}
