import * as readline from 'node:readline'
import { Command } from '@commander-js/extra-typings'
import Table from 'cli-table3'

import {
	customAvatarItemUpsertStatements,
	readCustomAvatarItemExport,
	storefrontCurrencies,
	withStorefrontCurrency,
} from '../../../../apps/api/src/custom-avatar-items-load'
import {
	DEFAULT_STARTING_TOKENS,
	PLUS_MEMBERS_SQL,
	plusReloadSql,
} from '../../../../apps/econ/src/currency'
import {
	legacyAvatarItemMap,
	legacyGrantPreviewStatements,
	legacyGrantStatements,
} from '../../../../apps/econ/src/legacy-avatar-item-grants'
import { execSql, execSqlFile, readRootEnv, resolveRemote, sqlStr, target } from '../d1'
import { hashPassword } from '../password'
import { getRepoRoot } from '../path'

import type { LegacyGrantPreviewRow } from '../../../../apps/econ/src/legacy-avatar-item-grants'
import type { D1ExecResult } from '../d1'

/**
 * Operator-facing admin tools for the shared `recflare` D1 database. Each command
 * shells out to `wrangler d1 execute recflare` — no running worker or auth token
 * needed — defaulting to the local dev database and targeting the deployed one only
 * with `--remote`. Password hashing comes from @repo/domain, the same code the auth
 * worker uses, so a hash set here always verifies at login.
 *
 *   runx admin set-password    --account 1 [--remote]
 *   runx admin clear-password  --username alice [--remote]
 *   runx admin lookup          --username alice [--remote]
 *   runx admin grant-admin     --account 1 [--revoke] [--remote]
 *   runx admin grant-developer --account 1 [--revoke] [--remote]
 *   runx admin grant-influencer --account 1 [--revoke] [--remote]
 *   runx admin grant-plus      --username alice [--revoke] [--remote]
 *   runx admin reload-plus     <amount> [--dry-run] [--remote]
 *   runx admin cai-load        [--file <export.json>] [--dry-run] [--remote]
 *   runx admin cai-grant-legacy [--dry-run [--account <id> | --username <name>]] [--remote]
 *   runx admin login-as        --username alice [--minutes 10] [--remote]
 */

/**
 * Resolve the account selector into a SQL WHERE fragment. Exactly one of
 * `--account` / `--username` must be given. Account ids are validated numeric;
 * usernames match the indexed, case-insensitive `username_lower` generated column.
 */
function whereClause(account?: string, username?: string): { where: string; label: string } {
	if ((account == null) === (username == null)) {
		throw new Error('provide exactly one of --account or --username')
	}
	if (account != null) {
		if (!/^\d+$/.test(account)) throw new Error('--account must be a numeric account id')
		return { where: `account_id = ${account}`, label: `account ${account}` }
	}
	return {
		where: `username_lower = '${sqlStr(username!.toLowerCase())}'`,
		label: `username "${username}"`,
	}
}

/** Prompt for a line of input without echoing what's typed (for passwords). */
function promptHidden(query: string): Promise<string> {
	return new Promise((resolve) => {
		const rl = readline.createInterface({
			input: process.stdin,
			output: process.stdout,
			terminal: true,
		})
		// Mute the echo of typed characters; write the prompt ourselves.
		;(rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => {}
		process.stdout.write(query)
		rl.question('', (answer) => {
			process.stdout.write('\n')
			rl.close()
			resolve(answer)
		})
	})
}

/**
 * Get the new password: from `--password`, else from piped stdin (for scripting),
 * else prompted interactively (hidden, entered twice and compared).
 */
async function resolvePassword(flag?: string): Promise<string> {
	if (flag != null && flag !== '') return flag
	if (!process.stdin.isTTY) {
		const chunks: Buffer[] = []
		for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
		const piped = Buffer.concat(chunks)
			.toString('utf8')
			.replace(/\r?\n$/, '')
		if (piped === '') throw new Error('no password provided on stdin')
		return piped
	}
	const first = await promptHidden('New password: ')
	if (first === '') throw new Error('password must not be empty')
	const second = await promptHidden('Confirm password: ')
	if (first !== second) throw new Error('passwords did not match')
	return first
}

/**
 * Fail when a WHERE-scoped UPDATE matched no row (i.e. no such account). Relies on
 * the statement's `RETURNING account_id` — wrangler's `--json` meta doesn't reliably
 * carry a `changes` count, but the returned rows always reflect what actually matched.
 */
function assertMatched(res: D1ExecResult, label: string): void {
	if (res.results.length < 1) throw new Error(`no account found for ${label}`)
}

const setPassword = new Command('set-password')
	.description("Set (or replace) an account's login password")
	.option('--account <id>', 'Account id to target')
	.option('--username <name>', 'Username to target (case-insensitive)')
	.option('--password <password>', 'The new password (omit to be prompted, or pipe via stdin)')
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (opts) => {
		const { where, label } = whereClause(opts.account, opts.username)
		const remote = resolveRemote(opts)
		const password = await resolvePassword(opts.password)
		const hash = await hashPassword(password)
		const sql = `UPDATE account SET data = json_set(data, '$.passwordHash', '${sqlStr(hash)}') WHERE ${where} RETURNING account_id`
		console.log(`Setting password for ${label} on ${target(remote)}`)
		assertMatched(await execSql(sql, remote), label)
		console.log(chalk.green(`✓ password set for ${label}`))
	})

