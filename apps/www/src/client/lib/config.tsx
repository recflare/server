import { createContext, useContext, useEffect, useState } from 'react'

import { DISCORD_INVITE, DOWNLOAD_URL, QUEST_DOWNLOAD_URL } from '../../links'
import { call } from './api'

import type { ReactNode } from 'react'

/** `GET /api/config`. The only source of service hosts and outbound links. */
export interface Hosts {
	auth: string
	accounts: string
	api: string
	img: string
	notify: string
	rooms: string
	cdn: string
	storage: string
	www: string
	admin: string
	/** optional: only some servers list it (profile subscriber count) */
	clubs: string
	/** optional: the chat service behind the Messages page */
	chat: string
	/** optional: the AI service that holds a player's Roomie key */
	ai: string
	/** optional: the Studio service that takes avatar item uploads */
	studio: string
	/** optional: matchmaking (clearing a room's instances) */
	match: string
}

export interface Links {
	discordInvite: string | null
	privacyEmail: string | null
	pcDownload: string | null
	questDownload: string | null
	linuxDownload: string | null
	questSideload: string | null
}

export interface SiteConfig {
	signupEnabled: boolean
	turnstileSiteKey: string | null
	benefitsEnabled: boolean
	discordAuthorizeUrl: string | null
	/** Discord's consent screen for SIGNING IN (returns to `/login/discord`); null when off. */
	discordLoginUrl: string | null
	/** Discord-link enforcement master switch (decisions 1 and 2). */
	discordLinkRequired: boolean
	/** Absolute ISO grace deadline for the countdown banner, or null for no cutoff. */
	discordLinkDeadline: string | null
	hosts: Hosts
	links: Links
	/** the config request failed: signup/benefits off, no game service reachable */
	failed: boolean
}

const EMPTY_HOSTS: Hosts = {
	auth: '',
	accounts: '',
	api: '',
	img: '',
	notify: '',
	rooms: '',
	cdn: '',
	storage: '',
	www: '',
	admin: '',
	clubs: '',
	chat: '',
	ai: '',
	studio: '',
	match: '',
}

const NO_LINKS: Links = {
	discordInvite: null,
	privacyEmail: null,
	pcDownload: null,
	questDownload: null,
	linuxDownload: null,
	questSideload: null,
}

function str(v: unknown): string | null {
	return typeof v === 'string' && v.trim() !== '' ? v : null
}

function trimSlash(s: string) {
	return s.replace(/\/+$/, '')
}

export function parseConfig(raw: Record<string, unknown>): SiteConfig {
	const h = (raw.hosts ?? {}) as Record<string, unknown>
	const l = (raw.links ?? {}) as Record<string, unknown>
	const hosts = { ...EMPTY_HOSTS }
	for (const k of Object.keys(EMPTY_HOSTS) as Array<keyof Hosts>) {
		const v = str(h[k])
		if (v) hosts[k] = trimSlash(v)
	}
	return {
		signupEnabled: raw.signupEnabled === true,
		turnstileSiteKey: str(raw.turnstileSiteKey),
		benefitsEnabled: raw.benefitsEnabled === true,
		discordAuthorizeUrl: str(raw.discordAuthorizeUrl),
		discordLoginUrl: str(raw.discordLoginUrl),
		discordLinkRequired: raw.discordLinkRequired === true,
		discordLinkDeadline: str(raw.discordLinkDeadline),
		hosts,
		links: {
			discordInvite: str(l.discordInvite),
			privacyEmail: str(l.privacyEmail),
			pcDownload: str(l.pcDownload),
			questDownload: str(l.questDownload),
			linuxDownload: str(l.linuxDownload),
			questSideload: str(l.questSideload),
		},
		failed: false,
	}
}

export const FAILED_CONFIG: SiteConfig = {
	signupEnabled: false,
	turnstileSiteKey: null,
	benefitsEnabled: false,
	discordAuthorizeUrl: null,
	discordLoginUrl: null,
	discordLinkRequired: false,
	discordLinkDeadline: null,
	hosts: EMPTY_HOSTS,
	links: NO_LINKS,
	failed: true,
}

/** The staff site on the player site's host, when the server has no `admin.` host. */
export const STAFF_PATH = '/admin'
export function isStaffPath(pathname: string) {
	return pathname === STAFF_PATH || pathname.startsWith(STAFF_PATH + '/')
}

/**
 * The worker's `/api/config` has no `clubs`, `www` or `admin` host and no `links`; fill them in
 * (the src/links.ts constants, `clubs.<domain>`).
 * Without an `admin.` host the staff site is `/admin` on the player site.
 * `origin` is the page's origin; `staffHost` says it is an `admin.` host.
 */
export function recflareGaps(c: SiteConfig, origin: string, staffHost: boolean): SiteConfig {
	if (!c.hosts.api) return c
	const www = c.hosts.www || (staffHost ? origin.replace('//admin.', '//') : origin)
	const l = c.links
	return {
		...c,
		hosts: {
			...c.hosts,
			clubs: c.hosts.clubs || c.hosts.api.replace(/(\/\/(?:[^/]*\.)?)api\./, '$1clubs.'),
			www,
			admin: c.hosts.admin || (staffHost ? origin : www + STAFF_PATH),
		},
		links: {
			...l,
			discordInvite: l.discordInvite ?? DISCORD_INVITE,
			pcDownload: l.pcDownload ?? DOWNLOAD_URL,
			questDownload: l.questDownload ?? QUEST_DOWNLOAD_URL,
		},
	}
}

/** The config as served, with the gaps filled in for the page's own origin. */
export function localSiteHosts(c: SiteConfig): SiteConfig {
	if (typeof window === 'undefined') return c
	const { origin, hostname } = window.location
	return recflareGaps(c, origin, isStaffHost(hostname))
}

const ConfigContext = createContext<SiteConfig | null>(null)

export function ConfigProvider({
	children,
	initial,
}: {
	children: ReactNode
	/** tests pass a ready config */
	initial?: SiteConfig
}) {
	const [config, setConfig] = useState<SiteConfig | null>(initial ?? null)
	useEffect(() => {
		if (initial) return
		let live = true
		call('/api/config')
			.then((raw) => live && setConfig(localSiteHosts(parseConfig(raw))))
			.catch(() => live && setConfig(FAILED_CONFIG))
		return () => {
			live = false
		}
	}, [initial])
	return <ConfigContext.Provider value={config}>{children}</ConfigContext.Provider>
}

/** null while `/api/config` is loading. */
export function useConfigMaybe(): SiteConfig | null {
	return useContext(ConfigContext)
}

/** For components rendered only after the config has landed. */
export function useConfig(): SiteConfig {
	const c = useContext(ConfigContext)
	if (!c) throw new Error('useConfig used before the config loaded')
	return c
}

/** Signup is open when it is enabled and a Turnstile site key came with it. */
export function signupOpen(c: SiteConfig) {
	return c.signupEnabled && c.turnstileSiteKey !== null
}

export function isStaffHost(hostname: string) {
	return hostname.toLowerCase().startsWith('admin.')
}
