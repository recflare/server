import { accountHasRole } from './roles-db'

/**
 * The patched client's in-game Browser. It puts web pages on other players' screens, so nothing
 * about it is trusted from the game: the page address lives here, not in the room. A room only
 * holds a screen's id, and `match` answers with the address only while
 *
 *  - the account that registered it is still a developer AND still on the account list,
 *  - the address is still on the site list, and
 *  - the player asking is in the room it was registered in.
 *
 * Both lists are edited by developers on the website. Refused registrations are kept as flags.
 */

/** Schema DDL (mirror of apps/api/migrations/0041_web_screen.sql). */
export const WEB_SCREEN_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS web_screen (
		screen_id TEXT PRIMARY KEY,
		url TEXT NOT NULL,
		account_id INTEGER NOT NULL,
		room_id INTEGER NOT NULL,
		created_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS web_screen_site (
		site TEXT PRIMARY KEY,
		added_by INTEGER NOT NULL,
		added_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS web_screen_account (
		account_id INTEGER PRIMARY KEY,
		added_by INTEGER NOT NULL,
		added_at TEXT NOT NULL
	)`,
	`CREATE TABLE IF NOT EXISTS web_screen_flag (
		flag_id INTEGER PRIMARY KEY,
		account_id INTEGER NOT NULL,
		reason TEXT NOT NULL,
		url TEXT NOT NULL,
		date TEXT NOT NULL
	)`,
]

export const MAX_WEB_URL_LENGTH = 500

/** Name endings that only mean something on the viewer's own machine or network. */
const LOCAL_ENDINGS = ['localhost', 'local', 'lan', 'home', 'internal', 'arpa', 'test']

/** Whether `host` is a public domain name: dotted, not an IP address, not a local name. */
function isPublicHost(host: string): boolean {
	const labels = host.split('.')
	const ending = labels[labels.length - 1] ?? ''
	return (
		labels.length > 1 &&
		labels.every((label) => /^[a-z0-9-]+$/.test(label)) &&
		/^[a-z]/.test(ending) &&
		!LOCAL_ENDINGS.includes(ending)
	)
}

/** An `http(s)` address of a public site, tidied; null for anything else. */
export function normalizeWebUrl(input: string): string | null {
	const written = input.trim()
	if (!written || written.length > MAX_WEB_URL_LENGTH) return null
	let url: URL
	try {
		url = new URL(written.includes('://') ? written : `https://${written}`)
	} catch {
		return null
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
	if (url.username || url.password || url.port || !isPublicHost(url.hostname)) return null
	return url.href.length > MAX_WEB_URL_LENGTH ? null : url.href
}

/** The site name a whitelist entry stands for, or null. `https://www.bing.com/x` → `bing.com`. */
export function normalizeWebSite(input: string): string | null {
	const url = normalizeWebUrl(input)
	return url === null ? null : new URL(url).hostname.replace(/^www\./, '')
}

/** Whether `url` is on a listed site or one of its subdomains. */
export function webSiteAllows(sites: readonly string[], url: string): boolean {
	const host = new URL(url).hostname
	return sites.some((site) => host === site || host.endsWith(`.${site}`))
}

export async function listWebSites(db: D1Database): Promise<string[]> {
	const { results } = await db
		.prepare('SELECT site FROM web_screen_site ORDER BY site')
		.all<{ site: string }>()
	return results.map((r) => r.site)
}

export async function addWebSite(db: D1Database, site: string, addedBy: number): Promise<void> {
	await db
		.prepare('INSERT OR IGNORE INTO web_screen_site (site, added_by, added_at) VALUES (?1, ?2, ?3)')
		.bind(site, addedBy, new Date().toISOString())
		.run()
}

export async function removeWebSite(db: D1Database, site: string): Promise<void> {
	await db.prepare('DELETE FROM web_screen_site WHERE site = ?1').bind(site).run()
}

export async function listWebScreenAccounts(db: D1Database): Promise<number[]> {
	const { results } = await db
		.prepare('SELECT account_id AS id FROM web_screen_account ORDER BY account_id')
		.all<{ id: number }>()
	return results.map((r) => r.id)
}

export async function addWebScreenAccount(
	db: D1Database,
	accountId: number,
	addedBy: number
): Promise<void> {
	await db
		.prepare(
			'INSERT OR IGNORE INTO web_screen_account (account_id, added_by, added_at) VALUES (?1, ?2, ?3)'
		)
		.bind(accountId, addedBy, new Date().toISOString())
		.run()
}

export async function removeWebScreenAccount(db: D1Database, accountId: number): Promise<void> {
	await db.prepare('DELETE FROM web_screen_account WHERE account_id = ?1').bind(accountId).run()
}

/**
 * Whether an account may register screens: a developer NOW (read from the role table, not the
 * token, so removing the role takes effect at once) and on the account list.
 */
export async function mayMakeWebScreens(db: D1Database, accountId: number): Promise<boolean> {
	const listed = await db
		.prepare('SELECT 1 AS n FROM web_screen_account WHERE account_id = ?1')
		.bind(accountId)
		.first()
	return listed !== null && (await accountHasRole(db, accountId, 'developer'))
}

export interface WebScreen {
	screenId: string
	url: string
	accountId: number
	roomId: number
	createdAt: string
}

const SCREEN_COLUMNS =
	'screen_id AS screenId, url, account_id AS accountId, room_id AS roomId, created_at AS createdAt'

export async function createWebScreen(
	db: D1Database,
	input: { url: string; accountId: number; roomId: number }
): Promise<WebScreen> {
	const screen: WebScreen = {
		screenId: crypto.randomUUID().replaceAll('-', ''),
		createdAt: new Date().toISOString(),
		...input,
	}
	await db
		.prepare(
			'INSERT INTO web_screen (screen_id, url, account_id, room_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5)'
		)
		.bind(screen.screenId, screen.url, screen.accountId, screen.roomId, screen.createdAt)
		.run()
	return screen
}

export async function getWebScreen(db: D1Database, screenId: string): Promise<WebScreen | null> {
	return db
		.prepare(`SELECT ${SCREEN_COLUMNS} FROM web_screen WHERE screen_id = ?1`)
		.bind(screenId)
		.first<WebScreen>()
}

export async function listWebScreens(db: D1Database, take = 100): Promise<WebScreen[]> {
	const { results } = await db
		.prepare(`SELECT ${SCREEN_COLUMNS} FROM web_screen ORDER BY created_at DESC LIMIT ?1`)
		.bind(take)
		.all<WebScreen>()
	return results
}

export async function deleteWebScreen(db: D1Database, screenId: string): Promise<void> {
	await db.prepare('DELETE FROM web_screen WHERE screen_id = ?1').bind(screenId).run()
}

export interface WebScreenFlag {
	flagId: number
	accountId: number
	reason: string
	url: string
	date: string
}

export async function addWebScreenFlag(
	db: D1Database,
	input: { accountId: number; reason: string; url: string }
): Promise<void> {
	await db
		.prepare('INSERT INTO web_screen_flag (account_id, reason, url, date) VALUES (?1, ?2, ?3, ?4)')
		.bind(
			input.accountId,
			input.reason,
			input.url.slice(0, MAX_WEB_URL_LENGTH),
			new Date().toISOString()
		)
		.run()
}

export async function listWebScreenFlags(db: D1Database, take = 100): Promise<WebScreenFlag[]> {
	const { results } = await db
		.prepare(
			'SELECT flag_id AS flagId, account_id AS accountId, reason, url, date FROM web_screen_flag ORDER BY flag_id DESC LIMIT ?1'
		)
		.bind(take)
		.all<WebScreenFlag>()
	return results
}