const clearPassword = new Command('clear-password')
	.description("Remove an account's password so it has no login credential")
	.option('--account <id>', 'Account id to target')
	.option('--username <name>', 'Username to target (case-insensitive)')
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (opts) => {
		const { where, label } = whereClause(opts.account, opts.username)
		const remote = resolveRemote(opts)
		const sql = `UPDATE account SET data = json_remove(data, '$.passwordHash') WHERE ${where} RETURNING account_id`
		console.log(`Clearing password for ${label} on ${target(remote)}`)
		assertMatched(await execSql(sql, remote), label)
		console.log(chalk.green(`✓ password cleared for ${label}`))
	})

/**
 * Build a `grant-<thing>` command that toggles a boolean flag on the account blob.
 * `jsonKey` is the account field (e.g. `isDeveloper`) — a fixed literal, not user input.
 *
 * `noun` is what the flag IS, and it is not always "role": the role flags feed the
 * /role/:role lookup and the token's `role` claim, while `hasPlus` is an entitlement that
 * rides on its own `rn.plus` claim and confers no role at all. Getting that word right in
 * the output is the difference between an operator believing they granted a staff power
 * and knowing they granted a subscription.
 */
function grantRoleCommand(name: string, jsonKey: string, roleLabel: string, noun = 'role') {
	return new Command(name)
		.description(`Grant (or, with --revoke, remove) ${roleLabel} on an account`)
		.option('--account <id>', 'Account id to target')
		.option('--username <name>', 'Username to target (case-insensitive)')
		.option('--revoke', `Remove ${roleLabel} instead of granting it`, false)
		.option('--local', 'Target the local dev database (the default).', false)
		.option('--remote', 'Target the deployed database instead of the local dev database.', false)
		.action(async (opts) => {
			const { where, label } = whereClause(opts.account, opts.username)
			const remote = resolveRemote(opts)
			const value = opts.revoke ? 'false' : 'true'
			const sql = `UPDATE account SET data = json_set(data, '$.${jsonKey}', json('${value}')) WHERE ${where} RETURNING account_id`
			const verb = opts.revoke ? 'Revoking' : 'Granting'
			console.log(`${verb} ${roleLabel} ${noun} for ${label} on ${target(remote)}`)
			assertMatched(await execSql(sql, remote), label)
			console.log(
				chalk.green(`✓ ${roleLabel} ${noun} ${opts.revoke ? 'revoked' : 'granted'} for ${label}`)
			)
		})
}

/**
 * The admin role, the account's `isAdmin` flag. The top of the staff hierarchy (admin ⊃
 * developer ⊃ moderator — see `@repo/jwt`'s RBAC policy). `auth` stamps `admin`, `developer`
 * and `moderator` into the token's `role` claim on the next login. Deliberately has NO web
 * grant path, so this command is the ONLY way to make an admin.
 */
