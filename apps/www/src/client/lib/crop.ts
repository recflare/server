/**
 * A fixed-ratio crop (the profile banner): the visible part of a picture inside a
 * frame of the given ratio, in the picture's own pixels. At zoom 1 the frame is filled edge to edge
 * (the picture "covers" it); zooming in shows a smaller part around the same centre.
 */
export interface CropRect {
	x: number
	y: number
	width: number
	height: number
}

/** The crop of a `w`×`h` picture centred near (`cx`, `cy`), kept inside the picture. */
export function cropRect(
	w: number,
	h: number,
	zoom: number,
	cx: number,
	cy: number,
	ratio = 16 / 9
): CropRect {
	const width = Math.min(w, h * ratio) / Math.max(1, zoom)
	const height = width / ratio
	const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi)
	return {
		x: clamp(cx - width / 2, 0, w - width),
		y: clamp(cy - height / 2, 0, h - height),
		width,
		height,
	}
}

/** The output size: the crop's own size, scaled down to fit `maxWidth`×`maxHeight`. */
export function outputSize(rect: CropRect, maxWidth = 1920, maxHeight = 1080) {
	const k = Math.min(1, maxWidth / rect.width, maxHeight / rect.height)
	return {
		width: Math.max(1, Math.round(rect.width * k)),
		height: Math.max(1, Math.round(rect.height * k)),
	}
}

/** Draw the crop onto a canvas and export it as a JPEG (quality 0.9 unless given). */
export function exportJpeg(
	image: CanvasImageSource,
	rect: CropRect,
	quality = 0.9,
	maxWidth = 1920,
	maxHeight = 1080
): Promise<Blob> {
	const size = outputSize(rect, maxWidth, maxHeight)
	const canvas = document.createElement('canvas')
	canvas.width = size.width
	canvas.height = size.height
	const ctx = canvas.getContext('2d')
	if (!ctx) return Promise.reject(new Error("This browser can't crop pictures."))
	ctx.imageSmoothingQuality = 'high'
	ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height, 0, 0, size.width, size.height)
	return new Promise((resolve, reject) =>
		canvas.toBlob(
			(b) => (b ? resolve(b) : reject(new Error("Couldn't make the cropped picture."))),
			'image/jpeg',
			quality
		)
	)
}
