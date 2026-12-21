import '@testing-library/jest-dom/vitest'

import { cleanup, configure } from '@testing-library/react'
import { afterEach, vi } from 'vitest'

// findBy*/waitFor: 3 s, not 1 s. Staff pages render after the staff Discord check answers (one more
// round trip), and a full run on a loaded machine pushed the slower ones past one second.
configure({ asyncUtilTimeout: 3000 })

// jsdom gaps the UI kit touches.
window.scrollTo = vi.fn() as unknown as typeof window.scrollTo
if (!('ResizeObserver' in window)) {
	class RO {
		observe() {}
		unobserve() {}
		disconnect() {}
	}
	;(window as unknown as { ResizeObserver: unknown }).ResizeObserver = RO
}
if (!window.matchMedia) {
	window.matchMedia = ((q: string) => ({
		matches: false,
		media: q,
		onchange: null,
		addEventListener() {},
		removeEventListener() {},
		addListener() {},
		removeListener() {},
		dispatchEvent: () => false,
	})) as unknown as typeof window.matchMedia
}
const elementProto = Element.prototype as unknown as Record<string, unknown>
elementProto.hasPointerCapture ??= () => false
elementProto.setPointerCapture ??= () => {}
elementProto.releasePointerCapture ??= () => {}
elementProto.scrollIntoView ??= () => {}

afterEach(() => {
	cleanup()
	localStorage.clear()
	sessionStorage.clear()
	vi.restoreAllMocks()
	vi.unstubAllGlobals()
	delete window.turnstile
	window.history.replaceState(null, '', '/')
})