const grantAdmin = grantRoleCommand('grant-admin', 'isAdmin', 'admin')
const grantDeveloper = grantRoleCommand('grant-developer', 'isDeveloper', 'developer')
const grantModerator = grantRoleCommand('grant-moderator', 'isModerator', 'moderator')
/**
 * The influencer role, the account's `isInfluencer` flag. `auth` stamps it into the token's
 * `role` claim as `influencer` on the next login; nothing else reads the flag.
 */
const grantInfluencer = grantRoleCommand('grant-influencer', 'isInfluencer', 'influencer')

/**
 * Rec Room Plus, the account's `hasPlus` flag. Players normally get it themselves by
 * claiming a Discord role on the website; this is the operator's way in — and the ONLY
 * one, since the `developer` role deliberately no longer confers Plus.
 *
 * Granting does not take effect until the account's NEXT login: `auth` stamps `hasPlus`
 * into the token as `rn.plus` when it mints one, and `econ` reads nothing else. Tokens
 * last a day and the client never refreshes them, so tell the player to restart the game
 * and sign in again.
 *
 * Revoking has the same lag in reverse — a player keeps Plus until their current token
 * expires. It is not a way to cut someone off immediately.
 */
const grantPlus = grantRoleCommand('grant-plus', 'hasPlus', 'Rec Room Plus', 'subscription')

/**
 * Rec Room Studio upload access, the account's `hasStudio` flag. Staff normally set it
 * from the website (`/settings/recroomstudio`); this is the operator's way in. `auth`
 * stamps it into the token as the `betastudio` role, so like Plus it lands on the
 * player's next Studio sign-in or refresh.
 */
const grantStudio = grantRoleCommand('grant-studio', 'hasStudio', 'Rec Room Studio', 'access')

/**
 * The Rec Room Plus token reload: credit every subscriber's RecCenterTokens balance by
 * `amount`, in one statement. Nothing schedules this — an operator runs it when the
 * subscription's tokens are due (`just reload-plus 1000 --remote`), so running it twice
 * credits twice; `--dry-run` shows who would be credited and what they hold, and changes
 * nothing.
 *
 * Who is a subscriber is `account.hasPlus`, found through the `has_plus` generated column
 * (auth migration 0009) — the same flag `grant-plus` and the website's Discord claim set,
 * read straight off the row, so it does not lag a login the way the token's `rn.plus`
 * claim does. A subscriber who has never touched econ has no balance row yet; they get one
 * holding their signup grant plus the reload, so the grant isn't lost — see
 * `plusReloadSql`. The grant amount is `RECFLARE_STARTING_TOKENS` from the environment
 * or .env, the value a deploy ships to econ, falling back to econ's built-in default.
 *
 * Runs under econ's wrangler config because `balance` is econ's table; locally that
 * means econ's dev D1 state, which has to hold both `balance` AND a migrated `account`.
 */
/** A row of `PLUS_MEMBERS_SQL` (and, sans `username`, of the reload's `RETURNING`). */
interface PlusMemberRow {
	account_id: number
	username?: string | null
	/** NULL when the account has no balance row yet, i.e. its signup grant is still pending. */
	amount: number | null
}

const reloadPlus = new Command('reload-plus')
	.description('Credit every Rec Room Plus subscriber with <amount> RecCenterTokens')
	.argument('<amount>', 'Tokens to add to each subscriber (a positive integer)')
	.option('--dry-run', 'List the subscribers and their balances without crediting', false)
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (amountArg, opts) => {
		if (!/^\d+$/.test(amountArg) || Number(amountArg) < 1) {
			throw new Error('<amount> must be a positive integer')
		}
		const amount = Number(amountArg)
		const remote = resolveRemote(opts)
		const startingRaw = await readRootEnv('RECFLARE_STARTING_TOKENS')
		const startingTokens = startingRaw == null ? DEFAULT_STARTING_TOKENS : Number(startingRaw)
		if (!Number.isInteger(startingTokens) || startingTokens < 0) {
			throw new Error(`RECFLARE_STARTING_TOKENS is not a non-negative integer: ${startingRaw}`)
		}

		console.log(`Plus subscribers on ${target(remote)}`)
		const before = (await execSql<PlusMemberRow>(PLUS_MEMBERS_SQL, remote, 'econ')).results
		if (before.length === 0) {
			console.log(chalk.yellow('no accounts have hasPlus set — nothing to reload'))
			return
		}
		const table = new Table({ head: ['account', 'username', 'tokens'] })
		for (const r of before) {
			table.push([
				String(r.account_id),
				r.username ?? '',
				r.amount == null ? chalk.dim(`(none: grant ${startingTokens} pending)`) : String(r.amount),
			])
		}
		console.log(table.toString())

		if (opts.dryRun) {
			console.log(
				chalk.yellow(`dry run: would add ${amount} tokens to ${before.length} account(s)`)
			)
			return
		}

		console.log(`Adding ${amount} tokens to ${before.length} account(s)`)
		const credited = (
			await execSql<PlusMemberRow>(plusReloadSql(amount, startingTokens), remote, 'econ')
		).results
		const after = new Table({ head: ['account', 'tokens'] })
		for (const r of credited) after.push([String(r.account_id), String(r.amount)])
		console.log(after.toString())
		console.log(chalk.green(`✓ ${amount} tokens added to ${credited.length} account(s)`))
	})

