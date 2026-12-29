import { useSyncExternalStore } from 'react'

export type ThemeChoice = 'light' | 'dark' | 'system'
const KEY = 'recflare_theme'
const listeners = new Set<() => void>()

function read(): ThemeChoice {
	try {
		const v = localStorage.getItem(KEY)
		return v === 'light' || v === 'dark' ? v : 'system'
	} catch {
		return 'system'
	}
}

function systemDark() {
	return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches
}

let choice: ThemeChoice = typeof window === 'undefined' ? 'system' : read()

/** The theme actually shown. */
export function resolvedTheme(c: ThemeChoice = choice): 'light' | 'dark' {
	return c === 'dark' || (c === 'system' && systemDark()) ? 'dark' : 'light'
}

function apply() {
	document.documentElement.classList.toggle('dark', resolvedTheme() === 'dark')
	for (const l of listeners) l()
}

export function setTheme(next: ThemeChoice) {
	choice = next
	try {
		if (next === 'system') localStorage.removeItem(KEY)
		else localStorage.setItem(KEY, next)
	} catch {
		// ignore
	}
	apply()
}

if (typeof window !== 'undefined' && typeof matchMedia === 'function') {
	matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
		if (choice === 'system') apply()
	})
}

function subscribe(cb: () => void) {
	listeners.add(cb)
	return () => listeners.delete(cb)
}

/** The saved choice and a setter; every caller stays in sync. */
export function useTheme() {
	const current = useSyncExternalStore(
		subscribe,
		() => choice,
		() => choice
	)
	return [current, setTheme] as const
}
