/** Cloudflare Turnstile, loaded once per page load and rendered explicitly. */

const SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'

interface TurnstileApi {
	render(
		el: HTMLElement,
		opts: {
			sitekey: string
			callback: (token: string) => void
			'expired-callback'?: () => void
			'error-callback'?: () => void
			theme?: 'auto' | 'light' | 'dark'
		}
	): string
	reset(id?: string): void
	remove(id: string): void
}

declare global {
	interface Window {
		turnstile?: TurnstileApi
	}
}

let loading: Promise<TurnstileApi> | null = null

export function loadTurnstile(): Promise<TurnstileApi> {
	if (window.turnstile) return Promise.resolve(window.turnstile)
	if (loading) return loading
	loading = new Promise<TurnstileApi>((resolve, reject) => {
		const s = document.createElement('script')
		s.src = SCRIPT
		s.async = true
		s.defer = true
		s.onload = () => {
			if (window.turnstile) resolve(window.turnstile)
			else reject(new Error('Turnstile did not start'))
		}
		s.onerror = () => {
			loading = null
			reject(new Error('Turnstile failed to load'))
		}
		document.head.appendChild(s)
	})
	return loading
}