/**
 * The exports `cai-load` reads when no `--file` is given, in PRECEDENCE order: each only adds
 * ids the ones before it lack, so the studio87 extras never overwrite a 2025 item.
 */
const CUSTOM_AVATAR_ITEM_EXPORTS = [
	'apps/econ/static/db/2025-1-cai.json',
	'apps/econ/static/db/studio87-extras.json',
]

/**
 * The storefront dumps a load prices ticket rewards from (`storefrontCurrencies`): an item they
 * sell only for a game's own currency is kept out of the token store.
 */
const STOREFRONTS_DIR = 'apps/econ/static/storefronts'

/**
 * Load the first-party custom avatar items into `custom_avatar_item` (owned by the `api`
 * worker). Like `runx catalog load`: the table's STRUCTURE is a migration, its first-party
 * CONTENTS are not, and this is the reload. Each record lands as the row's JSON with its
 * `CreatorAccountId` forced to the Coach account (1) — what makes it stock content here — and
 * each save's `ThumbnailFileName` put under `avatar/` and its assetbundle hashes blanked — they
 * are the PC builds' hashes, and the same save serves the Quest builds too. An item the
 * storefronts sell only for a game's own currency (a ticket reward) takes that listing's price
 * and currency, which keeps it out of the token store. (The statements
 * come from api's `custom-avatar-items-load.ts`, the same ones the migration generator writes.)
 * An id already present is REPLACED, and nothing is deleted — the players' own shirts share the
 * table and an export never mentions them. Re-running is always safe.
 */
