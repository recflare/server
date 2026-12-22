/**
 * Role-based access control for RecFlare's staff roles, the ONE source of truth for who may
 * do what. Both the workers (every `/api/staff/*` gate and the dev-only game endpoints) and
 * the website bundle import this, so a permission is defined once and enforced the same way
 * on both sides — the server decides, the client only uses it to show or hide controls.
 *
 * Built on `@rbac/rbac`, whose engine resolves role inheritance for us. The hierarchy is:
 *
 *     admin  ⊃  developer  ⊃  moderator
 *
 * i.e. a developer can do everything a moderator can, and an admin everything a developer
 * can. That mirrors the token `auth` mints: an admin account carries all three role strings
 * in its `role` claim, a developer carries `developer` + `moderator`, a moderator just
 * `moderator` (see `apps/auth`'s `accountRoles`). Because every inherited role is already in
 * the claim, a client-side `tokenRoles().includes('developer')` is itself hierarchy-aware;
 * this module is what the SERVER checks, and is also available to the client for parity.
 *
 * One permission per action: every gate names what it guards (`reports:act`, `gifts:send`, …)
 * and {@link RBAC_ROLES} alone decides which role holds it. Nobody may grant Admin from the
 * web (that stays `runx admin grant-admin`), so no permission for it exists.
 *
 * No worker imports `@rbac/rbac` directly: it is a dependency of this package, reached only
 * through {@link can}. Kept dependency-light (the engine + `zod`) so the browser bundle can
 * import `@repo/jwt/src/rbac` the same way it imports `@repo/jwt/src/roles`.
 */

import RBAC from '@rbac/rbac'

import type { Roles } from '@rbac/rbac'

/**
 * Every permission a staff gate checks, one per action. Call sites name the action they guard;
 * which role holds it is decided ONLY by {@link RBAC_ROLES} below, so moving a power between
 * roles is a one-line change there and never a change at the call site.
 */
export const PERMISSIONS = {
	// ---- Any staff -----------------------------------------------------------------------
	/** Reach the staff surface at all: the `/api/staff/*` gate, notify's internal endpoints. */
	STAFF_ACCESS: 'staff:access',

	// ---- Moderation ----------------------------------------------------------------------
	/** Read reports, the top-reported list and the bans in force. */
	REPORTS_VIEW: 'reports:view',
	/** Ban or warn from a report, and delete a report. */
	REPORTS_ACT: 'reports:act',
	/** A player's moderation history and their linked accounts. */
	PLAYERS_VIEW: 'players:view',
	/** Account fixes: extra username changes, clear password, clear dorm. */
	PLAYERS_FIX: 'players:fix',
	/** Set another player's username or display name (`accounts`' `PUT /account/:id/…`). */
	PLAYERS_RENAME: 'players:rename',
	/** Act on a room the caller doesn't manage: edit, kick, take down, clear instances. */
	ROOMS_MODERATE: 'rooms:moderate',
	/** Take down someone else's photo or invention. */
	CONTENT_MODERATE: 'content:moderate',
	/** Read another account's Studio grants (the SDK's registry check). */
	STUDIO_GRANTS_VIEW: 'studio:grants-view',

	// ---- Developer -----------------------------------------------------------------------
	/** Gift tokens, items or XP to a player, a room, everyone online or a Discord role. */
	GIFTS_SEND: 'gifts:send',
	/** Grant Rec Room Plus. */
	PLUS_GRANT: 'plus:grant',
	/** Run the Discord role sweep and the supporter gift now. */
	DISCORD_SYNC: 'discord:sync',
	/** Server-wide broadcasts and Coach messages. */
	BROADCAST_SEND: 'broadcast:send',
	/** Delete a room the caller doesn't own. */
	ROOMS_DELETE: 'rooms:delete',
	/** Sign a video upload to storage. */
	VIDEO_UPLOAD: 'video:upload',
	/** Upload into the developer-only Roomie equipment slots (104, 203). */
	AVATAR_DEV_SLOTS: 'avatar-studio:dev-slots',
	/** Manage other creators' avatar items in Studio. */
	AVATAR_ITEMS_MANAGE: 'avatar-studio:items-manage',
	/** Select the Employee badge. */
	BADGE_EMPLOYEE: 'badge:employee',
	/** Grant or revoke Studio, Avatar Studio and screen-share access. */
	STUDIO_ACCESS_MANAGE: 'studio-access:manage',
	/** Edit the hand-curated discovery lists. */
	LISTS_MANAGE: 'lists:manage',
	/** Opt oneself into the sandbox voice servers. */
	SANDBOX_USE: 'sandbox:use',
	/** List and set account flags: the hand-kept role lists, and the sandbox players. */
	ACCOUNT_FLAGS_MANAGE: 'account-flags:manage',
	/** Grant or revoke the Moderator role from the web panel. */
	GRANT_MODERATOR: 'staff-role:grant-moderator',
	/** Grant or revoke the Influencer role (partner program) from the web panel. */
	GRANT_INFLUENCER: 'staff-role:grant-influencer',
	/** Grant or revoke first-party Avatar Studio authoring access. */
	GRANT_ARTTEAM: 'staff-role:grant-artteam',
	/** Grant or revoke the two event-broadcasting roles (make broadcast events, guest broadcaster). */
	GRANT_BROADCASTER: 'staff-role:grant-broadcaster',

	// ---- Admin ---------------------------------------------------------------------------
	/** Grant or revoke the Developer role from the web panel. Admin itself is CLI-only. */
	GRANT_DEVELOPER: 'staff-role:grant-developer',
} as const

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS]

