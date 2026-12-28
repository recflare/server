/**
 * The `/api/staff/*` routes that www worker (`../www.app.ts`) implements.
 * Every staff page calls only these (routes.ts `SECTION_NEEDS` lists each page's calls, and the
 * tests check them against this list).
 *
 * Keep this in sync with the `.get`/`.post`/… `/api/staff/...` declarations in
 * `apps/www/src/www.app.ts`. Paths are matched after the `/api/staff` prefix.
 *
 * Response-shape verification (www handlers vs this panel's types): the panel's domain
 * types and RecFlare's DB rows both descend from Rec Room's schema, so the wired pages line up
 * without adapters. Confirmed field-for-field:
 *   - reports (`searchReports` → {reports: ReportRow[], total}), report detail, bans
 *     (`getBansInForce` → ReportRow[]): our `ReportRow` matches `reports-db.ts`'s. `banState` reads
 *     `banned` + `ban_expires`, both sent.
 *   - player history (`/players/:id` → {playerId, reports, warnings, activeBan, blockedBy}):
 *     `getActiveBan` returns `ReportRow | null`; `warning` columns match our `Warning`. `blockedBy`
 *     is `resolveBan`'s match: the ban enforced on them, their own or a linked account's.
 *   - bulk gifts (`/online|/rooms/:id|/discord-roles/:id/gift-tokens`): all return `{..., paid:
 *     number[]}`, which the drop forms read.
 * Everything else goes to the game services directly: filing a report goes to `{api}`
 * `POST /api/PlayerReporting/v3/create`, renames to `{accounts}`, room moderation to `{rooms}` and
 * `{match}`, as the previous client's admin page did.
 */
type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/** One real route: the HTTP methods RecFlare serves and a matcher for the path after `/api/staff`. */
interface RealRoute {
	methods: Method[]
	match: RegExp
}

// `:id`/`:slug`/… become path-segment captures. Order does not matter; any match counts.
const REAL_ROUTES: RealRoute[] = [
	// Moderation reports + bans
	{ methods: ['GET'], match: /^\/reports$/ },
	{ methods: ['GET'], match: /^\/reports\/top-reported$/ },
	{ methods: ['GET', 'DELETE'], match: /^\/reports\/[^/]+$/ },
	{ methods: ['POST'], match: /^\/reports\/[^/]+\/ban$/ },
	{ methods: ['GET'], match: /^\/bans$/ },
	// Players
	{ methods: ['GET'], match: /^\/players\/[^/]+$/ },
	{ methods: ['GET'], match: /^\/players\/[^/]+\/linked$/ },
	{
		methods: ['POST'],
		match:
			/^\/players\/[^/]+\/(gift-tokens|gift-item|gift-xp|grant-plus|username-changes|clear-password|clear-dorm|clear-ips|mark-images-invisible)$/,
	},
	// Bulk gift targets
	{ methods: ['POST'], match: /^\/rooms\/[^/]+\/(gift-tokens|gift-consumable)$/ },
	{ methods: ['POST'], match: /^\/online\/gift-tokens$/ },
	{ methods: ['POST'], match: /^\/discord-roles\/[^/]+\/gift-tokens$/ },
	{ methods: ['POST'], match: /^\/discord-roles\/(sync|supporter-gift)$/ },
	// Sandbox, account flags, staff roles
	{ methods: ['GET', 'PUT'], match: /^\/sandbox$/ },
	{ methods: ['GET', 'PUT'], match: /^\/account-flags$/ },
	{ methods: ['GET'], match: /^\/staff-roles$/ },
	{ methods: ['PUT'], match: /^\/players\/[^/]+\/staff-role$/ },
	// Studio access
	{ methods: ['GET', 'POST'], match: /^\/studio-access$/ },
	{ methods: ['DELETE'], match: /^\/studio-access\/[^/]+$/ },
	// Curated lists
	{ methods: ['GET'], match: /^\/lists$/ },
	{ methods: ['GET', 'PUT'], match: /^\/lists\/[^/]+$/ },
]

const STAFF_PREFIX = '/api/staff'

/**
 * True when the www worker serves this staff route for this method. `pathname` is a full
 * path like `/api/staff/bans`; a query string, if any, must already be stripped.
 */
export function isRealStaffEndpoint(method: string, pathname: string): boolean {
	if (!pathname.startsWith(STAFF_PREFIX + '/') && pathname !== STAFF_PREFIX) return false
	const rest = pathname.slice(STAFF_PREFIX.length) || '/'
	const m = method.toUpperCase() as Method
	return REAL_ROUTES.some((r) => r.match.test(rest) && r.methods.includes(m))
}
