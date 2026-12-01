import { buildEndpoints } from '../../ns/src/endpoints'
import { authFailure } from './auth-messages'

import type { AuthAction, AuthFailure } from './auth-messages'
import type { Env } from './context'

/**
 * Where the other workers live. Resolved through the same service-discovery map `ns`
 * serves the game (`buildEndpoints`), so an operator's `SUBDOMAINS` override — say
 * `{"cdn":"r2-cdn"}` — moves the host www hands the SPA exactly as it moves the one the
 * client fetches. Deriving `https://cdn.<DOMAIN>` here by hand, as this once did, left the
 * site linking a host that nothing was deployed on. www serves these to the SPA
 * (`/api/config`), which calls them DIRECTLY — the same endpoints the game uses, as
 * rec.net's own site did. The only one www still calls itself is `auth`, for the
 * Turnstile-gated signup grant (see `postAuthForm`).
 */
const endpoints = (env: Env): Record<string, string> => buildEndpoints(env.DOMAIN, env.SUBDOMAINS)

export const authBase = (env: Env): string => endpoints(env).Auth
export const accountsBase = (env: Env): string => endpoints(env).Accounts
export const notifyBase = (env: Env): string => endpoints(env).Notifications
export const apiBase = (env: Env): string => endpoints(env).API
export const imgBase = (env: Env): string => endpoints(env).Images
export const roomsBase = (env: Env): string => endpoints(env).Rooms
export const matchBase = (env: Env): string => endpoints(env).Matchmaking
export const cdnBase = (env: Env): string => endpoints(env).CDN
export const storageBase = (env: Env): string => endpoints(env).Storage
export const studioBase = (env: Env): string => endpoints(env).Studio
export const chatBase = (env: Env): string => endpoints(env).Chat
export const aiBase = (env: Env): string => endpoints(env).AI

/**
 * POST a form body to the `auth` worker, carrying the browser's real IP across.
 *
 * The browser could post `/connect/token` itself — it does exactly that to sign in — but
 * not to SIGN UP: that grant is gated by Turnstile, whose secret key can't ship to a
 * page. So signup goes through www, and www has to solve a problem the browser doesn't
 * have: `auth` reads the caller's address from `CF-Connecting-IP` and records it as the
 * account's immutable `signupIp`, and a Worker subrequest to https://auth.<DOMAIN>
 * re-enters the Cloudflare edge, which REPLACES that header with Cloudflare's own
 * address. Every web signup therefore recorded one shared IP, and auth's per-IP cap —
 * 3 accounts, never decaying — refused the fourth web account ever created, for everybody.
 *
 * Going through the service binding skips the edge, so the header set here is the one
 * auth reads. That is safe precisely because the edge does overwrite it on the public
 * route: a game client (or the SPA signing in) posting `/connect/token` directly still
 * cannot spoof its own IP, so no shared secret is needed to tell the callers apart.
 *
 * `clientIp` is the caller's own edge-set `cf-connecting-ip`, and must never be anything
 * a browser supplied. Absent, no header is sent at all — auth's `clientIp` then reads
 * empty, which SKIPS the cap rather than counting every such signup together.
 *
 * Falls back to the public hostname when the binding is absent (local `vite dev` — see
 * `Env.AUTH`); the edge then overwrites the header again, which is the old behaviour.
 */
export async function postAuthForm(
	env: Env,
	path: string,
	fields: Record<string, string>,
	opts: { bearer?: string; clientIp?: string } = {}
): Promise<Response> {
	const headers: Record<string, string> = {
		'content-type': 'application/x-www-form-urlencoded',
	}
	if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`
	if (opts.clientIp) headers['cf-connecting-ip'] = opts.clientIp

	const request = new Request(`${authBase(env)}${path}`, {
		method: 'POST',
		headers,
		body: new URLSearchParams(fields).toString(),
	})
	return env.AUTH ? env.AUTH.fetch(request) : fetch(request)
}

/**
 * Read a failed `auth` response into something worth showing. The translation itself is
 * shared with the browser (see `auth-messages.ts`); this only unpacks the body. A
 * non-JSON one — from something in front of auth, like an edge error page — falls
 * through to the generic line for the action.
 */
export async function readAuthError(res: Response, action: AuthAction): Promise<AuthFailure> {
	const parsed = (await res.json().catch(() => null)) as {
		error?: unknown
		error_description?: unknown
	} | null
	const body = parsed ?? {}
	const code = typeof body.error === 'string' ? body.error : ''
	const description = typeof body.error_description === 'string' ? body.error_description : ''

	return authFailure(action, res.status, code, description)
}