const caiLoad = new Command('cai-load')
	.description('Load first-party custom avatar items from an export JSON (merges; never deletes)')
	.option(
		'--file <paths...>',
		'The export(s) to load, relative to the repo root (default: every committed export)',
		CUSTOM_AVATAR_ITEM_EXPORTS
	)
	.option(
		'--dry-run',
		'Read and validate the export, print what would be written, change nothing',
		false
	)
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (opts) => {
		const remote = resolveRemote(opts)
		// A later export only ADDS: an id an earlier one already holds is skipped, never replaced.
		// (A duplicate within one export is still refused.)
		const records: ReturnType<typeof readCustomAvatarItemExport> = []
		const seen = new Set<string>()
		for (const file of opts.file) {
			const full = path.isAbsolute(file) ? file : path.join(getRepoRoot(), file)
			if (!(await fs.pathExists(full))) throw new Error(`no export at ${file}`)
			// Tolerate the BOM a .NET export carries (`JSON.parse` rejects U+FEFF).
			const text = (await fs.readFile(full, 'utf8')).replace(/^\uFEFF/, '')
			let skipped = 0
			for (const record of readCustomAvatarItemExport(JSON.parse(text) as unknown)) {
				if (seen.has(record.CustomAvatarItemId)) {
					skipped++
					continue
				}
				seen.add(record.CustomAvatarItemId)
				records.push(record)
			}
			if (skipped > 0) {
				console.log(chalk.yellow(`${file}: skipped ${skipped} id(s) an earlier export holds`))
			}
		}
		if (records.length === 0)
			throw new Error('the export holds no records — refusing to call that a load')

		const storefrontsDir = path.join(getRepoRoot(), STOREFRONTS_DIR)
		const storefronts: unknown[] = []
		for (const name of (await fs.readdir(storefrontsDir)).filter((n) => n.endsWith('.json'))) {
			const text = await fs.readFile(path.join(storefrontsDir, name), 'utf8')
			storefronts.push(JSON.parse(text.replace(/^\uFEFF/, '')) as unknown)
		}
		const currencies = storefrontCurrencies(storefronts)
		const priced = records.map((record) => withStorefrontCurrency(record, currencies))
		const ticketRewards = priced.filter((record) => 'PurchaseCurrencyType' in record).length
		console.log(
			`${ticketRewards} item(s) sold only for a game currency (from ${storefronts.length} storefronts): kept out of the token store`
		)
		const statements = customAvatarItemUpsertStatements(priced)
		const sql = statements.join('\n')

		console.log(
			`Merging ${records.length} custom avatar items from ${opts.file.join(', ')} into ${target(remote)}`
		)
		if (opts.dryRun) {
			console.log(
				chalk.cyan(
					`--dry-run: built ${statements.length} statements (${(sql.length / 1024).toFixed(0)} KB); nothing was written.`
				)
			)
			return
		}

		const count = async (): Promise<number> =>
			Number(
				(await execSql('SELECT COUNT(*) AS n FROM custom_avatar_item', remote, 'api')).results[0]
					?.n ?? 0
			)
		const before = await count()

		// Written to a temp file rather than passed as `--command`: a multi-megabyte argv is not
		// something to rely on, and `--file` is the path wrangler batches (or, remotely, imports).
		const file = path.join(os.tmpdir(), `recflare-cai-${Date.now()}.sql`)
		await fs.writeFile(file, sql)
		try {
			await execSqlFile(file, remote, 'api')
		} finally {
			await fs.remove(file)
		}

		// Prove the load landed rather than trusting the exit: wrangler's meta carries no usable
		// row count, and a file that fails partway leaves a partial load rather than an error.
		// A merge only adds, so the table must hold at least what was written; then spot-check
		// ids from across the export, the last one mattering most.
		const after = await count()
		if (after < records.length) {
			throw new Error(
				`load did not land: expected at least ${records.length} rows, the table holds ${after}. Re-run it.`
			)
		}
		const probes = [
			records[0],
			records[Math.floor(records.length / 2)],
			records[records.length - 1],
		].map((r) => `'${sqlStr(r.CustomAvatarItemId)}'`)
		const found = Number(
			(
				await execSql(
					`SELECT COUNT(*) AS n FROM custom_avatar_item WHERE custom_avatar_item_id IN (${probes.join(', ')})`,
					remote,
					'api'
				)
			).results[0]?.n ?? 0
		)
		if (found !== probes.length) {
			throw new Error(
				`load did not land: ${probes.length - found} of ${probes.length} probe rows are missing. Re-run it.`
			)
		}
		const added = after - before
		console.log(
			`${added} new, ${records.length - added} replaced in place, 0 removed (${after} rows now)`
		)
		console.log(chalk.green(`✓ custom avatar items loaded into ${target(remote)}`))
	})

/**
 * Grant every player the custom avatar item that replaced an avatar item they own: an
 * `inventory` row whose descriptor a storefront dump lists as a `LegacyAvatarItemDesc` earns
 * its `DownloadableAvatarItemId` in `inventory_custom`, when `custom_avatar_item` holds it (so
 * run `cai-load` first). The pairs are read from the dumps on every run, so a changed dump
 * needs no regeneration. Re-runnable: what a player already owns is skipped, nothing is
 * removed, and no gift box is sent — the item simply appears in what they own.
 */
