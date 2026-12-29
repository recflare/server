import { describe, expect, it } from 'vitest'

import { chartTitle, formatAverage, parseRange, segments, xTicks, yTicks } from './stats'

describe('stats helpers', () => {
	it('reads the range, unknown → 24h', () => {
		expect(parseRange('7d')).toBe('7d')
		expect(parseRange('1y')).toBe('24h')
		expect(parseRange(null)).toBe('24h')
	})
	it('titles the chart from the bucket width', () => {
		expect(chartTitle(300)).toMatch(/every 5 minutes/)
		expect(chartTitle(3600)).toMatch(/per hour$/)
		expect(chartTitle(14400)).toMatch(/per 4 hours/)
		expect(chartTitle(86400)).toMatch(/per day/)
	})
	it('shows the average with one decimal below 100', () => {
		expect(formatAverage(3.14159)).toBe('3.1')
		expect(formatAverage(250.6)).toBe('251')
	})
	it('breaks the line on gaps over 2.5 buckets', () => {
		const pts = [0, 300, 600, 1500, 1800, 5000].map((t) => ({ t, players: 1 }))
		expect(segments(pts, 300).map((s) => s.length)).toEqual([3, 2, 1])
	})
	it('picks ~4 ticks on 1/2/5 steps from 0', () => {
		expect(yTicks(3)).toEqual([0, 1, 2, 3])
		expect(yTicks(7)).toEqual([0, 2, 4, 6, 8])
		expect(yTicks(18)).toEqual([0, 5, 10, 15, 20])
		expect(yTicks(0)).toEqual([0, 1])
	})
	it('uses hour ticks for short windows and midnights for long ones', () => {
		const to = Math.floor(new Date(2026, 9, 14, 15, 30).getTime() / 1000)
		const day = xTicks(to - 86400, to, 800)
		expect(day.unit).toBe('hour')
		expect(day.ticks.length).toBeLessThanOrEqual(Math.floor(800 / 72))
		for (const t of day.ticks) expect(new Date(t * 1000).getMinutes()).toBe(0)
		const month = xTicks(to - 30 * 86400, to, 400)
		expect(month.unit).toBe('day')
		expect(month.ticks.length).toBeLessThanOrEqual(Math.floor(400 / 72))
		const last = new Date(month.ticks[month.ticks.length - 1]! * 1000)
		expect(last.getDate()).toBe(14) // the newest midnight is labelled
		expect(last.getHours()).toBe(0)
	})
})
