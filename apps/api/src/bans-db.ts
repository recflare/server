/**
 * Who a ban reaches — the ban itself, plus the accounts that share an identity with a
 * banned one. This is the ban-EVASION half of moderation: a ban lives on a `report` row
 * (see reports-db) and applies to one account, but a player whose account is banned can
 * make another in seconds, so the block has to follow the things that are harder to
 * change than an account: the platform identity they log in with, and the network they
 * play from.
 *
 * Three arms, in descending order of how much they prove:
 *  - ACCOUNT — the caller's own account is banned. Certain.
 *  - PLATFORM — the caller shares a `platform_account` link (a Steam or Meta identity
 *    they PROVED to us; see the auth worker's platform-db) with a banned account. Sharp:
 *    linking only ever happens off a verified proof, so this really is the same person,
 *    modulo somebody handing over their Steam account.
 *  - IP — the caller shares an address with a banned account: any address EITHER account
 *    has ever been seen from (the `account_ip` history `auth` writes on every token grant,
 *    see @repo/domain's account-ip-db) plus the blob's `signupIp`/`lastLoginIp`. COARSE,
 *    and the one that will produce false positives: households, NAT, campus and mobile
 *    carrier networks put many unrelated players behind one address, so this arm bans a
 *    banned player's whole household along with them — and, matching on history, a player
 *    who once signed in from a banned friend's network. It is the operator's call whether
 *    that trade is worth it — hence `BAN_EVASION_MATCH` (see `banEvasionMatch`), which
 *    narrows or disables the linked arms without touching the direct one.
 *
 * The direct arm can never be turned off. That is the point of the split: an operator
 * dialling back evasion matching still enforces every ban they handed down.
 *
 * Reads four tables owned by two workers — `report` (api), and `account` (via the blob),
 * `account_ip` and `platform_account` (all auth's) — which is why this is its own module
 * rather than part of reports-db: it is the POLICY over those tables, not any one table's
 * storage. It only ever reads them.
 *
 * The whole resolution is ONE statement. The alternative — fetch my ips, fetch my links,
 * then query bans — is three round trips on a path that runs on every matchmake and every
 * token grant. It drives from the CALLER outward: the accounts that share one of their
 * addresses or platform links, each found by index, then the bans on those. So the work is
 * proportional to how many accounts the caller is linked to (a handful), not to the number
 * of bans — it once drove from every banned report inward, reading each banned account's
 * blob, and grew with every ban ever handed down.
 */

import type { ReportRow } from './reports-db'

/** Which arm matched — what the block is actually resting on. */
export type BanVia = 'account' | 'platform' | 'ip'

/** A ban that reaches the caller, and how it reached them. */
export interface BanMatch {
	/** The report row carrying the ban (its `reported_player_id` is who was banned). */
	ban: ReportRow
	via: BanVia
	/**
	 * The banned account. Equal to the caller on a direct ban; on a linked arm it's the
	 * OTHER account they were matched to — the one worth naming in the operator's log.
	 */
	bannedAccountId: number
}

/** Which linked arms are enabled. The direct (account) arm is not optional. */
export interface BanMatchArms {
	ip: boolean
	platform: boolean
}

/** Both linked arms on — what an operator who sets nothing gets. */
export const DEFAULT_BAN_MATCH_ARMS: BanMatchArms = { ip: true, platform: true }

/**
 * Read the `BAN_EVASION_MATCH` operator knob: a comma-separated list of the linked arms
 * to enforce, out of `ip` and `platform`. Unset (the default) means BOTH — a ban follows
 * the player. `off` (or `none`, or an empty list) leaves only the direct arm, so a ban
 * applies to exactly the account it was handed to.
 *
 * Set it to `platform` on a server whose players share networks — student halls, one
 * household, a country behind CGNAT — where the IP arm would lock out bystanders. The
 * platform arm has no such failure mode: it matches a proven identity.
 *
 * Unrecognised names are ignored rather than fatal: this is read on a request path, and a
 * typo must not take matchmaking or login down with it. `off` wins over anything else in
 * the list, so `off,ip` is off.
 */