const caiGrantLegacy = new Command('cai-grant-legacy')
	.description(
		'Grant the custom avatar items that replaced legacy avatar items players own (re-runnable)'
	)
	.option('--dry-run', 'List what would be granted, per player (read-only), change nothing', false)
	.option('--account <id>', "With --dry-run: list one player's missing items")
	.option('--username <name>', 'With --dry-run: the same, by username')
	.option('--limit <n>', 'With --dry-run: how many players the summary lists', '50')
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (opts) => {
		const remote = resolveRemote(opts)
		const onePlayer = opts.account != null || opts.username != null
		if (onePlayer && !opts.dryRun) {
			throw new Error('--account / --username only narrow a --dry-run; the grant covers everyone')
		}
		const storefrontsDir = path.join(getRepoRoot(), STOREFRONTS_DIR)
		const names = (await fs.readdir(storefrontsDir)).filter((n) => /^sf.*\.json$/.test(n))
		const storefronts: unknown[] = []
		for (const name of names) {
			const text = await fs.readFile(path.join(storefrontsDir, name), 'utf8')
			storefronts.push(JSON.parse(text.replace(/^\uFEFF/, '')) as unknown)
		}
		const map = legacyAvatarItemMap(storefronts)
		if (map.size === 0) throw new Error(`no LegacyAvatarItemDesc pairs in ${STOREFRONTS_DIR}`)
		const statements = legacyGrantStatements(map)
		console.log(
			`${map.size} legacy → custom avatar item pairs from ${names.length} storefronts, as ${statements.length} statement(s), against ${target(remote)}`
		)
		if (opts.dryRun) {
			let accountId: number | undefined
			if (onePlayer) {
				const { where, label } = whereClause(opts.account, opts.username)
				const found = (
					await execSql<{ account_id: number }>(
						`SELECT account_id FROM account WHERE ${where}`,
						remote
					)
				).results[0]
				if (!found) throw new Error(`no account found for ${label} on ${target(remote)}`)
				accountId = found.account_id
			}

			// Deduped on (account, item): two inventory rows can earn the same item.
			const grants = new Map<string, LegacyGrantPreviewRow & { descs: string[] }>()
			for (const sql of legacyGrantPreviewStatements(map, accountId)) {
				for (const row of (await execSql<LegacyGrantPreviewRow>(sql, remote, 'econ')).results) {
					const key = `${row.account_id}:${row.custom_avatar_item_id}`
					const seen = grants.get(key)
					if (seen) seen.descs.push(row.avatar_item_desc)
					else grants.set(key, { ...row, descs: [row.avatar_item_desc] })
				}
			}
			const perAccount = new Map<number, Array<LegacyGrantPreviewRow & { descs: string[] }>>()
			for (const grant of grants.values()) {
				const list = perAccount.get(grant.account_id) ?? []
				list.push(grant)
				perAccount.set(grant.account_id, list)
			}

			if (accountId !== undefined) {
				const items = perAccount.get(accountId) ?? []
				const table = new Table({ head: ['item', 'custom avatar item id', 'from inventory'] })
				for (const item of items.sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))) {
					table.push([item.name ?? '', item.custom_avatar_item_id, item.descs.join('\n')])
				}
				if (items.length > 0) console.log(table.toString())
				console.log(
					chalk.cyan(
						`--dry-run: account ${accountId} would get ${items.length} item(s); nothing was written.`
					)
				)
				return
			}

			const limit = Number(opts.limit)
			if (!Number.isInteger(limit) || limit < 1)
				throw new Error('--limit must be a positive integer')
			const ranked = [...perAccount].sort(([a, x], [b, y]) => y.length - x.length || a - b)
			const shown = ranked.slice(0, limit)
			const usernames = new Map<number, string>()
			if (shown.length > 0) {
				const rows = (
					await execSql<{ account_id: number; username: string | null }>(
						`SELECT account_id, json_extract(data, '$.username') AS username FROM account
						 WHERE account_id IN (${shown.map(([id]) => id).join(', ')})`,
						remote
					)
				).results
				for (const r of rows) usernames.set(r.account_id, r.username ?? '')
			}
			const table = new Table({ head: ['account', 'username', 'items to grant'] })
			for (const [id, items] of shown) {
				table.push([String(id), usernames.get(id) ?? '', String(items.length)])
			}
			if (shown.length > 0) console.log(table.toString())
			const counts = ranked.map(([, items]) => items.length)
			const median = counts.length === 0 ? 0 : counts[Math.floor(counts.length / 2)]
			console.log(
				`${grants.size} item(s) for ${perAccount.size} player(s); most ${counts[0] ?? 0}, median ${median}` +
					(ranked.length > shown.length ? ` (top ${shown.length} shown; --limit for more)` : '')
			)
			console.log(
				chalk.cyan(
					"--dry-run: nothing was written. --account <id> / --username <name> lists one player's items."
				)
			)
			return
		}

		const count = async (): Promise<number> =>
			Number(
				(await execSql('SELECT COUNT(*) AS n FROM inventory_custom', remote, 'econ')).results[0]
					?.n ?? 0
			)
		const before = await count()
		const file = path.join(os.tmpdir(), `recflare-cai-grant-legacy-${Date.now()}.sql`)
		await fs.writeFile(file, statements.join('\n'))
		try {
			await execSqlFile(file, remote, 'econ')
		} finally {
			await fs.remove(file)
		}
		const granted = (await count()) - before
		console.log(chalk.green(`✓ ${granted} custom avatar item(s) granted on ${target(remote)}`))
	})