const P = PERMISSIONS

/**
 * The whole policy: which role holds which permission, with inheritance (admin inherits
 * developer, developer inherits moderator). Edit this to move a power between roles.
 */
export const RBAC_ROLES: Roles = {
	moderator: {
		can: [
			P.STAFF_ACCESS,
			P.REPORTS_VIEW,
			P.REPORTS_ACT,
			P.PLAYERS_VIEW,
			P.PLAYERS_FIX,
			P.PLAYERS_RENAME,
			P.ROOMS_MODERATE,
			P.CONTENT_MODERATE,
			P.STUDIO_GRANTS_VIEW,
		],
	},
	developer: {
		can: [
			P.GIFTS_SEND,
			P.PLUS_GRANT,
			P.DISCORD_SYNC,
			P.BROADCAST_SEND,
			P.ROOMS_DELETE,
			P.VIDEO_UPLOAD,
			P.AVATAR_DEV_SLOTS,
			P.AVATAR_ITEMS_MANAGE,
			P.BADGE_EMPLOYEE,
			P.STUDIO_ACCESS_MANAGE,
			P.LISTS_MANAGE,
			P.SANDBOX_USE,
			P.ACCOUNT_FLAGS_MANAGE,
			P.GRANT_MODERATOR,
			P.GRANT_INFLUENCER,
			P.GRANT_ARTTEAM,
			P.GRANT_BROADCASTER,
		],
		inherits: ['moderator'],
	},
	admin: {
		can: [P.GRANT_DEVELOPER],
		inherits: ['developer'],
	},
}

/** The role names this policy knows, so {@link can} can skip non-staff roles cheaply. */
const KNOWN_ROLES = new Set(Object.keys(RBAC_ROLES))

// Built once at module load and reused; the engine resolves inheritance up front.
const engine = RBAC({ enableLogger: false })(RBAC_ROLES)

/**
 * Whether ANY of the caller's token roles grants `permission`. The token's `role` claim is an
 * array (`['developer', 'moderator']`, …); a player's non-staff roles (`screenshare`,
 * `junior`, `influencer`, `betastudio`) are simply not in the policy and are skipped. Returns
 * false for a null/empty role list — the shape `validateAndGetRoles` returns for no token.
 */
export async function can(
	roles: readonly string[] | null | undefined,
	permission: Permission
): Promise<boolean> {
	if (!roles) return false
	for (const role of roles) {
		if (KNOWN_ROLES.has(role) && (await engine.can(role, permission))) return true
	}
	return false
}