export function banEvasionMatch(value: string | undefined): BanMatchArms {
	if (value === undefined) return DEFAULT_BAN_MATCH_ARMS
	const names = value
		.split(',')
		.map((n) => n.trim().toLowerCase())
		.filter((n) => n !== '')
	if (names.length === 0 || names.includes('off') || names.includes('none')) {
		return { ip: false, platform: false }
	}
	return { ip: names.includes('ip'), platform: names.includes('platform') }
}

/**
 * The identity a request carries, for a caller who has no account yet — a `create_account`
 * grant, which must be refused BEFORE it mints anything, or a banned player's next account
 * exists (and has burned a signup) before the ban catches up with it.
 */
export interface BanIdentity {
	/** The client IP the request came from, if the edge reported one. */
	ip?: string | null
	/** A VERIFIED platform identity. An unproven one must never be passed here. */
	platform?: number | null
	platformId?: string | null
}

/** Row shape of the resolution query — a report plus which arm matched it. */
type BanMatchRow = ReportRow & {
	via_account: number
	via_ip: number
	via_platform: number
}

/**
 * Every ban in force, tested against the caller's account and against the identity they
 * present. `ips` and `ids` gather what the caller is known by: every IP the account has
 * been seen from (the `account_ip` history, and the blob's two for an account that
 * predates it) and its platform links (when there is an account) plus the IP/identity
 * this request itself carries (when there isn't one yet, or when it differs from what's
 * stored).
 *
 * `hit` is then every account one of those reaches, and by which arm: the caller's own, the
 * accounts seen from one of the addresses — in the `account_ip` history OR in the blob's two
 * fields (`signup_ip`/`last_login_ip`, indexed generated columns on `account`) — and the
 * accounts holding one of the platform links. Both sides of the IP arm read both sources:
 * the blob is still written on every login and is what every account carries from before
 * the history existed (the 0016 migration backfills it, but the test seeds and any account
 * written around the migration do not go through that), so dropping it would quietly narrow
 * the arm. `who` folds an account reached by several arms into one row, and the bans on
 * those accounts come off `idx_report_banned`.
 *
 * The joins are `CROSS JOIN` on purpose: SQLite never reorders one, and D1 holds no table
 * statistics, so a plain join here is planned as a scan of every `account` probing the
 * caller's addresses — the reverse of the point.
 *
 * A NULL `?1` means "no account yet" — the `me` CTE is then empty and the account arm
 * cannot match, leaving the two linked arms to answer for a signup.
 */
const RESOLVE_BAN_SQL = `
WITH me AS (
	SELECT
		NULLIF(json_extract(data, '$.signupIp'), '') AS signup_ip,
		NULLIF(json_extract(data, '$.lastLoginIp'), '') AS last_login_ip
	FROM account WHERE account_id = ?1
),
ips AS (
	SELECT signup_ip AS ip FROM me WHERE signup_ip IS NOT NULL
	UNION SELECT last_login_ip FROM me WHERE last_login_ip IS NOT NULL
	UNION SELECT ip FROM account_ip WHERE account_id = ?1
	UNION SELECT ?3 WHERE ?3 IS NOT NULL
),
ids AS (
	SELECT platform, platform_id FROM platform_account WHERE account_id = ?1
	UNION SELECT ?4, ?5 WHERE ?5 IS NOT NULL
),
hit AS (
	SELECT ?1 AS account_id, 1 AS via_account, 0 AS via_ip, 0 AS via_platform
		WHERE ?1 IS NOT NULL
	UNION ALL
	SELECT x.account_id, 0, 1, 0 FROM ips CROSS JOIN account_ip x ON x.ip = ips.ip
		WHERE ?6 = 1 AND x.account_id <> COALESCE(?1, -1)
	UNION ALL
	SELECT a.account_id, 0, 1, 0 FROM ips CROSS JOIN account a ON a.signup_ip = ips.ip
		WHERE ?6 = 1 AND a.account_id <> COALESCE(?1, -1)
	UNION ALL
	SELECT a.account_id, 0, 1, 0 FROM ips CROSS JOIN account a ON a.last_login_ip = ips.ip
		WHERE ?6 = 1 AND a.account_id <> COALESCE(?1, -1)
	UNION ALL
	SELECT p.account_id, 0, 0, 1 FROM ids
		CROSS JOIN platform_account p ON p.platform = ids.platform AND p.platform_id = ids.platform_id
		WHERE ?7 = 1 AND p.account_id <> COALESCE(?1, -1)
),
who AS (
	SELECT account_id,
		MAX(via_account) AS via_account,
		MAX(via_ip) AS via_ip,
		MAX(via_platform) AS via_platform
	FROM hit GROUP BY account_id
)
SELECT r.*, who.via_account, who.via_ip, who.via_platform
FROM who
CROSS JOIN report r ON r.reported_player_id = who.account_id AND r.banned = 1
WHERE r.ban_expires IS NULL OR r.ban_expires > ?2
ORDER BY via_account DESC, via_platform DESC, ban_expires IS NOT NULL, ban_expires DESC
LIMIT 1`