/**
 * A readable one-time password: four groups of four from an unambiguous alphabet (no
 * 0/O/1/I/l), e.g. `k7Qm-x2Vd-9pLr-Tn4w`. ~82 bits of entropy, which the login grant's
 * 5-attempt burn and short lifetime make far more than enough — the grouping is for an
 * operator to read it out or paste it, not a security margin.
 */
function randomLoginPassword(): string {
	const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
	const bytes = crypto.getRandomValues(new Uint8Array(16))
	const chars = Array.from(bytes, (b) => alphabet[b % alphabet.length])
	return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-')
}

const loginAs = new Command('login-as')
	.description("Mint a temporary one-time password to sign into an account (needs ADMIN_LOGIN_AS=on)")
	.option('--account <id>', 'Account id to target')
	.option('--username <name>', 'Username to target (case-insensitive)')
	.option('--minutes <n>', 'How long the temporary password stays valid', '10')
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (opts) => {
		const { where, label } = whereClause(opts.account, opts.username)
		const remote = resolveRemote(opts)
		const minutes = Number(opts.minutes)
		if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
			throw new Error('--minutes must be a whole number of minutes between 1 and 1440')
		}

		// Resolve the account first: we key the grant (and the audit row) by account id, and a
		// clear "no such account" beats a silent no-op INSERT that matched nothing.
		const found = await execSql<{ accountId: number; username: string | null }>(
			`SELECT json_extract(data, '$.accountId') AS accountId,
				json_extract(data, '$.username') AS username
			 FROM account WHERE ${where}`,
			remote
		)
		const account = found.results[0]
		if (!account) throw new Error(`no account found for ${label} on ${target(remote)}`)

		const password = randomLoginPassword()
		const hash = await hashPassword(password)
		const now = Math.floor(Date.now() / 1000)
		const expiresAt = now + minutes * 60

		await execSql(
			`INSERT INTO account_login_grant (account_id, code_hash, attempts, created_at, expires_at)
			 VALUES (${account.accountId}, '${sqlStr(hash)}', 0, ${now}, ${expiresAt})
			 ON CONFLICT (account_id) DO UPDATE SET
				code_hash = excluded.code_hash,
				attempts = 0,
				created_at = excluded.created_at,
				expires_at = excluded.expires_at`,
			remote
		)

		// A durable record that a grant was minted, beside the `impersonation_login` the worker
		// writes when it is redeemed. The CLI has no operator identity to attribute it to
		// (anyone who can run this already has full D1 access), so the row documents the act,
		// not an author.
		const auditData = JSON.stringify({ expiresInMinutes: minutes, source: 'cli login-as' })
		await execSql(
			`INSERT INTO audit_log (player_id, action, data, date)
			 VALUES (${account.accountId}, 'impersonation_grant_created', '${sqlStr(auditData)}', '${new Date().toISOString()}')`,
			remote,
			'api'
		)

		const loginName = account.username ?? String(account.accountId)
		console.log(`Minted a temporary login for ${label} on ${target(remote)}`)
		console.log('')
		console.log(`  ${chalk.bold('Sign in as:')}  ${loginName}`)
		console.log(`  ${chalk.bold('Password:')}    ${chalk.green(password)}`)
		console.log(`  ${chalk.bold('Valid for:')}   ${minutes} minute(s), one use`)
		console.log('')
		console.log(
			chalk.yellow(
				'Requires ADMIN_LOGIN_AS=on for this environment. The account owner can still sign in\n' +
					'with their real password; this does not change or reveal it.'
			)
		)
	})

