/**
 * RecFlare's staff roles, as the token's `role` claim names them, with the labels the site shows.
 * Mirrors `STAFF_ROLES` in the server's `@repo/jwt/src/roles`, highest first:
 *
 *   admin ⊃ developer ⊃ moderator
 *
 * Cosmetic only: the server decides what each role may do.
 */
export const STAFF_ROLES = ['admin', 'developer', 'moderator'] as const

export type StaffRole = (typeof STAFF_ROLES)[number]
export type GrantableStaffRole = Exclude<StaffRole, 'admin'>

export const STAFF_ROLE_LABEL: Record<StaffRole, string> = {
	admin: 'Admin',
	developer: 'Developer',
	moderator: 'Moderator',
}

/** "@name is now …" */
export const STAFF_ROLE_NOUN: Record<GrantableStaffRole, string> = {
	developer: 'a developer',
	moderator: 'a moderator',
}

/** Whether a role string is one of the staff roles. */
export function isStaffRole(role: unknown): role is StaffRole {
	return typeof role === 'string' && (STAFF_ROLES as readonly string[]).includes(role)
}

/**
 * The roles a viewer may hand out from the web, in hierarchy order: a developer Moderator, an
 * admin Developer too. Admin itself is never granted from the web, only from the CLI.
 */
export function grantableStaffRoles(admin: boolean): GrantableStaffRole[] {
	return STAFF_ROLES.filter(
		(r): r is GrantableStaffRole => r !== 'admin' && (admin || r !== 'developer')
	)
}