/**
 * The ban blocking this caller, or null when nothing does.
 *
 * Pass the `accountId` when there is one (every login after the first, and every
 * matchmake) and the request's own `identity` when it adds something the account doesn't
 * already carry — on a `create_account` grant there is no account at all, and that is
 * exactly the request a ban evader makes.
 *
 * The strongest match is the one returned: a direct ban ahead of a platform match ahead
 * of an IP one, then the longest-lasting ban of those. So the log line names the evidence
 * an operator would want to see first, and a player whose own account is banned is never
 * told it was their network.
 */
export async function resolveBan(
	db: D1Database,
	accountId: number | null,
	options: { identity?: BanIdentity; arms?: BanMatchArms; now?: Date } = {}
): Promise<BanMatch | null> {
	const arms = options.arms ?? DEFAULT_BAN_MATCH_ARMS
	const identity = options.identity ?? {}
	const row = await db
		.prepare(RESOLVE_BAN_SQL)
		.bind(
			accountId,
			(options.now ?? new Date()).toISOString(),
			identity.ip || null,
			identity.platform ?? 0,
			identity.platformId || null,
			arms.ip ? 1 : 0,
			arms.platform ? 1 : 0
		)
		.first<BanMatchRow>()
	if (!row) return null

	// `via_ip` is only stripped off the row here — it's the arm left when neither of the
	// other two matched, so nothing reads it.
	const { via_account, via_ip: _via_ip, via_platform, ...ban } = row
	const via: BanVia = via_account === 1 ? 'account' : via_platform === 1 ? 'platform' : 'ip'
	return { ban: ban as ReportRow, via, bannedAccountId: ban.reported_player_id }
}

/** Whether anything blocks this caller — the boolean form of `resolveBan`. */
export async function isPlayerBlocked(
	db: D1Database,
	accountId: number | null,
	options: { identity?: BanIdentity; arms?: BanMatchArms; now?: Date } = {}
): Promise<boolean> {
	return (await resolveBan(db, accountId, options)) !== null
}

/**
 * An account a ban on someone else would also reach, and what links the two.
 *
 * `via` is never `'account'` here: this is the answer to "who ELSE", so the account asked
 * about is excluded by the query rather than returned as a match on itself.
 */
export interface LinkedAccount {
	accountId: number
	username: string | null
	via: Exclude<BanVia, 'account'>
	/**
	 * What matched — the shared platform id, or the shared IP address. Shown to the
	 * moderator so an IP match can be judged on its face: an address that reads as a
	 * carrier or campus range is a different proposition from a residential one.
	 */
	value: string
}

