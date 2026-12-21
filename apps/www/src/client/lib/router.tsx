import { useEffect, useSyncExternalStore } from 'react'

import type { AnchorHTMLAttributes, MouseEvent } from 'react'

/**
 * A small History API router. Every page is a real URL; a plain left click on an
 * in-app link is routed client-side, modified clicks are left to the browser. A change of path
 * scrolls to the top; a change of query alone does not.
 */

const listeners = new Set<() => void>()

/**
 * Where the app is mounted: '' at the root, or '/admin' when the staff site is served under the
 * player site's host. Page code always works with paths inside the app (`/players/2`).
 */
let base = ''
export function setRouterBase(b: string) {
	base = b.replace(/\/+$/, '')
}
/** An in-app path (`/players/2`) as an address (`/admin/players/2`). Other URLs are left alone. */
export function withBase(to: string) {
	return base && to.startsWith('/') && !to.startsWith('//') ? base + to : to
}
function stripBase(pathname: string) {
	if (!base) return pathname
	if (pathname === base) return '/'
	return pathname.startsWith(base + '/') ? pathname.slice(base.length) : pathname
}

function emit() {
	for (const l of listeners) l()
}

if (typeof window !== 'undefined') {
	window.addEventListener('popstate', emit)
}

function subscribe(cb: () => void) {
	listeners.add(cb)
	return () => listeners.delete(cb)
}

function snapshot() {
	return window.location.pathname + window.location.search
}

export interface Location {
	pathname: string
	search: string
	query: URLSearchParams
	/** path + query, as pushed */
	href: string
}

let cached: { key: string; loc: Location } | null = null

function readLocation(): Location {
	const key = snapshot()
	if (cached?.key === key) return cached.loc
	const loc: Location = {
		pathname: stripBase(window.location.pathname),
		search: window.location.search,
		query: new URLSearchParams(window.location.search),
		href: key,
	}
	cached = { key, loc }
	return loc
}

/** The current in-app path, outside React. */
export function readPath() {
	return readLocation().pathname
}

export function useLocation(): Location {
	useSyncExternalStore(subscribe, snapshot, snapshot)
	return readLocation()
}

export function navigate(to: string, opts: { replace?: boolean } = {}) {
	const before = window.location.pathname
	const url = new URL(withBase(to), window.location.href)
	if (url.origin !== window.location.origin) {
		if (opts.replace) window.location.replace(url.href)
		else window.location.assign(url.href)
		return
	}
	const target = url.pathname + url.search + url.hash
	const idx = historyIndex()
	if (opts.replace) window.history.replaceState({ navIdx: idx }, '', target)
	else window.history.pushState({ navIdx: idx + 1 }, '', target)
	if (url.pathname !== before) window.scrollTo(0, 0)
	emit()
}

/** How many in-app entries sit behind this one (0 = the app was entered here). */
function historyIndex(): number {
	const st = window.history.state as { navIdx?: unknown } | null
	return typeof st?.navIdx === 'number' ? st.navIdx : 0
}

/** Browser Back when there is an in-app page to go back to, else `fallback`. */
export function goBack(fallback: string) {
	if (historyIndex() > 0) window.history.back()
	else navigate(fallback)
}

export function isPlainLeftClick(e: MouseEvent<HTMLElement>) {
	return (
		!e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
	)
}

export interface LinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
	href: string
	replace?: boolean
}

/** An in-app link: a real `<a href>`; a plain left click routes client-side. */
export function Link({ href, replace, onClick, target, ...rest }: LinkProps) {
	return (
		<a
			href={withBase(href)}
			target={target}
			onClick={(e) => {
				onClick?.(e)
				if (!isPlainLeftClick(e) || (target && target !== '_self')) return
				const url = new URL(withBase(href), window.location.href)
				if (url.origin !== window.location.origin) return
				e.preventDefault()
				navigate(href, { replace })
			}}
			{...rest}
		/>
	)
}

/** Replace the current entry with `to` once mounted. */
export function Redirect({ to }: { to: string }) {
	useEffect(() => {
		navigate(to, { replace: true })
	}, [to])
	return null
}

/** Build `?a=1&b=2` from the non-empty entries (empty object → ""). */
export function qs(params: Record<string, string | number | null | undefined>) {
	const p = new URLSearchParams()
	for (const [k, v] of Object.entries(params)) {
		if (v === null || v === undefined || v === '') continue
		p.set(k, String(v))
	}
	const s = p.toString()
	return s ? `?${s}` : ''
}
