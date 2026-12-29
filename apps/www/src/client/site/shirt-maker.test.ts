import { describe, expect, it } from 'vitest'

import { layerRect, shirtPrice } from './shirt-maker'

const box = { x: 0, y: 0, w: 1000, h: 500 }
const still = { zoom: 1, x: 0, y: 0 }

describe('shirt maker (ported from RecFlare)', () => {
	it('fits a picture inside its area, centred', () => {
		// a square picture in a wide area is as tall as the area and centred across it
		expect(layerRect(box, 200, 200, { fit: 'fit', ...still })).toEqual({
			dx: 250,
			dy: 0,
			dw: 500,
			dh: 500,
		})
	})

	it('fills the area and lets the overflow be cropped', () => {
		expect(layerRect(box, 200, 200, { fit: 'fill', ...still })).toEqual({
			dx: 0,
			dy: -250,
			dw: 1000,
			dh: 1000,
		})
	})

	it('stretches to the area exactly', () => {
		expect(layerRect(box, 200, 200, { fit: 'stretch', ...still })).toEqual({
			dx: 0,
			dy: 0,
			dw: 1000,
			dh: 500,
		})
	})

	it('applies the zoom about the centre and the shifts as a share of the area', () => {
		const r = layerRect(box, 200, 200, { fit: 'fit', zoom: 2, x: 10, y: -10 })
		expect(r.dw).toBe(1000)
		expect(r.dh).toBe(1000)
		expect(r.dx).toBe(100) // centred at 0, then 10% of 1000 to the right
		expect(r.dy).toBe(-300) // centred at -250, then 10% of 500 up
	})

	it('takes a price of nothing, or one inside the limits', () => {
		expect(shirtPrice('0')).toBe(0)
		expect(shirtPrice('100')).toBe(100)
		expect(shirtPrice('1000')).toBe(1000)
		expect(shirtPrice('99')).toBeNull()
		expect(shirtPrice('1001')).toBeNull()
		expect(shirtPrice('-5')).toBeNull()
		expect(shirtPrice('12.5')).toBeNull()
		expect(shirtPrice('abc')).toBeNull()
	})
})