const lookup = new Command('lookup')
	.description('Print an account by id or username')
	.option('--account <id>', 'Account id to look up')
	.option('--username <name>', 'Username to look up (case-insensitive)')
	.option('--local', 'Target the local dev database (the default).', false)
	.option('--remote', 'Target the deployed database instead of the local dev database.', false)
	.action(async (opts) => {
		const { where, label } = whereClause(opts.account, opts.username)
		const remote = resolveRemote(opts)
		const sql = `SELECT
			json_extract(data, '$.accountId') AS accountId,
			json_extract(data, '$.username') AS username,
			json_extract(data, '$.platform') AS platform,
			json_extract(data, '$.platformId') AS platformId,
			json_extract(data, '$.createdAt') AS createdAt,
			json_extract(data, '$.lastLoginTime') AS lastLoginTime,
			(json_extract(data, '$.passwordHash') IS NOT NULL) AS hasPassword,
			(json_extract(data, '$.isAdmin') = 1) AS isAdmin,
			(json_extract(data, '$.isDeveloper') = 1) AS isDeveloper,
			(json_extract(data, '$.isModerator') = 1) AS isModerator,
			(json_extract(data, '$.isInfluencer') = 1) AS isInfluencer,
			(json_extract(data, '$.hasStudio') = 1) AS hasStudio
			FROM account WHERE ${where}`
		const res = await execSql(sql, remote)
		const row = res.results[0]
		if (!row) {
			console.log(chalk.yellow(`no account found for ${label} on ${target(remote)}`))
			return
		}
		const asText = (v: unknown): string =>
			v == null
				? ''
				: typeof v === 'object'
					? JSON.stringify(v)
					: String(v as number | string | boolean)
		const boolKeys = new Set([
			'hasPassword',
			'isAdmin',
			'isDeveloper',
			'isModerator',
			'isInfluencer',
			'hasStudio',
		])
		const table = new Table()
		for (const [key, value] of Object.entries(row)) {
			const shown = boolKeys.has(key) ? (value === 1 ? 'yes' : 'no') : asText(value)
			table.push({ [key]: shown })
		}
		console.log(table.toString())
	})

export const adminCmd = new Command('admin')
	.description('Operator tools for accounts on the shared recflare D1 database')
	// Bare `admin` (no subcommand) prints help and exits cleanly, rather than
	// commander's default "missing command" error (exit 1).
	.action((_opts, command: Command) => command.outputHelp())
	.addCommand(setPassword)
	.addCommand(clearPassword)
	.addCommand(grantAdmin)
	.addCommand(grantDeveloper)
	.addCommand(grantModerator)
	.addCommand(grantInfluencer)
	.addCommand(grantPlus)
	.addCommand(grantStudio)
	.addCommand(reloadPlus)
	.addCommand(caiLoad)
	.addCommand(caiGrantLegacy)
	.addCommand(loginAs)
	.addCommand(lookup)
	.addHelpText(
		'after',
		`
Select an account with --account <id> or --username <name>.
Target --local (default) or --remote (production; needs RECFLARE_D1 in .env).
Add --help to any subcommand for its options, e.g. \`runx admin set-password --help\`.

Examples:
  $ runx admin set-password --account 1               # prompts, hidden
  $ echo "s3cret" | runx admin set-password --account 1
  $ runx admin clear-password --username alice
  $ runx admin grant-admin --account 1 [--revoke]    # top staff role; the ONLY way to make one
  $ runx admin grant-developer --account 1 [--revoke]
  $ runx admin grant-moderator --username alice --remote
  $ runx admin grant-plus --username alice          # Rec Room Plus; takes effect next login
  $ runx admin reload-plus 1000 --remote            # +1000 tokens to every Plus subscriber
  $ runx admin reload-plus 1000 --dry-run           # just list them
  $ runx admin cai-load                             # merge every committed first-party export (local)
  $ runx admin cai-load --remote --file path/to/export.json
  $ runx admin cai-grant-legacy --remote            # owned legacy items → their custom avatar items
  $ runx admin cai-grant-legacy --remote --dry-run --username alice   # what alice would get
  $ runx admin login-as --username alice --remote    # one-time password to sign in as alice
  $ runx admin login-as --account 5 --minutes 30     # valid 30 min instead of the default 10
  $ runx admin lookup --username alice --remote`
	)
