/**
 * Temporary admin login grants on the shared `recflare` D1 database (owned by the `auth`
 * worker, migration 0022).
 *
 * A grant is a short-lived, single-use credential an operator mints OUT OF BAND with
 * `just admin login-as <account>` so support/staff can sign into a player's account to
 * reproduce a problem, without knowing or touching that account's real password. The CLI
 * prints a random temporary password and stores only its PBKDF2 hash here; the operator types
 * the target's username and that temporary password at the normal sign-in screen.
 *
 * At the token endpoint the player's OWN password is always checked first; a grant is only
 * consulted when the posted password isn't the real one (see the password grant in
 * auth.app.ts). A redeemed grant signs in as the target but is deliberately NOT a normal
 * login: it skips the device/platform link and leaves no login-time, login-context or IP
 * trace on the target account, so an operator's headset never gains a cached login to a
 * player's account and the player's own login history isn't rewritten. The target's own
 * second factor is not prompted — the grant IS the second credential, issued by an operator
 * who already has full D1 access. Redemption is audited (`impersonation_login`).
 *
 * The whole feature is gated by the `ADMIN_LOGIN_AS` worker var (off by default): with it off,
 * a grant can neither be redeemed nor consulted, so a stale row is inert.
 *
 * Guarantees that matter:
 *  - Only a `salt:hash` of the temporary password is stored (same format as
 *    `account.passwordHash`), so the row is not itself a usable credential.
 *  - One active grant per account (the PK): minting replaces any previous one.
 *  - Single use: a correct password deletes the row. Wrong guesses are counted and the grant
 *    is burned after {@link LOGIN_GRANT_MAX_ATTEMPTS}, so it can't be brute-forced in its
 *    lifetime. An expired grant never matches and is purged on the next redeem.
 */

import { verifyPassword } from '@repo/domain'

/** Schema DDL (mirror of migrations/0022_login_grant.sql). */
export const LOGIN_GRANT_SCHEMA_DDL: string[] = [
	`CREATE TABLE IF NOT EXISTS account_login_grant (
		account_id INTEGER PRIMARY KEY,
		code_hash TEXT NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0,
		created_at INTEGER NOT NULL,
		expires_at INTEGER NOT NULL
	)`,
	`CREATE INDEX IF NOT EXISTS idx_account_login_grant_expires ON account_login_grant (expires_at)`,
]

/** How long a freshly minted grant stays redeemable, unless the CLI overrides it. */
export const LOGIN_GRANT_DEFAULT_TTL_MINUTES = 10

/** Wrong-password guesses one grant tolerates before it is burned. */
export const LOGIN_GRANT_MAX_ATTEMPTS = 5

interface LoginGrantRow {
	code_hash: string
	attempts: number
	expires_at: number
}

/**
 * Try to redeem the temporary login grant on `accountId` with the posted `password`.
 *
 * Returns true only when a live grant exists and the password matches it; the row is then
 * deleted (single use). A wrong password counts one attempt and, once over
 * {@link LOGIN_GRANT_MAX_ATTEMPTS}, deletes the grant so it can't be guessed further. An
 * expired or missing grant simply returns false. Expired rows everywhere are purged as a side
 * effect, like the login-challenge table does.
 *
 * The caller is responsible for the `ADMIN_LOGIN_AS` feature gate — this function assumes it
 * has already decided grants are enabled.
 */
export async function redeemLoginGrant(
	db: D1Database,
	accountId: number,
	password: string
): Promise<boolean> {
	const now = Math.floor(Date.now() / 1000)
	await db.prepare('DELETE FROM account_login_grant WHERE expires_at < ?1').bind(now).run()

	const row = await db
		.prepare(
			'SELECT code_hash, attempts, expires_at FROM account_login_grant WHERE account_id = ?1'
		)
		.bind(accountId)
		.first<LoginGrantRow>()
	// An empty password is never a grant: the real-password check already rejected it, and a
	// grant hash would never verify an empty string anyway.
	if (!row || password === '' || row.expires_at < now) return false

	if (await verifyPassword(password, row.code_hash)) {
		await db.prepare('DELETE FROM account_login_grant WHERE account_id = ?1').bind(accountId).run()
		return true
	}

	// Wrong code: count it, and burn the grant once it has been guessed at too many times.
	const next = row.attempts + 1
	if (next >= LOGIN_GRANT_MAX_ATTEMPTS) {
		await db.prepare('DELETE FROM account_login_grant WHERE account_id = ?1').bind(accountId).run()
	} else {
		await db
			.prepare('UPDATE account_login_grant SET attempts = ?2 WHERE account_id = ?1')
			.bind(accountId, next)
			.run()
	}
	return false
}
