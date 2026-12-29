export {
	validateAndGetAccountId,
	validateAndGetBuild,
	validateAndGetPlatform,
	validateAndGetPlus,
	validateAndGetRoles,
	validateAndGetVersion,
	generateToken,
	generateStudioBuildValidationToken,
	validateStudioBuildValidationToken,
	studioBuildValidationId,
	generatePhotonAuthToken,
	generateIdentityAssertion,
	validateIdentityAssertion,
	IDENTITY_ASSERTION_TTL_SECONDS,
	TOKEN_TTL_SECONDS,
} from './jwt'
export type { IdentityAssertion, PhotonAuthClaims } from './jwt'
export { isStaff, STAFF_ROLES } from './roles'
export type { StaffRole } from './roles'
export { can, PERMISSIONS, RBAC_ROLES } from './rbac'
export type { Permission } from './rbac'
