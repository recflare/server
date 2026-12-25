/**
 * Account roles on the shared `recflare` D1 database: `role` names every role there is,
 * `account_role` says which account holds which. Together they replace the boolean flags the
 * account blob used to carry (`isAdmin`, `isDeveloper`, `isModerator`, `isInfluencer`,
 * `hasStudio`, `hasScreenshare`), so a role is a row rather than a property and a new one
 * needs no schema or blob change.
 *
 * The `auth` worker owns the schema (apps/auth/migrations/0022_roles.sql, which also
 * backfilled the rows from the old flags). Every worker shares the database, so each reads
 * and writes through the helpers here.
 *
 * A role's `name` IS the string `auth` stamps into the token's `role` claim. What a role
 * may DO is not stored: that is `@repo/jwt`'s RBAC policy, keyed by the same names.
 */

import { bindPlaceholders, chunkForBinds } from './d1-binds'

import type { Account } from './accounts-db'

/**
 * The roles this server ships with, in the order a token lists them. Seeded by
 * {@link ROLE_SCHEMA_DDL} and by migration 0022 under the same ids — keep the two in step.
 * More can be added as rows; a role not named here rides in the token after these.
 */
export const BUILT_IN_ROLES = [
	{ id: 1, name: 'screenshare', description: 'May share their screen in rooms they own' },
	{ id: 2, name: 'admin', description: 'Top of the staff hierarchy; implies developer' },
	{ id: 3, name: 'developer', description: 'Staff developer; implies moderator' },
	{ id: 4, name: 'moderator', description: 'Staff moderator' },
	{ id: 5, name: 'betastudio', description: 'May upload from Rec Room Studio' },
	{ id: 6, name: 'influencer', description: 'Member of the influencer partner program' },
] as const

export type BuiltInRole = (typeof BUILT_IN_ROLES)[number]['name']

/**
 * May make multi-instance events and broadcast in its own. The name is the 2026 client's: it
 * reads `multiinstanceevent` off its token's `role` claim at sign-in and only then offers an
 * event's multi-instance settings, so the row has to be called exactly this.
 */
export const BROADCAST_HOST_ROLE = 'multiinstanceevent'

/**
 * May broadcast in someone else's event once its creator lets them. This server's own role:
 * no client reads it. It makes nothing and offers nothing, it only decides whether the room
 * server is told to start that account's broadcast.
 */
export const GUEST_BROADCASTER_ROLE = 'guestbroadcaster'

/**
 * Schema DDL — the head schema plus the built-in rows. `account_role` is WITHOUT ROWID and
 * keyed `(account_id, role_id)`, which is the "roles of this account" read; the second index
 * is the reverse, "accounts with this role".
 */
