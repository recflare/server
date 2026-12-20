import { render, screen } from '@testing-library/react'
import { vi } from 'vitest'

import { TooltipProvider } from '@/components/ui/tooltip'
import { ConfigProvider, parseConfig } from '@/lib/config'
import { rolesFromToken, SessionProvider } from '@/lib/session'

import type { ReactNode } from 'react'
import type { SiteConfig } from '@/lib/config'
import type { Account, Session } from '@/lib/session'

export const HOSTS = {
	auth: 'https://auth.test',
	accounts: 'https://accounts.test',
	api: 'https://api.test',
	img: 'https://img.test',
	notify: 'https://notify.test',
	rooms: 'https://rooms.test',
	cdn: 'https://cdn.test',
	storage: 'https://storage.test',
	studio: 'https://studio.test',
	match: 'https://match.test',
	www: 'https://www.test',
	admin: 'https://admin.test',
}

export function testConfig(over: Partial<SiteConfig> = {}): SiteConfig {
	return {
		...parseConfig({
			signupEnabled: false,
			turnstileSiteKey: null,
			benefitsEnabled: false,
			discordAuthorizeUrl: null,
			hosts: HOSTS,
			links: {},
		}),
		...over,
	}
}

/** An unsigned token whose payload carries `role`. */
export function tokenWith(roles: string[], sub = 7) {
	const b64 = (o: unknown) =>
		btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_')
	return `${b64({ alg: 'HS256' })}.${b64({ sub, role: roles })}.sig`
}

export function signedIn(roles: string[] = [], account: Partial<Account> = {}): Session {
	const token = tokenWith(roles, account.accountId ?? 7)
	return {
		status: 'signedIn',
		token,
		roles: rolesFromToken(token),
		account: { accountId: 7, username: 'tester', displayName: 'Tester', ...account },
	}
}

export function renderWith(
	ui: ReactNode,
	{ path = '/', config = testConfig(), session = { status: 'signedOut' } as Session } = {}
) {
	window.history.replaceState(null, '', path)
	if (session.status === 'signedIn') localStorage.setItem('recflare_token', session.token)
	return render(
		<ConfigProvider initial={config}>
			<SessionProvider initial={session}>
				<TooltipProvider>{ui}</TooltipProvider>
			</SessionProvider>
		</ConfigProvider>
	)
}

export interface Recorded {
	url: string
	method: string
	headers: Record<string, string>
	body: unknown
}

type Handler = (req: Recorded) => { status?: number; json?: unknown; text?: string } | undefined

/** Stub `fetch`: the first handler that answers wins; unanswered calls get 404 `{}`. */
export function mockFetch(handler: Handler) {
	const calls: Recorded[] = []
	const fn = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
		const headers = (init.headers ?? {}) as Record<string, string>
		let body: unknown = init.body ?? null
		if (typeof body === 'string' && headers['Content-Type'] === 'application/json')
			body = JSON.parse(body)
		if (
			typeof body === 'string' &&
			headers['Content-Type'] === 'application/x-www-form-urlencoded'
		) {
			body = Object.fromEntries(new URLSearchParams(body))
		}
		const req = { url, method: init.method ?? 'GET', headers, body }
		calls.push(req)
		const r = handler(req) ?? { status: 404, json: {} }
		const text = r.text ?? (r.json === undefined ? '' : JSON.stringify(r.json))
		return new Response(text, { status: r.status ?? 200 })
	})
	vi.stubGlobal('fetch', fn)
	return calls
}

/** Picks `option` in a shadcn Select whose trigger is `trigger` (a Radix listbox in a portal). */
export async function pickOption(
	user: { click: (el: Element) => Promise<void> },
	trigger: HTMLElement,
	option: string | RegExp
) {
	await user.click(trigger)
	await user.click(await screen.findByRole('option', { name: option }))
}
