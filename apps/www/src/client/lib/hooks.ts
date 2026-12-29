import { useCallback, useEffect, useRef, useState } from 'react'

import { messageOf } from './api'

import type { DependencyList } from 'react'

export interface Resource<T> {
	data: T | undefined
	error: string | null
	loading: boolean
	reload: () => void
	/** replace the data in place (after a write that answered with the new value) */
	set: (v: T) => void
}

/**
 * Load `fn()` whenever `deps` change; the newest request wins. `enabled: false` waits.
 * While a reload runs the previous data stays (so tables don't flash).
 */
export function useResource<T>(
	fn: (signal: AbortSignal) => Promise<T>,
	deps: DependencyList,
	enabled = true
): Resource<T> {
	const [data, setData] = useState<T | undefined>(undefined)
	const [error, setError] = useState<string | null>(null)
	const [loading, setLoading] = useState(enabled)
	const [tick, setTick] = useState(0)
	const fnRef = useRef(fn)
	fnRef.current = fn

	useEffect(() => {
		if (!enabled) return
		const ctl = new AbortController()
		setLoading(true)
		setError(null)
		fnRef
			.current(ctl.signal)
			.then((v) => {
				if (ctl.signal.aborted) return
				setData(v)
				setLoading(false)
			})
			.catch((e: unknown) => {
				if (ctl.signal.aborted) return
				setError(messageOf(e))
				setLoading(false)
			})
		return () => ctl.abort()
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [...deps, enabled, tick])

	const reload = useCallback(() => setTick((t) => t + 1), [])
	return { data, error, loading, reload, set: setData }
}

export interface Action<A extends unknown[], R> {
	run: (...args: A) => Promise<R | undefined>
	pending: boolean
	error: string | null
	result: R | undefined
	reset: () => void
}

/** The async form pattern: pending, error and success; a new run clears the last result. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>): Action<A, R> {
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [result, setResult] = useState<R | undefined>(undefined)
	const fnRef = useRef(fn)
	fnRef.current = fn
	const busy = useRef(false)
	const run = useCallback(async (...args: A) => {
		if (busy.current) return undefined
		busy.current = true
		setPending(true)
		setError(null)
		setResult(undefined)
		try {
			const r = await fnRef.current(...args)
			setResult(r)
			return r
		} catch (e) {
			setError(messageOf(e))
			return undefined
		} finally {
			busy.current = false
			setPending(false)
		}
	}, [])
	const reset = useCallback(() => {
		setError(null)
		setResult(undefined)
	}, [])
	return { run, pending, error, result, reset }
}

/** Re-render every `ms` (relative times, waiting clocks). */
export function useNow(ms: number) {
	const [now, setNow] = useState(() => Date.now())
	useEffect(() => {
		const id = window.setInterval(() => setNow(Date.now()), ms)
		return () => window.clearInterval(id)
	}, [ms])
	return now
}

export function useDebounced<T>(value: T, ms: number) {
	const [v, setV] = useState(value)
	useEffect(() => {
		const id = window.setTimeout(() => setV(value), ms)
		return () => window.clearTimeout(id)
	}, [value, ms])
	return v
}

/** Call `cb` when `ref`'s element comes within `margin` px of the viewport. */
export function useNearViewport(
	ref: React.RefObject<Element | null>,
	cb: () => void,
	active: boolean,
	margin = 600
) {
	const cbRef = useRef(cb)
	cbRef.current = cb
	useEffect(() => {
		const el = ref.current
		if (!el || !active || typeof IntersectionObserver === 'undefined') return
		const io = new IntersectionObserver(
			(entries) => {
				if (entries.some((e) => e.isIntersecting)) cbRef.current()
			},
			{ rootMargin: `0px 0px ${margin}px 0px` }
		)
		io.observe(el)
		return () => io.disconnect()
	}, [ref, active, margin])
}

/** The tab title while the calling page is shown; the previous one comes back when it goes. */
export function useDocumentTitle(title: string) {
	useEffect(() => {
		const prev = document.title
		document.title = title
		return () => {
			document.title = prev
		}
	}, [title])
}