/**
 * Which OTHER accounts a ban on `accountId` would also block — the preview a moderator
 * sees before handing one down (`www`: `GET /api/staff/players/:id/linked`).
 *
 * This is `resolveBan` without the bans. That function asks "does any ban reach this
 * caller" on every matchmake and every token grant; this one asks "who would a ban on this
 * account reach", from the same identities outward — a question with no hot path, asked
 * once when a moderator is about to act, and the only way to see the IP arm's blast radius
 * BEFORE it lands rather than from a support ticket afterwards.
 *
 * Honours the same `arms`, so a preview on a server running `BAN_EVASION_MATCH=platform`
 * doesn't list households that would not in fact be blocked. A disabled arm contributes
 * nothing rather than being listed-but-flagged: the question is who gets blocked, and the
 * answer under that setting is that they don't.
 *
 * The username comes off the account blob, which is `auth`'s — read here for the same
 * reason the resolution query reads it: the moderator needs to know WHO, and an id alone
 * makes the preview unreadable. A missing blob yields null rather than dropping the row;
 * the block would still reach that account.
 *
 * An account matched by BOTH arms appears twice, once per arm, and one matched on several
 * addresses once per address. Deliberate: the arms are separate evidence, and "shares a
 * Steam identity AND an address" is worth seeing as two lines. Platform rows sort first,
 * being the arm that proves more.
 *
 * The IP side reads the same two sources as `resolveBan` — the `account_ip` history and the
 * blob's two fields — on both ends, so the preview lists exactly what the arm would block.
 *
 * The blob's two fields are matched through their indexed generated columns, one `CROSS JOIN`
 * arm each, as `resolveBan` does. Written as `ips.ip IN (json_extract(…), json_extract(…))`
 * it read every account's blob — ~200 ms and ~190k rows a call, enough on its own to eat
 * into D1's per-10-second budget; `IN (signup_ip, last_login_ip)` still scans.
 */
export async function linkedAccounts(
	db: D1Database,
	accountId: number,
	arms: BanMatchArms = DEFAULT_BAN_MATCH_ARMS
): Promise<LinkedAccount[]> {
	if (!arms.ip && !arms.platform) return []

	const { results } = await db
		.prepare(
			`WITH me AS (
				SELECT
					NULLIF(json_extract(data, '$.signupIp'), '') AS signup_ip,
					NULLIF(json_extract(data, '$.lastLoginIp'), '') AS last_login_ip
				FROM account WHERE account_id = ?1
			),
			ips AS (
				SELECT signup_ip AS ip FROM me WHERE signup_ip IS NOT NULL
				UNION SELECT last_login_ip FROM me WHERE last_login_ip IS NOT NULL
				UNION SELECT ip FROM account_ip WHERE account_id = ?1
			),
			ids AS (
				SELECT platform, platform_id FROM platform_account WHERE account_id = ?1
			)
			SELECT p.account_id AS accountId,
				json_extract(a.data, '$.username') AS username,
				'platform' AS via,
				p.platform_id AS value
			FROM platform_account p
			JOIN ids ON ids.platform = p.platform AND ids.platform_id = p.platform_id
			LEFT JOIN account a ON a.account_id = p.account_id
			WHERE ?2 = 1 AND p.account_id <> ?1
			UNION
			SELECT a.account_id AS accountId,
				json_extract(a.data, '$.username') AS username,
				'ip' AS via,
				ips.ip AS value
			FROM ips CROSS JOIN account a ON a.signup_ip = ips.ip
			WHERE ?3 = 1 AND a.account_id <> ?1
			UNION
			SELECT a.account_id AS accountId,
				json_extract(a.data, '$.username') AS username,
				'ip' AS via,
				ips.ip AS value
			FROM ips CROSS JOIN account a ON a.last_login_ip = ips.ip
			WHERE ?3 = 1 AND a.account_id <> ?1
			UNION
			SELECT x.account_id AS accountId,
				json_extract(a.data, '$.username') AS username,
				'ip' AS via,
				x.ip AS value
			FROM account_ip x
			JOIN ips ON ips.ip = x.ip
			LEFT JOIN account a ON a.account_id = x.account_id
			WHERE ?3 = 1 AND x.account_id <> ?1
			ORDER BY via DESC, accountId, value`
		)
		.bind(accountId, arms.platform ? 1 : 0, arms.ip ? 1 : 0)
		.all<LinkedAccount>()
	return results
}