export const ROLE_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS role (
		role_id INTEGER PRIMARY KEY,
		name TEXT NOT NULL UNIQUE,
		description TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS account_role (
		account_id INTEGER NOT NULL,
		role_id INTEGER NOT NULL REFERENCES role (role_id),
		granted_at TEXT NOT NULL,
		granted_by INTEGER,
		PRIMARY KEY (account_id, role_id)
	) WITHOUT ROWID`,
	`CREATE INDEX IF NOT EXISTS idx_account_role_role ON account_role (role_id, account_id)`,
	`INSERT OR IGNORE INTO role (role_id, name, description) VALUES ${BUILT_IN_ROLES.map(
		(r) => `(${r.id}, '${r.name}', '${r.description}')`
	).join(', ')}`,
	// Added by name so existing operator-defined role ids cannot collide.
	`INSERT OR IGNORE INTO role (name, description) VALUES ('artteam', 'May publish first-party avatar items as Coach')`,
	`INSERT OR IGNORE INTO role (name, description) VALUES
		('${BROADCAST_HOST_ROLE}', 'May make multi-instance events and broadcast in them'),
		('${GUEST_BROADCASTER_ROLE}', 'May broadcast in an event when its creator lets them')`,
]

/**
 * The staff hierarchy: a role here also confers every role it lists (admin ⊃ developer ⊃
 * moderator, transitively). It mirrors `@repo/jwt`'s RBAC inheritance and lives in code, not
 * in the table — only an operator grants admin, and that should not be a row someone can edit.
 */
const ROLE_IMPLIES: Record<string, readonly string[]> = {
	admin: ['developer', 'moderator'],
	developer: ['moderator'],
}

/** `role` and every role that confers it — e.g. moderator → moderator, admin, developer. */
function rolesConferring(role: string): string[] {
	return [
		role,
		...Object.entries(ROLE_IMPLIES)
			.filter(([, implied]) => implied.includes(role))
			.map(([name]) => name),
	]
}

/**
 * Granted roles widened by the hierarchy, de-duplicated and in token order: the built-ins as
 * {@link BUILT_IN_ROLES} lists them, then any other role by name. Deterministic, so two
 * tokens minted for the same grants carry the same claim.
 */
export function expandRoles(granted: readonly string[]): string[] {
	const all = new Set(granted)
	for (const role of granted) for (const implied of ROLE_IMPLIES[role] ?? []) all.add(implied)
	return sortRoles([...all])
}

/** Token order — see {@link expandRoles}. `extra` positions names that are not table roles. */
export function sortRoles(roles: readonly string[], order: readonly string[] = []): string[] {
	const known: readonly string[] = order.length > 0 ? order : BUILT_IN_ROLES.map((r) => r.name)
	const rank = (name: string) => (known.includes(name) ? known.indexOf(name) : known.length)
	return [...roles].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

/** The roles granted to an account, exactly as stored — NOT widened by the hierarchy. */
export async function getAccountRoles(db: D1Database, accountId: number): Promise<string[]> {
	const { results } = await db
		.prepare(
			`SELECT r.name FROM account_role ar JOIN role r ON r.role_id = ar.role_id
			 WHERE ar.account_id = ?1 ORDER BY r.role_id`
		)
		.bind(accountId)
		.all<{ name: string }>()
	return results.map((r) => r.name)
}

/**
 * Whether an account holds `role`, HIERARCHY-AWARE: an admin holds developer and moderator, a
 * developer holds moderator — the same answer the account's token would give.
 */
export async function accountHasRole(
	db: D1Database,
	accountId: number,
	role: string
): Promise<boolean> {
	return (await filterRoleHolders(db, role, [accountId])).length > 0
}

/**
 * Whether an account holds ANY of `roles`, hierarchy-aware like {@link accountHasRole}, in one
 * read: `['multiinstanceevent', 'developer']` is true for an admin too.
 */
export async function accountHasAnyRole(
	db: D1Database,
	accountId: number,
	roles: readonly string[]
): Promise<boolean> {
	const names = [...new Set(roles.flatMap(rolesConferring))]
	if (names.length === 0) return false
	const row = await db
		.prepare(
			`SELECT 1 FROM account_role ar JOIN role r ON r.role_id = ar.role_id
			 WHERE ar.account_id = ?1 AND r.name IN (${bindPlaceholders(names, 1)}) LIMIT 1`
		)
		.bind(accountId, ...names)
		.first()
	return row !== null
}

/**
 * Which of `accountIds` hold `role` (hierarchy-aware, like {@link accountHasRole}), in no
 * particular order. A list longer than D1's bound-parameter limit is split across statements.
 */
export async function filterRoleHolders(
	db: D1Database,
	role: string,
	accountIds: number[]
): Promise<number[]> {
	if (accountIds.length === 0) return []
	const names = rolesConferring(role)
	const pages = await Promise.all(
		chunkForBinds(accountIds, names.length).map((chunk) =>
			db
				.prepare(
					`SELECT DISTINCT ar.account_id FROM account_role ar
					 JOIN role r ON r.role_id = ar.role_id
					 WHERE r.name IN (${bindPlaceholders(names)})
					   AND ar.account_id IN (${bindPlaceholders(chunk, names.length)})`
				)
				.bind(...names, ...chunk)
				.all<{ account_id: number }>()
		)
	)
	return pages.flatMap((page) => page.results.map((r) => r.account_id))
}

/**
 * The id of every account granted exactly `role`, lowest id first — an index walk of
 * `idx_account_role_role`, never a scan of the account table. NOT hierarchy-aware: it lists
 * the grants of this role, so an admin is not in the moderator list.
 */
export async function listRoleAccountIds(db: D1Database, role: string): Promise<number[]> {
	const { results } = await db
		.prepare(
			`SELECT ar.account_id FROM account_role ar JOIN role r ON r.role_id = ar.role_id
			 WHERE r.name = ?1 ORDER BY ar.account_id`
		)
		.bind(role)
		.all<{ account_id: number }>()
	return results.map((r) => r.account_id)
}

/** Every account granted exactly `role`, lowest id first — {@link listRoleAccountIds}' rows. */
export async function listRoleAccounts(db: D1Database, role: string): Promise<Account[]> {
	const { results } = await db
		.prepare(
			`SELECT a.data FROM account_role ar
			 JOIN role r ON r.role_id = ar.role_id
			 JOIN account a ON a.account_id = ar.account_id
			 WHERE r.name = ?1 ORDER BY ar.account_id`
		)
		.bind(role)
		.all<{ data: string }>()
	return results.map((r) => JSON.parse(r.data) as Account)
}

/**
 * Grant `role` to an account. True when this call granted it, false when the account already
 * held it. `grantedBy` is the staff account making the grant, null for an operator or the
 * system. Throws for a role that is not in the `role` table — a typo must not read as
 * "already granted". Like every role change it reaches the player on their NEXT token.
 */
export async function grantRole(
	db: D1Database,
	accountId: number,
	role: string,
	grantedBy: number | null = null
): Promise<boolean> {
	const res = await db
		.prepare(
			`INSERT OR IGNORE INTO account_role (account_id, role_id, granted_at, granted_by)
			 SELECT ?1, role_id, ?3, ?4 FROM role WHERE name = ?2`
		)
		.bind(accountId, role, new Date().toISOString(), grantedBy)
		.run()
	if (res.meta.changes > 0) return true
	const known = await db.prepare(`SELECT 1 FROM role WHERE name = ?1`).bind(role).first()
	if (!known) throw new Error(`unknown role: ${role}`)
	return false
}

/** Take `role` from an account. True when it held the role, false when there was nothing to take. */
export async function revokeRole(
	db: D1Database,
	accountId: number,
	role: string
): Promise<boolean> {
	const res = await db
		.prepare(
			`DELETE FROM account_role
			 WHERE account_id = ?1 AND role_id = (SELECT role_id FROM role WHERE name = ?2)`
		)
		.bind(accountId, role)
		.run()
	return res.meta.changes > 0
}

/** {@link grantRole} or {@link revokeRole} by a boolean; true when the account's roles changed. */
export function setRole(
	db: D1Database,
	accountId: number,
	role: string,
	held: boolean,
	grantedBy: number | null = null
): Promise<boolean> {
	return held ? grantRole(db, accountId, role, grantedBy) : revokeRole(db, accountId, role)
}
