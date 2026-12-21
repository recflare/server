import { act, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Link, navigate, useLocation } from './router'

function Where() {
	const { pathname, search } = useLocation()
	return <output>{pathname + search}</output>
}

describe('router', () => {
	it('routes a plain left click client-side and leaves modified clicks to the browser', () => {
		window.history.replaceState(null, '', '/')
		render(
			<>
				<Link href="/rooms?tab=new">rooms</Link>
				<Where />
			</>
		)
		const a = screen.getByRole('link', { name: 'rooms' })
		expect(a).toHaveAttribute('href', '/rooms?tab=new')
		const ctrl = fireEvent.click(a, { ctrlKey: true })
		expect(ctrl).toBe(true) // not prevented: the browser opens a tab
		expect(screen.getByRole('status')).toHaveTextContent('/')
		const plain = fireEvent.click(a, { button: 0 })
		expect(plain).toBe(false) // prevented: routed in-app
		expect(screen.getByRole('status')).toHaveTextContent('/rooms?tab=new')
	})

	it('scrolls to the top on a path change only', () => {
		window.history.replaceState(null, '', '/rooms')
		const scroll = window.scrollTo as unknown as {
			mock: { calls: unknown[] }
			mockClear: () => void
		}
		scroll.mockClear()
		navigate('/rooms?tab=community')
		expect(scroll.mock.calls.length).toBe(0)
		navigate('/stats')
		expect(scroll.mock.calls.length).toBe(1)
	})

	it('re-renders on Back/Forward', () => {
		window.history.replaceState(null, '', '/a')
		render(<Where />)
		act(() => navigate('/b'))
		expect(screen.getByRole('status')).toHaveTextContent('/b')
		window.history.replaceState(null, '', '/a')
		act(() => {
			fireEvent(window, new PopStateEvent('popstate'))
		})
		expect(screen.getByRole('status')).toHaveTextContent('/a')
	})
})

describe('a base path (the staff site under /admin)', () => {
	it('reads in-app paths and writes full addresses', async () => {
		const r = await import('./router')
		window.history.replaceState(null, '', '/admin/players/2?tab=x')
		r.setRouterBase('/admin')
		try {
			expect(r.readPath()).toBe('/players/2')
			expect(r.withBase('/rooms/1')).toBe('/admin/rooms/1')
			expect(r.withBase('https://x.test/a')).toBe('https://x.test/a')
			r.navigate('/rooms/1')
			expect(window.location.pathname).toBe('/admin/rooms/1')
			expect(r.readPath()).toBe('/rooms/1')
		} finally {
			r.setRouterBase('')
		}
	})
})
