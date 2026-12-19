import { Hono } from 'hono'
import { describeRoute, openAPIRouteHandler } from 'hono-openapi'
import { useWorkersLogger } from 'workers-tagged-logger'

import {
	Accessibility,
	addWebScreenFlag,
	areFriends,
	canManageRoom,
	clearNowPlaying,
	ClubMembershipType,
	countOnlinePlayers,
	createRoomInstance,
	createRoomInvite,
	createWebScreen,
	currentSong,
	deleteEmptyRoomInstances,
	deleteExpiredPresence,
	deletePresence,
	deleteRoomInstances,
	deleteRoomInvite,
	GAME_VERSION,
	gameBuild,
	getAccount,
	getClubMembers,
	getClubSummary,
	getExpiredPresenceAccountIds,
	getExpiredPresenceInstanceIds,
	getFriendIds,
	getJoinableInstance,
	getLatestRoomInviteBetween,
	getMostActiveClubhouses,
	getMostFilledJoinableInstance,
	getPartyMemberInstance,
	getPlayerDormRoom,
	getPlayerIdsInRoom,
	getPlayerRoomFlags,
	getPresence,
	getPresences,
	getRoomById,
	getRoomByName,
	getRoomInstance,
	getRoomInstancesByRoom,
	getRoomInstanceSummariesByRoom,
	getRoomInvite,
	getSharedPrivateInstance,
	getStoredRoomInstance,
	getWebScreen,
	hasRoomInviteTo,
	InviteMode,
	isClubMember,
	isMatchmakingPolicy,
	isPlayerBannedFromRoom,
	isPlayerDorm,
	isRolloutGameVersion,
	listWebSites,
	MatchmakingErrorCode,
	mayMakeWebScreens,
	MessageType,
	MOST_ACTIVE_CLUBHOUSE_LIMIT,
	normalizeWebUrl,
	parseGameBuilds,
	putPlayerSettingsIfChanged,
	readPlayerSettings,
	recordRoomVisit,
	recordStat,
	refreshInstanceFullness,
	retireRoomInstances,
	Role,
	rolloutGameBuilds,
	RoomInstanceType,
	roomRoles,
	setNowPlaying,
	setPresence,
	setRoomInstanceInProgress,
	setRoomInstanceMatchmakingPolicy,
	setRoomInstancePrivate,
	subRoomDataBlob,
	takeRateLimit,
	webSiteAllows,
	withDatabase,
	writeAuditLog,
} from '@repo/domain'
import {
	logger,
	withCleanSpec,
	withDefaultCors,
	withNotFound,
	withOnError,
} from '@repo/hono-helpers'
import {
	can,
	generatePhotonAuthToken,
	PERMISSIONS,
	validateAndGetAccountId,
	validateAndGetRoles,
	validateAndGetVersion,
} from '@repo/jwt'

// The account-wide ban lives on a `report` row, whose table the api worker owns; its
// db module is plain D1 queries with no runtime deps, so it imports cleanly here (the
// same way econ reads api's inventions-db).
import { banEvasionMatch, resolveBan } from '../../api/src/bans-db'
// The player-event tables are the api worker's too (same plain-D1 shape as bans-db):
// `/matchmake/event` needs the event's room and the caller's invite row.
import {
	canBroadcastEvent,
	getEventById,
	getEventResponse,
	getEventTags,
	getGoingPlayerIds,
	startEventBroadcast,
	stopEventBroadcast,
	toEventNotification,
} from '../../api/src/events-db'
import { censorSwears, removeUnrenderableText } from '../../api/src/sanitize'
// Value import of the notify worker's NotificationType enum (its bundle has no runtime
// deps), so /invite sends a typed MessageReceived frame instead of a magic number.
import { getPartyMemberIds } from '../../chat/src/thread-db'
import { NotificationType } from '../../notify/src/notification-types'
import {
	ActiveClubhouseDto,
	AUTHED,
	AvoidJuniorsRequest,
	AvoidJuniorsResponse,
	BatchPlayerDto,
	BatchPlayerIdsRequest,
	ConnectionInfoResponse,
	CorrelationIdRequest,
	EMPTY_OK,
	ExclusiveLoginResponse,
	form,
	InProgressRequest,
	InstanceIdResponse,
	InviteRequest,
	InviteResponse,
	JoinModeRequest,
	json,
	jsonBody,
	LoginLockRequest,
	MatchmakeResponse,
	MatchmakeRoomRequest,
	MatchmakeRoomV2Request,
	MatchmakeV2Response,
	MatchPolicyRequest,
	NotifyDisconnectRequest,
	NowPlayingRequest,
	PlayerDto,
	QosRegion,
	RoomInstanceDto,
	RoomInstanceSummaryDto,
	StatusVisibilityRequest,
	TachyonBroadcastRequest,
	TachyonBroadcastResponse,
	TachyonEventResponse,
	UNAUTHORIZED_RESPONSE,
	VrMovementModeRequest,
} from './openapi'

import type { Context } from 'hono'
import type { DescribeRouteOptions } from 'hono-openapi'
import type { Room, StoredPresence, StoredSong } from '@repo/domain'
import type { App, Env } from './context'

/**
 * The matchmaking surface. Rooms and room instances are D1-backed (matchmaking
 * finds/creates a `room_instance` row per session); player lookups still fall back
 * to default values when nothing is found. Presence is D1-backed too (the
 * `presence` table; see @repo/domain's presence-db).
 *
 * Auth-gated routes still validate the Bearer JWT issued by the `auth` worker.
 */

/**
 * The connection fields the client expects on a player payload but that only ever
 * carry a value in a matchmaking response — the photon/voice credentials for the
 * instance you were just placed into. Reading someone else's presence never hands
 * out credentials, so they're always null here; the client needs the keys present.
 */
const NULL_CONNECTION_INFO = {
	photonAuthToken: null,
	photonRealtimeAppId: null,
	photonVoiceAppId: null,
	photonChatAppId: null,
	photonRegion: null,
	photonRoomId: null,
	voiceConnectionInfo: null,
	voiceServerId: null,
	experiments: null,
} as const

/**
 * The Photon region every session runs in, when the operator names none. Unlike the app
 * ids below this has a real default: it is stamped on every room instance, and an instance
 * carrying an empty region is one the client can't connect to. `us` resolves to us-east1.
 */
const DEFAULT_PHOTON_REGION = 'us'

/** A var's value, or the fallback when it is unset, empty, or only whitespace. */
function varOr(value: string | undefined, fallback: string): string {
	return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/**
 * The Photon credentials `GET /player/connection-info` hands out, from the operator's vars.
 *
 * The app ids default to EMPTY — this repo ships no Photon application of its own, and
 * baking somebody else's ids in would silently point every player at an app the operator
 * doesn't control. A deployment that wants working voice and networking sets all three
 * (`PHOTON_REALTIME_APP_ID`, `PHOTON_VOICE_APP_ID`, `PHOTON_CHAT_APP_ID`); until then the
 * client is handed empty ids and connects to nothing, which is the honest answer for a
 * server with no Photon apps configured. They are not secrets — the client receives all
 * three in the clear — so they are plain vars rather than Secrets Store entries.
 *
 * `photonRegion` is the exception, and is ALSO stamped on every room instance
 * ({@link instancePhotonRegion}): the two must not disagree, since the client connects to
 * the region on its instance and authenticates against the app named here. One var feeds
 * both for that reason.
 */
function photonApps(env: Env) {
	return {
		photonRealtimeAppId: varOr(env.PHOTON_REALTIME_APP_ID, ''),
		photonVoiceAppId: varOr(env.PHOTON_VOICE_APP_ID, ''),
		photonChatAppId: varOr(env.PHOTON_CHAT_APP_ID, ''),
		photonRegion: instancePhotonRegion(env),
	}
}

/**
 * The Photon region every room instance is stamped with. Pinned to one region for the whole
 * deployment: the QoS list the client probes ranks regions it can't act on here, since an
 * instance carries whichever region this says. Defaults to {@link DEFAULT_PHOTON_REGION}.
 */
function instancePhotonRegion(env: Env): string {
	return varOr(env.PHOTON_REGION, DEFAULT_PHOTON_REGION)
}

/**
 * One Tachyon server this deployment can put a session on: where the client connects
 * (`host:port`) and the cosmetic id it displays for it.
 */
interface TachyonServer {
	hostPort: string
	serverId: string
}

/**
 * The Tachyon servers sessions are spread across, from `TACHYON_HOST_PORT` — a
 * comma-separated list of `host:port` entries. EMPTY when the var is unset: recflare
 * runs no Tachyon server of its own, and a client handed an address that answers
 * nothing is worse off than one told there is no voice server at all.
 *
 * An entry's POSITION in the list is its identity: `voiceServerId` is generated from it
 * (`tachyon-1`, `tachyon-2`, …) rather than configured, so the same host may appear
 * twice and count as two servers — which is what one box running several server slots
 * looks like from here. The id is cosmetic (the client connects to the address and
 * never sends the id anywhere), but it is positional, so inserting an entry renames
 * every server after it.
 */
function tachyonPool(hostPorts: string, idPrefix = 'tachyon-'): TachyonServer[] {
	return hostPorts
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry !== '')
		.map((hostPort, i) => ({ hostPort, serverId: `${idPrefix}${i + 1}` }))
}

/** What the connection info carries when there is no Tachyon server to name. */
const NO_TACHYON_SERVER: TachyonServer = { hostPort: '', serverId: '' }

/**
 * The Tachyon server a room instance runs on — the whole of the distributed selection,
 * and deliberately a pure function of the instance id rather than a stored assignment.
 *
 * The point of a server assignment is that everyone in one instance is handed the SAME
 * one: the player whose matchmake created the instance and everyone who joins it later
 * each call `GET /player/connection-info` separately, so an assignment made per REQUEST
 * (random, round-robin over a counter, least-loaded) would scatter one session across
 * the pool. Deriving it from the instance id instead makes every caller compute the same
 * answer without coordinating, needs no column to persist and no cleanup when the
 * instance is swept, and answers for instances created before this existed.
 *
 * Instance ids are sequential ({@link createRoomInstance} allocates `MAX(id) + 1`), so
 * the modulo hands successive instances to successive servers: a plain round-robin over
 * instances, which is the spread a real allocator would aim for anyway. Changing the
 * pool DOES move live instances — the list is the assignment — so add entries to the
 * end and expect a session mid-flight to be told a different server when you don't.
 *
 * `roomInstanceId` 0 means the caller resolved to no instance at all (they're in no
 * room, or named one that doesn't exist); they get no server rather than server one.
 */
function tachyonServerFor(
	pool: TachyonServer[],
	roomInstanceId: number,
	eventId = 0
): TachyonServer {
	if (pool.length === 0 || roomInstanceId <= 0) return NO_TACHYON_SERVER
	// Every instance of one multi-instance event shares a server: Tachyon mirrors a
	// broadcaster (avatar, voice, chat) and counts the In Event total across the instances
	// it hosts, so instances spread over the pool would never see each other.
	return pool[(eventId > 0 ? eventId : roomInstanceId) % pool.length] ?? NO_TACHYON_SERVER
}

/**
 * The prefix of a sandbox server's generated id (see {@link tachyonPoolFor}) — `dev-1`,
 * `dev-2` rather than the live pool's `tachyon-N`, so the (cosmetic) id the client
 * displays says which pool it is on. The rollout pool's is `rollout-N` for the same reason.
 */
const SANDBOX_TACHYON_SERVER_ID_PREFIX = 'dev-'
const ROLLOUT_TACHYON_SERVER_ID_PREFIX = 'rollout-'

/** What decides which Tachyon pool a caller is served from; see {@link tachyonPoolFor}. */
interface TachyonCaller {
	/** The account's `isSandbox` flag. */
	isSandbox: boolean
	/** Running a build served the rollout pool (`tachyonRolloutGameBuilds`, off the token's `rn.ver`). */
	isRollout: boolean
}

/**
 * The builds served the rollout Tachyon pool: the operator's `TACHYON_ROLLOUT_GAME_VERSIONS`
 * when set (`off` for none), otherwise the builds under staged rollout
 * ({@link rolloutGameBuilds}, the same list `auth` gates sign-in on). The override exists
 * because the two lists part ways at general availability: `ROLLOUT_GAME_VERSIONS=off`
 * opens the new build to everyone, and without this it would also move every player on it
 * onto the live voice servers. Entries are reduced to builds by {@link parseGameBuilds},
 * so `20260323.14` lists the same build as `20260323`, and the caller's version is
 * compared the same way by {@link isRolloutGameVersion}.
 */
function tachyonRolloutGameBuilds(env: Env): string[] {
	return parseGameBuilds(env.TACHYON_ROLLOUT_GAME_VERSIONS) ?? rolloutGameBuilds(env)
}

/**
 * The pool the caller's instance is picked out of — one of three, each the same
 * comma-separated list, with selection inside it the same instance-id round-robin
 * {@link tachyonServerFor} applies to all of them:
 *
 *  - `TACHYON_HOST_PORT_SANDBOX` for a SANDBOX account, which runs against its own servers
 *    apart from the live pool;
 *  - `TACHYON_HOST_PORT_ROLLOUT` for a caller on a build in {@link tachyonRolloutGameBuilds}
 *    — by default the build under staged rollout, which `auth` only lets Discord supporters
 *    sign in on and which gets its own voice servers while it rolls out;
 *    `TACHYON_ROLLOUT_GAME_VERSIONS` keeps a build there after the gate opens. Sessions are
 *    already split by build ({@link callerGameVersion}), so a rollout instance's players
 *    are all on that build and all land here together;
 *  - `TACHYON_HOST_PORT`, the live pool, for everyone else.
 *
 * Sandbox wins when both apply: a sandbox account on the rollout build is still a sandbox
 * account. Either special pool left unset falls back to the live one, so an operator who
 * runs no sandbox or rollout servers doesn't leave those callers without voice.
 */
function tachyonPoolFor(env: Env, caller: TachyonCaller): TachyonServer[] {
	const sandbox = varOr(env.TACHYON_HOST_PORT_SANDBOX, '')
	if (caller.isSandbox && sandbox.trim() !== '') {
		return tachyonPool(sandbox, SANDBOX_TACHYON_SERVER_ID_PREFIX)
	}
	const rollout = varOr(env.TACHYON_HOST_PORT_ROLLOUT, '')
	if (!caller.isSandbox && caller.isRollout && rollout.trim() !== '') {
		return tachyonPool(rollout, ROLLOUT_TACHYON_SERVER_ID_PREFIX)
	}
	return tachyonPool(varOr(env.TACHYON_HOST_PORT, ''))
}

/**
 * Networking feature flags the client reads off its connection info. Verbatim from
 * the reference server — the client changes how it replicates based on these, so they
 * are not free to tune. The load-bearing one is `shouldUseGameServerNetworking`:
 * true makes the client connect to a local game server (127.0.0.1:7777) instead of
 * Photon, which is not what recflare runs.
 */
const PHOTON_EXPERIMENTS = {
	networkTransformSyncInterval: 10.0,
	shouldUseUnreliableOnChange: false,
	shouldAvoidDiscontinuityRPCs: true,
	shouldAvoidRedundantDiscontinuity: false,
	r2RuntimeStaticBaking: true,
	r2AutoEmbodiment: true,
	r2RuntimeStaticBakingMinShapeThreshold: 1,
	r2UseCheapReplicas: true,
	shouldUseGameServerNetworking: false,
} as const

/**
 * The regions the client probes for latency (`GET /player/qos`), reporting the results
 * back through `PUT /player/photonregionpings`. Rec Room's own QoS endpoints, served
 * verbatim: recflare doesn't run probe servers, and the client only uses the timings to
 * rank regions — a ranking it can't act on here, since `instancePhotonRegion` pins
 * every session to one region regardless. `address` is `host:port`, not a URL.
 */
const QOS_REGIONS = [
	{ id: 'us-west1', address: '34.169.254.144:50000' },
	{ id: 'europe-west1', address: '35.205.141.119:50000' },
	{ id: 'asia-northeast1', address: '35.200.67.228:50000' },
	{ id: 'us-east1', address: '34.73.244.122:50000' },
	{ id: 'us-central1', address: '34.69.179.51:50000' },
	{ id: 'northamerica-northeast1', address: '34.152.4.100:50000' },
] as const

/**
 * A player's presence as the client reads it (`/player`, `/player/heartbeat`).
 * `isOnline` means "has a live presence row" — presence rows expire, so a player who
 * stopped heartbeating drops offline — and is deliberately *not* derived from being
 * in a room: you can be online in the lobby with `roomInstance` null. `errorCode` 0
 * is "no error"; it only turns non-zero on a failed matchmake.
 *
 * `callerVersion` (the `rn.ver` off the caller's token) fills in only when there is no
 * stored version: for the caller's own payload before they have a presence row, and for
 * OFFLINE players in the batch lookup — their build is unknown, and echoing the viewer's
 * build reads better in the client than this server's default `GAME_VERSION`. An online
 * player's row always wins.
 */
function playerPayload(
	playerId: number,
	presence?: Presence | null,
	callerVersion?: string | null,
	// Friends only: callers pass true when the viewer may see what this player is listening to.
	withSong = false
) {
	const song = withSong ? currentSong(presence?.nowPlaying) : null
	return {
		...(song ? { nowPlaying: song } : {}),
		// The stored row is authoritative — for the caller it was just synced from their
		// token. `callerVersion` only covers there being no row at all (the caller isn't in a
		// room yet, or a batch-looked-up player is offline), where the alternative is
		// reporting a build the viewer isn't running.
		appVersion: presence?.appVersion || callerVersion || GAME_VERSION,
		deviceClass: presence?.deviceClass ?? 0,
		errorCode: 0,
		// `getPresence` yields null and the batch map yields undefined — neither is online.
		isOnline: presence != null,
		playerId,
		roomInstance: presence?.roomInstance ?? null,
		statusVisibility: presence?.statusVisibility ?? 0,
		vrMovementMode: presence?.vrMovementMode ?? 1,
		platform: presence?.platform ?? 0,
		...NULL_CONNECTION_INFO,
	}
}

/**
 * Resolve the account id from a Bearer token, mirroring the repeated
 * auth-header check. Returns `null` when the header is missing,
 * the token is invalid, or the `sub` claim isn't an integer.
 */
async function authedId(c: Context<App>): Promise<number | null> {
	return validateAndGetAccountId(c.req.raw, await c.env.JWT_SECRET.get())
}

const MAX_SONG_TITLE = 100
const MAX_SONG_SECONDS = 6 * 60 * 60
const NOW_PLAYING_PER_MINUTE = 30
const WEB_SCREENS_PER_MINUTE = 10
// A room can hold several Browsers, and each client re-asks now and then.
const WEB_VIEWS_PER_MINUTE = 120

/**
 * A shared song title as it is safe to show on someone else's screen: the client renders
 * rich text, so angle brackets go; control characters and unrenderable ones too; then
 * length-limited and profanity-masked. It is usually a file name, so anything can be in it.
 */
function songTitle(raw: string): string {
	const plain = removeUnrenderableText(raw)
		.replace(/[<>\p{Cc}]/gu, '')
		.trim()
	return censorSwears([...plain].slice(0, MAX_SONG_TITLE).join(''))
}

/** Results.Unauthorized() equivalent — 401 with empty body. */
function unauthorized(c: Context<App>) {
	return c.body(null, 401)
}

/**
 * The game build the CALLER is running, from their token's `rn.ver` claim — the `ver`
 * they posted to `auth`'s `/connect/token`. This is what presence records, so a player
 * reports the build they are actually on rather than this server's GAME_VERSION.
 *
 * `null` when the request carries no valid token, or an older one issued before the claim
 * carried the client's own value; callers then keep whatever presence already held, and
 * only fall back to GAME_VERSION when there is nothing at all. Never write an empty
 * version — the client's presence DTO reads `appVersion` as a string and an empty one
 * breaks its version handling.
 *
 * Only ever used for the caller's OWN presence. Another player's version comes off their
 * stored row; this token says nothing about them.
 */
async function callerVersion(c: Context<App>): Promise<string | null> {
	// Matchmaking a player on their behalf: their build, not the token's (see `actingVersion`).
	const acting = c.get('actingVersion')
	if (acting !== undefined) return acting
	return validateAndGetVersion(c.req.raw, await c.env.JWT_SECRET.get())
}

/**
 * The BUILD to matchmake the caller as — {@link callerVersion} reduced to its date
 * ({@link gameBuild}: `20250718.01` → `20250718`), with the server's own `GAME_VERSION`
 * standing in when the token doesn't say (the same fallback presence uses, so a player's
 * instance and their reported build agree). A point release is the same build: a
 * `20250718.2` client lands in the `20250718` session, beside the `.01` who opened it.
 *
 * Unlike presence, this can never be left unset: it is the key an instance is created
 * under and searched by, and an empty one would pool every unknown-build player into a
 * shared "" bucket — exactly the mixed session the stamp exists to prevent.
 */
async function callerGameVersion(c: Context<App>): Promise<string> {
	return gameBuild(await callerVersion(c)) ?? GAME_VERSION
}

/**
 * The "avoid juniors" preference, spelled the way the client posts it — the key a NEW
 * setting is written under, and the one every stored spelling is matched against.
 *
 * The player's settings are a free-form `{ key: value }` bag written by the client through
 * the `playersettings` worker, and the exact spelling it writes this key under is
 * reverse-engineered, so the lookup is case- and separator-insensitive (`avoidJuniors`,
 * `AvoidJuniors`, `AVOID_JUNIORS` all resolve to this one preference) rather than betting on
 * one casing and silently reading false forever if it's wrong. The write then overwrites
 * whichever spelling is already there, so a player never ends up with two keys for the one
 * preference — which would make the read depend on their order in the map.
 */
const AVOID_JUNIORS_KEY = 'avoidJuniors'

/** Lowercase and drop separators, so keys compare on their letters alone. */
function normalizeSettingKey(key: string): string {
	return key.toLowerCase().replaceAll(/[^a-z0-9]/g, '')
}

/** The player's existing spelling of the setting key, if their map has one. */
function findAvoidJuniorsKey(stored: Record<string, unknown>): string | undefined {
	const wanted = normalizeSettingKey(AVOID_JUNIORS_KEY)
	return Object.keys(stored).find((key) => normalizeSettingKey(key) === wanted)
}

/**
 * Settings values are strings, so a boolean arrives as `True`/`false`/`1`/`0` (the client
 * isn't consistent about which). `undefined` for anything unrecognized, which the read and
 * the write treat differently: a stored value that won't parse is a false preference, but a
 * posted one that won't parse is a body worth ignoring rather than a write of `false`.
 */
function parseSettingBool(value: unknown): boolean | undefined {
	if (typeof value === 'boolean') return value
	switch (String(value).trim().toLowerCase()) {
		case 'true':
		case '1':
		case 'yes':
			return true
		case 'false':
		case '0':
		case 'no':
			return false
		default:
			return undefined
	}
}

/** The player's settings map from the KV the `playersettings` worker owns. */
async function getPlayerSettings(
	env: Env,
	accountId: number
): Promise<Record<string, string> | null> {
	return readPlayerSettings(env.RECFLARE_PLAYER_SETTINGS, accountId).catch(() => null)
}

/**
 * Read a player's "avoid juniors" preference. Absent settings, an absent key, and an
 * unparseable value are all false: the client asks this before matchmaking, so a read that
 * can't answer must not keep a player out of rooms.
 */
async function readAvoidJuniors(env: Env, accountId: number): Promise<boolean> {
	const stored = await getPlayerSettings(env, accountId)
	if (!stored) return false

	const key = findAvoidJuniorsKey(stored)
	return key === undefined ? false : (parseSettingBool(stored[key]) ?? false)
}

/**
 * Write a player's "avoid juniors" preference back into their settings map.
 *
 * The write MERGES, exactly as the `playersettings` worker's own PUT does: the map holds
 * every setting the player has (OOBE state, tutorial mask, …), so storing this one on its
 * own would wipe the rest. The key is whichever spelling the map already carries, which is
 * why this doesn't go through `mergePlayerSettings` — but like it, re-posting the stored
 * value writes nothing. A KV read failure throws (a 500) rather than reading as an empty
 * map, which would store this one key over everything the player had.
 */
async function writeAvoidJuniors(env: Env, accountId: number, value: boolean): Promise<void> {
	const stored = await readPlayerSettings(env.RECFLARE_PLAYER_SETTINGS, accountId)
	const merged: Record<string, string> = { ...stored }
	merged[findAvoidJuniorsKey(merged) ?? AVOID_JUNIORS_KEY] = value ? 'True' : 'False'
	await putPlayerSettingsIfChanged(env.RECFLARE_PLAYER_SETTINGS, accountId, stored, merged)
}

/**
 * The posted preference, out of a form (`avoidJuniors=True`, what the client sends) or a
 * JSON body. The field name is matched the same loose way the stored key is, so the casing
 * the client picks can't silently miss. `undefined` when the body carries no readable
 * value — the caller leaves the setting alone rather than writing a guess.
 */
async function readAvoidJuniorsBody(c: Context<App>): Promise<boolean | undefined> {
	const contentType = c.req.header('content-type') ?? ''
	const body = contentType.includes('application/json')
		? await c.req.json<unknown>().catch(() => null)
		: await c.req.parseBody().catch(() => null)
	if (body === null || typeof body !== 'object') return undefined

	const key = findAvoidJuniorsKey(body as Record<string, unknown>)
	return key === undefined ? undefined : parseSettingBool((body as Record<string, unknown>)[key])
}

/**
 * A non-negative integer the client posted under `field` — the shape of every presence
 * status setter (`PUT /player/statusvisibility`, `PUT /player/vrmovementmode`). The
 * client sends a form (`statusVisibility=2`); a query string, a JSON object keyed either
 * way (`statusVisibility`/`StatusVisibility`), and a bare JSON number are accepted too.
 * `NaN` when nothing readable was posted, so the caller can leave the row alone.
 */
async function readPostedInt(c: Context<App>, field: string): Promise<number> {
	const body: unknown = c.req.header('content-type')?.includes('application/json')
		? await c.req.json().catch(() => null)
		: await c.req.parseBody().catch(() => null)
	const pascal = field[0].toUpperCase() + field.slice(1)
	const value =
		c.req.query(field) ??
		(body && typeof body === 'object'
			? ((body as Record<string, unknown>)[field] ?? (body as Record<string, unknown>)[pascal])
			: body)
	return typeof value === 'number'
		? value
		: typeof value === 'string' && /^\d+$/.test(value)
			? Number(value)
			: NaN
}

/** A synthesized room instance (same shape for dorm and other rooms). */
type RoomInstance = ReturnType<typeof roomInstanceFromRoom>

/**
 * Stored presence for a player — the room instance they matchmade into plus the
 * status fields the heartbeat echoes back. The generic StoredPresence lives in
 * @repo/domain; here it's specialized to the match worker's RoomInstance shape.
 */
type Presence = StoredPresence<RoomInstance>

/**
 * A heartbeat that changes nothing re-writes presence only once its TTL drops
 * within this window of expiring (s), instead of on every beat. So a player who's
 * sitting still is refreshed at most once per (PRESENCE_TTL_SECONDS − this) rather
 * than on every heartbeat — far fewer D1 writes, while still staying comfortably
 * ahead of expiry (the client heartbeats many times inside this window).
 */
const PRESENCE_REFRESH_THRESHOLD = 300

/** The batch lookup's room flags for a player who is in no room (or in one since deleted). */
const NO_ROOM_FLAGS = { hasAntiCheat: false, hasMakerPen: false }

/**
 * Default `/player` payload, served whenever the `id` is missing/invalid or the
 * account isn't found. Inlined here (Workers have no filesystem). The stub player
 * reads as online — it's a placeholder for a real, present player.
 */
const DEFAULT_GET_PLAYER = [{ ...playerPayload(1), isOnline: true, ...NO_ROOM_FLAGS }]

/**
 * The wire subset of a room instance a friend sees in a presence update — the
 * reference's `RoomInstanceDto.Redact` projection. `photonRoomId` and `dataBlob` are
 * BLANKED (empty string): they're safe only for the player themselves. A leaked
 * `photonRoomId` would let anyone who can read your presence `JoinByName` the Photon
 * room directly, bypassing the private-instance invite check — the friend list only
 * needs `roomId`/`name`/`isPrivate` to render the row, and joins go back through
 * matchmaking (`/matchmake/player/:playerId`), which enforces access. `photonRegion` is omitted
 * (not on the presence DTO); `name` is already the `^`-prefixed wire name.
 */
function redactInstanceForPresence(instance: RoomInstance) {
	return {
		roomInstanceId: instance.roomInstanceId,
		roomId: instance.roomId,
		subRoomId: instance.subRoomId,
		roomInstanceType: instance.roomInstanceType,
		location: instance.location,
		// Blanked — see above: never hand another player the join coordinates.
		dataBlob: '',
		eventId: instance.eventId,
		clubId: instance.clubId,
		roomCode: instance.roomCode,
		photonRegionId: instance.photonRegionId,
		photonRoomId: '',
		name: instance.name,
		maxCapacity: instance.maxCapacity,
		isFull: instance.isFull,
		isPrivate: instance.isPrivate,
		isInProgress: instance.isInProgress,
		EncryptVoiceChat: instance.EncryptVoiceChat,
	}
}

/**
 * The SubscriptionUpdatePresence message a friend receives when the player changes rooms:
 * a presence snapshot of who, and the redacted instance they're now in (null when in no
 * room → `isOnline` false). `statusVisibility` follows the saved preference so clients
 * apply their native visibility rules. `appVersion` is the subject's own build (from their presence
 * row) and MUST be a string — the client's presence DTO reads it with a string reader, and
 * a numeric value aborts the whole SignalR frame ("expected String Begin Token"), dropping
 * the room/presence update.
 */
function presenceUpdateMessage(
	playerId: number,
	instance: RoomInstance | null,
	appVersion?: string | null,
	statusVisibility = 0,
	nowPlaying?: StoredSong
) {
	const song = instance ? currentSong(nowPlaying) : null
	return {
		...(song ? { nowPlaying: song } : {}),
		playerId,
		statusVisibility,
		deviceClass: 0,
		vrMovementMode: 0,
		roomInstance: instance ? redactInstanceForPresence(instance) : null,
		isOnline: instance != null,
		// The build the SUBJECT is running, off the presence row their own token wrote —
		// this frame describes them to their friends, so GAME_VERSION would report this
		// server's build as theirs.
		appVersion: appVersion || GAME_VERSION,
	}
}

/**
 * Push a SubscriptionUpdatePresence to every online friend of `playerId` after their
 * presence changes (they entered a room, logged out, or lapsed). Mirrors the reference's
 * PlayerPresenceChanged: only currently-connected friends receive it (an offline friend
 * gets nothing, not a queued stale frame), so it's an ephemeral batch send. The room
 * instance the friends see is read from the player's stored presence — the authoritative
 * record just written, the same one the heartbeat replays; with the row gone (logout, or
 * the cron sweep purging a lapsed row) the read is null and the frame is the offline
 * snapshot (roomInstance null, isOnline false). Takes `Env` rather than a request context
 * so the sweep, which has no request, sends the same frame. Best-effort: a hub or lookup
 * failure is logged and swallowed, so it never fails the matchmake that triggered it.
 */
async function notifyFriendsPresence(env: Env, playerId: number): Promise<void> {
	try {
		const friendIds = await getFriendIds(env.DB, playerId)
		if (friendIds.length === 0) return
		const presence = await getPresence<RoomInstance>(env.DB, playerId)
		await env.RECFLARE_NOTIFICATIONS_HUB.getByName(HUB_INSTANCE).notifyPlayersEphemeral(
			friendIds,
			NotificationType.SubscriptionUpdatePresence,
			presenceUpdateMessage(
				playerId,
				presence?.roomInstance ?? null,
				presence?.appVersion,
				presence?.statusVisibility,
				presence?.nowPlaying
			)
		)
	} catch (err) {
		logger.error('failed to push SubscriptionUpdatePresence to friends', {
			playerId,
			error: err instanceof Error ? err.message : String(err),
		})
	}
}

/**
 * Tell a player where THEY now are — a `SubscriptionUpdatePresence` about themselves,
 * carrying the instance the server just put them in. Sent when the server moves a player
 * itself (the instance clear's re-matchmake), where no matchmake response of theirs carries
 * the new instance. Unlike the friends' frame the instance is NOT redacted: it is the
 * player's own session, and the join coordinates are the point. Ephemeral, best-effort.
 */
async function notifySelfPresence(env: Env, playerId: number): Promise<void> {
	try {
		const presence = await getPresence<RoomInstance>(env.DB, playerId)
		const instance = presence?.roomInstance ?? null
		await env.RECFLARE_NOTIFICATIONS_HUB.getByName(HUB_INSTANCE).notifyPlayersEphemeral(
			[playerId],
			NotificationType.SubscriptionUpdatePresence,
			{
				...presenceUpdateMessage(
					playerId,
					instance,
					presence?.appVersion,
					presence?.statusVisibility,
					presence?.nowPlaying
				),
				roomInstance: instance,
			}
		)
	} catch (err) {
		logger.error('failed to push SubscriptionUpdatePresence to the player', {
			playerId,
			error: err instanceof Error ? err.message : String(err),
		})
	}
}

/** One player the instance clear tried to re-matchmake. */
type Rematchmade =
	| { playerId: number; roomInstanceId: number }
	| { playerId: number; errorCode: MatchmakingErrorCode }

/**
 * Clear every instance of a room and re-matchmake everyone who was in one, as though
 * each had asked to join the room again themselves: the same `resolveRoomInstance` and
 * `enterRoom` a matchmake runs — bans, the room's accessibility and the build split all
 * apply — on the player's OWN build (`actingVersion`, off their presence), into the
 * subroom they were in. Each is then told where they landed ({@link notifySelfPresence});
 * `enterRoom` tells their friends, as any matchmake does.
 *
 * Who was where is read BEFORE the delete; nothing can resolve it after. A player from a
 * PRIVATE instance asks for a private one, and the rest of that instance follow the first
 * into it, so a private session stays one session rather than splitting into a copy each.
 * A public instance's players simply matchmake, and land together the way any players
 * joining the room do. A player the matchmake refuses (banned since, the room unpublished)
 * keeps the presence they had and is reported with the code. The account-ban gate that
 * fronts `/matchmake/*` is applied here per player, since this route isn't under it.
 */
async function clearAndRematchmake(
	c: Context<App>,
	roomId: number
): Promise<{ deleted: number[]; players: Rematchmade[] }> {
	const playerIds = await getPlayerIdsInRoom(c.env.DB, roomId)
	const presences = await getPresences<RoomInstance>(c.env.DB, playerIds)
	// Out of matchmaking now, deleted once everyone is out: deleting first would free their
	// ids for the new instances (see retireRoomInstances), so a player could be "moved"
	// into an instance with the id they were already in.
	const retired = await retireRoomInstances(c.env.DB, roomId)

	const players: Rematchmade[] = []
	// Old private instance id → the private instance its first player landed in.
	const privateSessions = new Map<number, RoomInstance>()
	for (const playerId of playerIds) {
		const presence = presences.get(playerId)
		const old = presence?.roomInstance
		const wasPrivate = old?.isPrivate === true
		c.set('actingVersion', presence?.appVersion || null)
		try {
			// The account-ban gate every `/matchmake/*` call passes (minus the IP arm: this
			// request is not theirs, so there is no address of theirs to match).
			if (
				await resolveBan(c.env.DB, playerId, { arms: banEvasionMatch(c.env.BAN_EVASION_MATCH) })
			) {
				players.push({ playerId, errorCode: BANNED_FROM_ROOM })
				continue
			}
			let instance = wasPrivate && old ? (privateSessions.get(old.roomInstanceId) ?? null) : null
			if (!instance) {
				const resolved = await resolveRoomInstance(
					c,
					String(roomId),
					wasPrivate,
					playerId,
					old?.subRoomId,
					// Re-judged on their own account: the presence being cleared doesn't count.
					'ignore-presence'
				)
				if (!resolved.instance) {
					players.push({ playerId, errorCode: resolved.errorCode })
					continue
				}
				instance = resolved.instance
				if (wasPrivate && old) privateSessions.set(old.roomInstanceId, instance)
			}
			await enterRoom(c, playerId, instance)
			await notifySelfPresence(c.env, playerId)
			players.push({ playerId, roomInstanceId: instance.roomInstanceId })
		} catch (err) {
			logger.error('failed to re-matchmake a player out of a cleared room', {
				playerId,
				roomId,
				error: err instanceof Error ? err.message : String(err),
			})
			players.push({ playerId, errorCode: NO_SUCH_ROOM })
		} finally {
			c.set('actingVersion', undefined)
		}
	}
	const deleted = await deleteRoomInstances(c.env.DB, retired)
	return { deleted, players }
}

/**
 * Store the room instance the player just matchmade into, preserving status, and count
 * the visit against the room.
 *
 * With no live presence to carry forward (the player's first matchmake after login,
 * or one after their presence lapsed) the device fields would otherwise default —
 * writing a screen player into the instance as deviceClass 0 until their next
 * heartbeat corrects it. Everyone already in the room sees that stale class in the
 * meantime, so fall back to what the account reported at login (auth stores
 * `deviceClass`/`platform` from the token request) instead of to 0. The account read
 * only happens on that no-presence path; a normal matchmake carries `prev` forward.
 */
async function enterRoom(c: Context<App>, id: number, roomInstance: RoomInstance): Promise<void> {
	const prev = await getPresence<RoomInstance>(c.env.DB, id)
	const account = prev ? null : await getAccount(c.env.DB, id)
	await setPresence(c.env.DB, {
		accountId: id,
		roomInstance,
		statusVisibility: prev?.statusVisibility ?? 0,
		deviceClass: prev?.deviceClass ?? account?.deviceClass ?? 0,
		vrMovementMode: prev?.vrMovementMode ?? 1,
		platform: prev?.platform ?? account?.platform ?? 0,
		// The token's build wins over the stored one: the token belongs to the session
		// making this call, while `prev` can be a row left by an earlier session on an
		// older build.
		appVersion: (await callerVersion(c)) ?? prev?.appVersion ?? GAME_VERSION,
		// Carry the session lock recorded at login forward, so matchmake doesn't wipe it
		// and the heartbeat can keep verifying against it.
		loginLock: prev?.loginLock,
		nowPlaying: prev?.nowPlaying,
	})

	// Count the visit. Every matchmake route funnels through here with the instance the
	// player landed in, and a matchmake is the only way into a room, so this is the one
	// place a visit can be recorded once — whether they got here by room id, by subroom,
	// by following a friend, from a club's clubhouse, or into their own dorm. Bumps the
	// room's `visits` column, which is served as `Stats.VisitCount`, and stamps the
	// player's `interaction.last_visited_at`, which puts the room on their visited
	// history (dorms excepted). Best-effort: neither is worth failing the matchmake over.
	try {
		await recordRoomVisit(c.env.DB, roomInstance.roomId, id)
	} catch (err) {
		logger.error('failed to record room visit', {
			roomId: roomInstance.roomId,
			error: err instanceof Error ? err.message : String(err),
		})
	}

	// Keep the destination instance's is_full flag in sync with live presence (the
	// player's own presence, just written, is counted). Then re-evaluate the
	// instance they left — its head-count dropped — so a full room frees up when
	// players move on. Both no-op for the synthetic dorm/orientation instances.
	await refreshInstanceFullness(c.env.DB, roomInstance.roomInstanceId)
	const leftId = prev?.roomInstance?.roomInstanceId
	if (leftId != null && leftId !== roomInstance.roomInstanceId) {
		await refreshInstanceFullness(c.env.DB, leftId)
	}

	// The player's presence changed — tell their online friends where they went, reading
	// the instance back from the presence we just stored. Best-effort; never blocks or
	// fails the matchmake.
	await notifyFriendsPresence(c.env, id)
}

/** Returned when a room isn't in the DB — and for every other opaque refusal. */
const NO_SUCH_ROOM = MatchmakingErrorCode.NoSuchRoom

/**
 * "You are banned from this room". Unlike the opaque NoSuchRoom every other refusal
 * answers, a banned player is told why: they already know the room exists, so there's
 * nothing to hide, and the client can say so instead of showing a room that
 * mysteriously fails to load.
 */
const BANNED_FROM_ROOM = MatchmakingErrorCode.BannedFromRoom

/**
 * Whether a player on `callerVersion` may join a session already running
 * `instanceVersion` — `null` when they may, otherwise the code to refuse with.
 *
 * The room matchmakes resolve this by construction: they only ever reuse an instance of
 * the caller's own build and create one otherwise. The paths that join a NAMED instance
 * can't — following a friend and the owner's instance listing both hand out a Photon
 * room id for a session that already exists — so they ask here instead of putting two
 * builds in one Photon room, where neither side sees what the other spawns.
 *
 * Which refusal depends on who is behind: a caller on the older build is told
 * `UpdateRequired`, the one code that says "your client can't go there" and the honest
 * answer. There is no code for the other direction ("they must update"), so a caller on
 * the newer build gets the opaque NoSuchRoom every other unjoinable thing answers.
 * Both sides are compared as BUILDS ({@link gameBuild}) — either may arrive as a full
 * client version (a presence row's `appVersion` is verbatim) and a point release is the
 * same build. Builds are date-stamped (`20230414`, `20250718`), so they order as strings;
 * an instance carrying no version at all (written before the stamp existed) is nobody's
 * build and refuses both ways.
 */
function crossBuildRefusal(
	callerVersion: string,
	instanceVersion: string
): MatchmakingErrorCode | null {
	const caller = gameBuild(callerVersion) ?? ''
	const instance = gameBuild(instanceVersion) ?? ''
	if (caller === instance) return null
	return instance > caller ? MatchmakingErrorCode.UpdateRequired : NO_SUCH_ROOM
}

/**
 * The 2023 client build, as its token's `rn.ver` date stamps it (`20230414`, or a point
 * release of it). See {@link persistenceVersionRefusal}.
 */
const BUILD_2023 = 20230414

/**
 * The first scene persistence version the 2023 client cannot load. A room whose published
 * scene was saved at this version or later was built on a newer client; the old one fails
 * to deserialize it.
 */
const MIN_UNLOADABLE_PERSISTENCE_VERSION_2023 = 227

/**
 * The persistence version of the scene a subroom LOADS — the published `CurrentSave`'s,
 * the same save {@link subRoomDataBlob} serves, falling back to the flat legacy field.
 * `null` when nothing recorded one (a fresh subroom, or one saved before the field
 * existed): unknown is not "new".
 */
function subRoomPersistenceVersion(sub: Record<string, unknown> | undefined): number | null {
	const save = sub?.CurrentSave
	if (save && typeof save === 'object') {
		const v = (save as Record<string, unknown>).PersistenceVersion
		if (typeof v === 'number') return v
	}
	return typeof sub?.PersistenceVersion === 'number' ? sub.PersistenceVersion : null
}

/**
 * Whether a player on `callerVersion` may enter `room` at all — `null` when they may,
 * otherwise the code to refuse with.
 *
 * A caller on the 2023 build ({@link BUILD_2023}) is refused any room with a subroom whose
 * published scene is at persistence version {@link MIN_UNLOADABLE_PERSISTENCE_VERSION_2023}
 * or above: that scene was saved by a newer client and the 2023 one can't load it, so
 * the honest answer is `UpdateRequired` — "your client can't go there" — rather than
 * handing out an instance that never finishes loading. The WHOLE room is gated, not just
 * the requested subroom, since the client walks between subrooms without re-matchmaking.
 *
 * Every other build, and a token that names none, passes: the gate is about one known
 * client, not a general ordering.
 */
function persistenceVersionRefusal(
	room: Room,
	callerVersion: string | null
): MatchmakingErrorCode | null {
	if (buildNumber(callerVersion) !== BUILD_2023) return null
	const subRooms = (Array.isArray(room.SubRooms) ? room.SubRooms : []) as Array<
		Record<string, unknown>
	>
	const tooNew = subRooms.some((sub) => {
		const v = subRoomPersistenceVersion(sub)
		return v !== null && v >= MIN_UNLOADABLE_PERSISTENCE_VERSION_2023
	})
	return tooNew ? MatchmakingErrorCode.UpdateRequired : null
}

/**
 * "This room is private" — the refusal on a room that isn't published, asked for by id by
 * someone it doesn't admit (see {@link canEnterRoom}). Told plainly, as the private-event
 * refusal below is: whoever reaches this holds the room id already, and the only thing an
 * opaque NoSuchRoom would buy is a room that fails to load for no visible reason.
 */
const ROOM_IS_PRIVATE = MatchmakingErrorCode.RoomIsPrivate

/**
 * Whether a room is PUBLISHED — Public, or Unlisted (reachable by whoever holds the id,
 * just not listed). Every other accessibility (Private, and the two Dev_ ones) is a room
 * its owner hasn't released.
 */
function isPublished(room: Room): boolean {
	return (
		room.Accessibility === Accessibility.Public || room.Accessibility === Accessibility.Unlisted
	)
}

/** A room anyone may enter: published, and not a player's dorm (see {@link canEnterRoom}). */
function isOpenRoom(room: Room): boolean {
	return isPublished(room) && !isPlayerDorm(room)
}

/**
 * Whether an account has STANDING on a room — its creator, or anyone holding a role on it.
 * Standing is the room's own word for who belongs there; an invite or a presence row only
 * borrows it (see {@link canEnterRoom}).
 */
function hasRoomStanding(room: Room, accountId: number): boolean {
	if (room.CreatorAccountId === accountId) return true
	return roomRoles(room).some((r) => r.AccountId === accountId && r.Role !== Role.None)
}

/**
 * Whether a room MATCHMAKE may enter this room at all, before any instance is found or
 * made. A PUBLISHED room — Public, or Unlisted (reachable by whoever holds the id, just
 * not listed) — admits anyone; every other accessibility (Private, and the two Dev_ ones)
 * is a room its owner hasn't released, and admits only:
 *
 * - its creator, and anyone holding a role on it (Host and up: everyone named in `Roles`
 *   is working on the room, whether or not it is published), or
 * - a player holding a live `room_invite` into it — an invite is how a private room's
 *   people bring someone in, or
 * - a player whose live `presence` already puts them in the room. The invite is spent on
 *   the join it authorized (and expires in minutes regardless), so without this an invited
 *   guest who walked through a door to another subroom was refused `RoomIsPrivate` — they
 *   were let into the room, not into one subroom of it. Expires with the presence row, so
 *   leaving the room closes it again. `presenceAdmits` false drops this arm, for the
 *   instance clear: there the presence IS what is being re-judged, so it can't vouch for
 *   itself (a room unpublished under its players must turn them out).
 *
 * Without this, a private INSTANCE was the only thing "private" meant to the room routes:
 * `JoinMode` 2 spawned a fresh instance of any room whose id you had, published or not,
 * and the unpublished builds a player's visit history named were open to anyone who
 * could read it.
 *
 * A PLAYER'S DORM ({@link isPlayerDorm}) is gated the same way although it is stored
 * Unlisted: a dorm is its owner's space, and the room route left open let anyone who
 * opened a stranger's profile matchmake into it. Guests reach a dorm by invite (here, or
 * through the player-join routes). The v1 follow shares this gate, so following a friend
 * into their dorm likewise takes an invite.
 */
async function canEnterRoom(
	db: D1Database,
	room: Room,
	accountId: number,
	presenceAdmits = true
): Promise<boolean> {
	if (isOpenRoom(room)) return true
	if (hasRoomStanding(room, accountId)) return true
	const roomId = Number(room.RoomId)
	if (await hasRoomInviteTo(db, accountId, roomId)) return true
	if (!presenceAdmits) return false
	const presence = await getPresence<RoomInstance>(db, accountId)
	return presence?.roomInstance?.roomId === roomId
}

/**
 * "This event isn't open to you" — the refusal on a private event the caller wasn't
 * invited to. Told plainly rather than hidden behind the opaque NoSuchRoom: a player
 * reaching this already holds the event id from somewhere that showed it to them, so
 * the only thing withholding the reason buys is a room that fails to load for no
 * visible reason.
 */
const EVENT_IS_PRIVATE = MatchmakingErrorCode.EventIsPrivate

/** The notifications hub is a single global DO instance (see the `notify` worker). */
const HUB_INSTANCE = 'global'

/**
 * The player event a room instance was matchmade for (its `eventId` stamp), 0 for none or
 * for an id that is not a positive integer.
 */
async function instanceEventId(db: D1Database, instanceId: number): Promise<number> {
	if (!Number.isInteger(instanceId) || instanceId <= 0) return 0
	const row = await db
		.prepare('SELECT event_id FROM room_instance WHERE id = ?1')
		.bind(instanceId)
		.first<{ event_id: number | null }>()
	return row?.event_id ?? 0
}

/**
 * Push a `PlayerEventUpdated` carrying an event's new broadcast state to everyone Going and
 * everyone standing in one of its instances: an event's instances let people in without an
 * RSVP, and those clients cache the event too (its page's Broadcasters button and the
 * Start/Stop Broadcasting buttons read it). Ephemeral: it is a live state change, not news
 * to deliver later. Hub failures are logged and swallowed; the state is already stored.
 */
async function notifyEventBroadcast(env: Env, eventId: number): Promise<void> {
	try {
		const event = await getEventById(env.DB, eventId)
		if (event === null) return
		const { results } = await env.DB.prepare(
			`SELECT DISTINCT p.account_id AS id FROM presence p
			 JOIN room_instance ri ON ri.id = p.room_instance_id
			 WHERE ri.event_id = ?1 AND p.expires_at > ?2`
		)
			.bind(eventId, Math.floor(Date.now() / 1000))
			.all<{ id: number }>()
		const audience = [
			...new Set([...(await getGoingPlayerIds(env.DB, eventId)), ...results.map((r) => r.id)]),
		]
		if (audience.length === 0) return
		await env.RECFLARE_NOTIFICATIONS_HUB.getByName(HUB_INSTANCE).notifyPlayersEphemeral(
			audience,
			NotificationType.PlayerEventUpdated,
			{ ...toEventNotification(event, await getEventTags(env.DB, eventId)) }
		)
	} catch (err) {
		logger.error('failed to push broadcast update', {
			eventId,
			error: err instanceof Error ? err.message : String(err),
		})
	}
}

/**
 * A fresh id for a *live* (non-persisted) message — the reference's
 * `NextLiveMessageID`. A game invite is ephemeral (never stored), so there's no
 * database sequence to draw from; epoch milliseconds give a monotonically increasing,
 * effectively unique id the client can key the invite off. It only has to be distinct
 * among a player's in-flight invites, not globally.
 */
function nextLiveMessageId(): number {
	return Date.now()
}

/**
 * The first build that gets a game invite as {@link MessageType.GameInviteV2} rather than
 * the original {@link MessageType.GameInvite}. Inclusive — a client reporting exactly this
 * build is on v2; only OLDER builds get v1.
 */
const GAME_INVITE_V2_MIN_BUILD = 20230414

/**
 * A client build ({@link gameBuild}: `20250718.01` → `20250718`) as a number, or null when
 * there's nothing parseable to compare. The leading date orders builds; the point release
 * after it never decides a gate.
 */
function buildNumber(version: string | null): number | null {
	const date = Number.parseInt(gameBuild(version) ?? '', 10)
	return Number.isNaN(date) ? null : date
}

/**
 * Which game-invite message type this caller's client gets, from the `rn.ver` claim on
 * their token — v2 from {@link GAME_INVITE_V2_MIN_BUILD} onward, the original below it.
 *
 * A token that names no build (an older one issued before the claim carried it, or no
 * token at all) falls back to v1: that is what every client got before this gate existed,
 * so an unknown build is left where it was known to work rather than moved onto a message
 * type it may not have.
 *
 * The claim is the INVITER's, since theirs is the only token in the request — while the
 * message is parsed by the INVITEE. The two agree whenever a party is on one build, which
 * is the normal case; the invitee's own build is on their presence row (`appVersion`) if
 * this ever needs to key off the client that actually reads the frame.
 */
async function gameInviteType(c: Context<App>): Promise<MessageType> {
	const build = buildNumber(await callerVersion(c))
	return build !== null && build >= GAME_INVITE_V2_MIN_BUILD
		? MessageType.GameInviteV2
		: MessageType.GameInvite
}

/**
 * The {@link InviteMode} a v2 game invite carries — what the invite is ASKING FOR, as
 * distinct from the instance it names.
 *
 * `PlayTogether` (22) is the plain "come join me", which is what both paths here send:
 * `POST /invite` is exactly that, and the party fan-out is the same ask aimed at several
 * people at once. `InviteParty` (2) is the other reading of a join-me, and the fan-out is
 * where it would go if the two turn out to be distinguishable — they have not been told
 * apart on the wire yet.
 */
const GAME_INVITE_V2_INVITE_MODE = InviteMode.PlayTogether

/** What an invite points at, in the shape both message versions need to describe it. */
type GameInviteTarget = {
	/** The raw roomInstanceId string — the WHOLE `Data` of a v1 invite. */
	instanceId: string
	/** The instance's room, or null when it didn't resolve. Rides on the message itself. */
	roomId: number | null
	/** The instance's `^`-prefixed wire name, `''` when the instance didn't resolve. */
	name: string
	/** The id of the `room_invite` row this came from — what the invitee redeems. */
	inviteId: number
}

/**
 * The `Data` a game invite carries, which is a different thing per message version:
 *
 * - v1 ({@link MessageType.GameInvite}) is the bare roomInstanceId as a string.
 * - v2 ({@link MessageType.GameInviteV2}) is an escaped JSON object,
 *   `{"InviteId":…,"Name":"^GoldenTrophy","InviteMode":22}` — a STRING holding JSON, not a
 *   nested object, since `Data` is a string field on the Message either way.
 *
 * `Name` is the instance's wire name, the same `^`/`@`-prefixed string presence carries.
 */
function gameInviteData(type: MessageType, target: GameInviteTarget): string {
	if (type !== MessageType.GameInviteV2) return target.instanceId
	return JSON.stringify({
		InviteId: target.inviteId,
		Name: target.name,
		InviteMode: GAME_INVITE_V2_INVITE_MODE,
	})
}

/**
 * Deliver a game invite from `fromId` to `toId` for a room instance — a `MessageReceived`
 * frame carrying a game-invite `Message` the client renders the join prompt from. `target`
 * describes the instance being invited into; what of it reaches the wire depends on the
 * message version (see {@link gameInviteData}), except `RoomId`, which rides on the message
 * itself in both. Best-effort: a hub failure is logged and swallowed.
 *
 * `type` is the caller's game-invite message type from {@link gameInviteType}, resolved by
 * the call site rather than here so the party fan-out settles it once for the whole party
 * instead of re-reading the same token per member.
 *
 * Shared by `POST /invite` (a single explicit invite) and the party fan-out on a room
 * matchmake (one per `AdditionalPlayerIds` entry), so the two can't drift.
 */
async function sendGameInvite(
	c: Context<App>,
	fromId: number,
	toId: number,
	target: GameInviteTarget,
	type: MessageType
): Promise<void> {
	const message = {
		Id: nextLiveMessageId(),
		FromPlayerId: fromId,
		ToPlayerId: toId,
		Type: type,
		Data: gameInviteData(type, target),
		SentTime: new Date().toISOString(),
		RoomId: target.roomId,
	}
	try {
		await c.env.RECFLARE_NOTIFICATIONS_HUB.getByName(HUB_INSTANCE).notifyPlayer(
			toId,
			NotificationType.MessageReceived,
			message
		)
	} catch (err) {
		logger.error('failed to push game-invite MessageReceived notification', {
			fromPlayerId: fromId,
			toPlayerId: toId,
			error: err instanceof Error ? err.message : String(err),
		})
	}
}

/**
 * The sentinel room-instance id the `auth` worker seeds a brand-new player's
 * Orientation presence with (see auth's `placeNewPlayerInOrientation`). The client
 * fires a spurious `player/logout` right after that seed, so logout must NOT clear
 * presence while it still points at Orientation — doing so wipes the seed and
 * bounces the new player to the dorm.
 */
const ORIENTATION_INSTANCE_ID = -2

/**
 * What `/tachyon` answers for a player who is not in an instance. A stored
 * `room_instance` id is never 0 — the table is AUTOINCREMENT from 1 — so the sentinel can't
 * be mistaken for a real instance, and the body stays a number the way the caller reads it.
 */
const NO_INSTANCE = 0

/**
 * Instance-relevant fields pulled from a stored room (scene, name, capacity, …).
 * The `location` is the SubRoom's real `UnitySceneId` — an empty/unknown location
 * makes the client reject the session with "unknown scene location ID".
 *
 * `subRoomId` picks which of the room's subrooms to enter (the client matchmakes
 * into one with `/matchmake/room/{roomId}/{subRoomId}`); an unknown or unspecified
 * subroom falls back to the first public (entry) subroom. Older rooms without
 * an entry setting retain their first-subroom fallback. Explicit subroom IDs stay
 * authoritative, including native RRO joins that select an Unlisted lobby.
 */
function instanceFieldsFromRoom(room: Room, subRoomId?: number) {
	const subRooms = (Array.isArray(room.SubRooms) ? room.SubRooms : []) as Array<
		Record<string, unknown>
	>
	const sub =
		(subRoomId === undefined ? undefined : subRooms.find((s) => s.SubRoomId === subRoomId)) ??
		subRooms.find((s) => s.Accessibility === Accessibility.Public) ??
		subRooms[0]
	const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback)
	const num = (v: unknown, fallback: number) => (typeof v === 'number' ? v : fallback)
	// Room instance names are prefixed with `^` so the client resolves the instance
	// (without it the new scene won't load). Personal dorms are the exception: they
	// carry the owner prefix `@<user>'s Dorm` and must NOT also get a `^`.
	const rawName = str(room.Name, 'Room')
	const name = rawName.startsWith('^') || rawName.startsWith('@') ? rawName : `^${rawName}`
	return {
		roomId: num(room.RoomId, 1),
		subRoomId: num(sub?.SubRoomId, 1),
		location: str(sub?.UnitySceneId),
		// Always the PUBLISHED save. A creator who wants their unpublished work is offered
		// the choice client-side from the `/subrooms/{id}/saves` list — matchmaking is not
		// involved, and serving a staged blob here would put two people in one instance on
		// different versions.
		dataBlob: subRoomDataBlob(sub),
		name,
		maxCapacity: num(sub?.MaxPlayers, 4),
		// The subroom lets players drop into a game already under way, so matchmaking may
		// reuse an in-progress instance rather than open a fresh one beside it.
		supportsJoinInProgress: sub?.SupportsJoinInProgress === true,
		roomInstanceType: room.IsDorm === true ? RoomInstanceType.Dormroom : RoomInstanceType.Public,
		isDorm: room.IsDorm === true,
	}
}

/**
 * Rooms whose subrooms are interchangeable lobbies of one game, compared without the `^`
 * instance prefix and case-insensitively. A matchmake into one that names no subroom
 * joins the busiest of them (see {@link resolveRoomInstance}) instead of the first.
 */
const FILL_FIRST_ROOMS = new Set(['paintball', 'lasertag'])

function isFillFirstRoom(room: Room): boolean {
	return (
		typeof room.Name === 'string' &&
		FILL_FIRST_ROOMS.has(room.Name.replace(/^\^/, '').toLowerCase())
	)
}

/**
 * The subrooms a matchmake naming none may land in: the public ones, the same entrances
 * {@link instanceFieldsFromRoom} defaults to — or only the first subroom when none is
 * public, as there the first one is the entrance.
 */
function entrySubRooms(room: Room): Array<Record<string, unknown>> {
	const subRooms = (Array.isArray(room.SubRooms) ? room.SubRooms : []) as Array<
		Record<string, unknown>
	>
	const valid = subRooms.filter((s) => typeof s.SubRoomId === 'number')
	const entrances = valid.filter((s) => s.Accessibility === Accessibility.Public)
	return entrances.length > 0 ? entrances : valid.slice(0, 1)
}

/**
 * Build the client instance wire shape from a stored room plus the live instance's
 * id + Photon room id (both come from the `room_instance` table so joiners of the
 * same instance share them).
 */
function roomInstanceFromRoom(
	env: Env,
	room: Room,
	isPrivate: boolean,
	instanceId: number,
	photonRoomId: string,
	subRoomId?: number,
	eventId = 0,
	isInProgress = false,
	/** The instance's own name when it differs from the room's: an event's instance carries the event's. */
	name?: string
) {
	const f = instanceFieldsFromRoom(room, subRoomId)
	// The same region the connection info names its Photon apps for — see photonApps.
	const region = instancePhotonRegion(env)
	return {
		roomInstanceId: instanceId,
		roomId: f.roomId,
		subRoomId: f.subRoomId,
		roomInstanceType: eventId > 0 ? RoomInstanceType.MultiInstanceEvent : f.roomInstanceType,
		location: f.location,
		dataBlob: f.dataBlob,
		eventId,
		clubId: 0,
		roomCode: '',
		photonRegion: region,
		photonRegionId: region,
		photonRoomId,
		name: name || f.name,
		maxCapacity: f.maxCapacity,
		isFull: false,
		isPrivate: isPrivate || f.isDorm,
		isInProgress,
		EncryptVoiceChat: false,
	}
}

/**
 * The GUID a matchmake answers with when the request named none. The client's response
 * DTO reads `correlationId` as a Guid, not a nullable one, so a null (or a missing key)
 * is a decode failure on a field it checks before anything else — the all-zero
 * `Guid.Empty` is what an unset Guid serializes as, and it reads as "no correlation".
 */
const EMPTY_CORRELATION_ID = '00000000-0000-0000-0000-000000000000'

/**
 * Read a matchmake request body as a flat field map, whichever way the client encoded it.
 *
 * The 2023 client posts form-urlencoded (`JoinMode=0`, every value a string, arrays sent
 * as a repeated field). The v2 client posts JSON with real types instead —
 * `{"JoinMode": 0, "AdditionalPlayerIds": null, "CorrelationId": "…"}` — so a body read
 * that only knows `parseBody` sees an EMPTY body on every v2 matchmake: no correlation
 * id echoed (the client then can't match the response to its attempt), no JoinMode, no
 * party. Both encodings land here as a field map and the readers below coerce per field,
 * so one set of readers serves both.
 *
 * Hono caches the parsed body, so the several readers that call this on one request
 * parse it once.
 */
async function readRequestFields(c: Context<App>): Promise<Record<string, unknown>> {
	const empty = {} as Record<string, unknown>
	if ((c.req.header('content-type') ?? '').includes('application/json')) {
		const parsed: unknown = await c.req.json().catch(() => null)
		return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
			? (parsed as Record<string, unknown>)
			: empty
	}
	return await c.req.parseBody({ all: true }).catch(() => empty)
}

/**
 * OpenAPI spec for the two `/player` registrations, which differ only in where the ids ride.
 */
function batchPlayerRouteSpec(source: 'query' | 'body'): DescribeRouteOptions {
	return {
		tags: ['Presence'],
		summary: 'Batch player presence lookup',
		description: [
			'Returns each requested player’s presence. `id` is repeated once per player',
			'(`?id=2&id=155&id=153`, or the same fields in a form-urlencoded body) — one value',
			'each, not comma-separated. With no ids, serves a single default (online) player.',
		].join(' '),
		...(source === 'query'
			? {
					parameters: [
						{
							name: 'id',
							in: 'query',
							required: false,
							description: 'Repeated once per player id (`?id=2&id=155`); not comma-separated',
							schema: { type: 'array', items: { type: 'string' } },
						},
					],
				}
			: { requestBody: form(BatchPlayerIdsRequest, 'Repeated `id` fields') }),
		responses: { 200: json(BatchPlayerDto.array(), 'One entry per requested player') },
	}
}

/**
 * Returns each requested player's presence. Ids come from repeated `id` query params AND,
 * on the POST form, repeated `id` body fields; with none, serves the static
 * getplayer.json default. Deduped (first occurrence wins) so a repeated id can't double
 * an entry or waste a bound parameter.
 */
async function batchPlayers(c: Context<App>) {
	// `readRequestFields` serves the v2 client's JSON too, where an id is a real number
	// rather than a form field's string — coerce rather than filtering those away.
	const body = c.req.method === 'POST' ? await readRequestFields(c) : {}
	const raw = body['id'] ?? body['Id']
	const ids = [
		...new Set(
			[...(c.req.queries('id') ?? []), ...(Array.isArray(raw) ? raw : [raw])]
				.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
				.map((v) => Number.parseInt(String(v).trim(), 10))
				.filter((n) => !Number.isNaN(n))
		),
	]
	if (ids.length === 0) return c.json(DEFAULT_GET_PLAYER)

	// One query per 99-id chunk (D1 `WHERE account_id IN (…)`), rather than a point read
	// per id as the KV store required.
	const presences = await getPresences<RoomInstance>(c.env.DB, ids)
	// Offline players have no stored build; show them on the viewer's own build.
	const version = await callerVersion(c)
	// What each player's room means for them: is its anticheat on, and do they hold the
	// maker pen there. Only this lookup carries the two — nothing the game client reads.
	// One query for everyone standing in a room; a player in none reads false for both.
	const flags = await getPlayerRoomFlags(
		c.env.DB,
		[...presences].flatMap(([accountId, presence]) => {
			const instance = presence.roomInstance
			return typeof instance?.roomId === 'number'
				? [{ accountId, roomId: instance.roomId, subRoomId: instance.subRoomId }]
				: []
		})
	)
	// A shared song is for friends only; look them up only when somebody asked about is sharing.
	const viewer = [...presences.values()].some((p) => p.nowPlaying) ? await authedId(c) : null
	const friends = new Set(
		viewer === null ? [] : [viewer, ...(await getFriendIds(c.env.DB, viewer))]
	)
	return c.json(
		ids.map((playerId) => ({
			...playerPayload(playerId, presences.get(playerId), version, friends.has(playerId)),
			...(flags.get(playerId) ?? NO_ROOM_FLAGS),
		}))
	)
}

/**
 * Look a field up case-insensitively — the client's casing isn't guaranteed across its
 * surfaces — taking the first value when the form encoding repeated it.
 */
function field(fields: Record<string, unknown>, name: string): unknown {
	const key = Object.keys(fields).find((k) => k.toLowerCase() === name.toLowerCase())
	const value = key === undefined ? undefined : fields[key]
	return Array.isArray(value) ? value[0] : value
}

/** A field as a non-empty string (JSON sends one directly; form sends everything as one). */
function fieldString(fields: Record<string, unknown>, name: string): string | undefined {
	const value = field(fields, name)
	return typeof value === 'string' && value ? value : undefined
}

/** A field as an integer — JSON sends a number, form sends its decimal spelling. */
function fieldInt(fields: Record<string, unknown>, name: string): number | undefined {
	const value = field(fields, name)
	if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : undefined
	if (typeof value !== 'string') return undefined
	const parsed = Number.parseInt(value.trim(), 10)
	return Number.isNaN(parsed) ? undefined : parsed
}

/**
 * A field as a boolean — JSON sends `true`/`false`, the form encoding `True`/`False`.
 * Anything else (absent, garbage) reads as false.
 */
function fieldBool(fields: Record<string, unknown>, name: string): boolean {
	const value = field(fields, name)
	if (typeof value === 'boolean') return value
	return typeof value === 'string' && value.trim().toLowerCase() === 'true'
}

/**
 * The `CorrelationId` the client tagged this matchmake with. The client generates one
 * per matchmake attempt and refuses the session ("Unable to connect to game session")
 * unless the response carries the same GUID back, so this is echoed on EVERY matchmake
 * response — the refusals included, since a refusal the client can't correlate is a
 * matchmake it goes on waiting for.
 *
 * Read out of the form body (`CorrelationId=<guid>`, what the client posts), falling
 * back to a query param for the matchmakes that carry no body, and matched
 * case-insensitively like the other reverse-engineered fields here. `EMPTY_CORRELATION_ID`
 * when the request named none — an older client that doesn't send one still gets a
 * well-formed GUID rather than a null its decoder would choke on.
 */
async function readCorrelationId(c: Context<App>): Promise<string> {
	const posted = fieldString(await readRequestFields(c), 'CorrelationId')
	if (posted !== undefined) return posted

	const queried = c.req.query('CorrelationId') ?? c.req.query('correlationId')
	return queried || EMPTY_CORRELATION_ID
}

/**
 * How the instance is matched into, echoed on every v2 instance. The stored policy
 * (`PUT /roominstance/:id/matchpolicy`) is not threaded through to the wire instance,
 * which is rebuilt from the room; a matchmake only ever lands in an instance that is not
 * `Ignore`, so this echoes Default. Kept as a named field rather than dropped, because
 * the client's decoder wants the key.
 */
const DEFAULT_MATCHMAKING_POLICY = 0

/**
 * The v2 client's projection of an instance: PascalCase, and a SUBSET of the fields the
 * older wire shape carries. The reference server's v2 response has no `DataBlob` and no
 * Photon coordinates (`PhotonRegion`/`PhotonRegionId`/`PhotonRoomId`) at all, and adds
 * `MatchmakingPolicy`; this mirrors it exactly rather than PascalCasing the v1 object,
 * because sending fields the reference doesn't send is how you find out the hard way
 * that the client reads one of them.
 *
 * Only the wire shape differs — an instance is the same row whichever spelling asked for
 * it. That does NOT mean a v1 and a v2 client asking for the same public room land in the
 * same one: instances are scoped to the caller's client build, and these are two builds,
 * so each gets its own session of the room (see resolveRoomInstance).
 */
function toV2RoomInstance(instance: RoomInstance) {
	return {
		RoomInstanceId: instance.roomInstanceId,
		RoomId: instance.roomId,
		SubRoomId: instance.subRoomId,
		Location: instance.location,
		EventId: instance.eventId,
		ClubId: instance.clubId,
		RoomCode: instance.roomCode,
		Name: instance.name,
		MaxCapacity: instance.maxCapacity,
		IsFull: instance.isFull,
		IsPrivate: instance.isPrivate,
		IsInProgress: instance.isInProgress,
		EncryptVoiceChat: instance.EncryptVoiceChat,
		RoomInstanceType: instance.roomInstanceType,
		MatchmakingPolicy: DEFAULT_MATCHMAKING_POLICY,
	}
}

/**
 * The matchmake paths whose responses are the PascalCase envelope (`ErrorCode`,
 * `CorrelationId`, `RoomInstance`) rather than the lowercase one with its `result` twin.
 *
 * `/matchmake/v2/` is the 2025 client's rewrite of the older routes. `/matchmake/invite/`
 * has no older spelling — it only ever existed on the 2025 client, and so only ever spoke
 * this shape.
 */
const PASCAL_CASE_MATCHMAKE_PATHS = ['/matchmake/v2/', '/matchmake/invite/']

/**
 * A matchmake response: the join-result code, the instance (null on a refusal), and the
 * request's correlation id echoed back. Every matchmake route answers through here, so
 * none of them can forget the echo.
 *
 * `result` and `errorCode` are the SAME code under two names. The client reads `result`
 * first; `errorCode` is kept because that's what this server has always sent and what
 * every other consumer (and this worker's own tests) reads. They must never disagree —
 * that's why nothing builds this envelope by hand.
 *
 * Some routes answer a different envelope — PascalCase `ErrorCode`, `CorrelationId`,
 * `RoomInstance`, no `result` twin — so the shape is chosen HERE, off the request path,
 * rather than in the handlers. That keeps the two spellings from drifting and, more
 * importantly, means everything answering on such a path answers in that shape: the ban
 * gate, a refusal, and the success all go through this one function.
 *
 * See {@link PASCAL_CASE_MATCHMAKE_PATHS} for which paths those are.
 */
async function matchmakeResult(
	c: Context<App>,
	errorCode: MatchmakingErrorCode | number,
	roomInstance: RoomInstance | null
) {
	const correlationId = await readCorrelationId(c)
	if (PASCAL_CASE_MATCHMAKE_PATHS.some((prefix) => c.req.path.startsWith(prefix))) {
		return c.json({
			ErrorCode: errorCode,
			CorrelationId: correlationId,
			RoomInstance: roomInstance === null ? null : toV2RoomInstance(roomInstance),
		})
	}
	return c.json({
		errorCode,
		result: errorCode,
		roomInstance,
		correlationId,
	})
}

/** Read the session's `LoginLock` GUID from the body (undefined when absent/empty). */
async function readLoginLock(c: Context<App>): Promise<string | undefined> {
	return fieldString(await readRequestFields(c), 'LoginLock')
}

/** Read the `JoinMode` field (2 = private instance). */
async function readJoinMode(c: Context<App>): Promise<number> {
	return fieldInt(await readRequestFields(c), 'JoinMode') ?? 0
}

/**
 * Read the room-matchmake body once: `JoinMode` (2 = private), the party members to
 * pull along (`AdditionalPlayerIds`), and the two party flags.
 *
 * - `AdditionalPlayersAutoFollow`: the client will send those members after the caller
 *   ITSELF — each of their games issues its own matchmake — so no invite is sent.
 * - `ShouldKeepPlayerWithParty`: the caller wants to land with their party (their party
 *   chat thread), so an instance of the room one of them is already in is joined first.
 *
 * `AdditionalPlayerIds`: the 2023 client posts its party on a room matchmake
 * so they can be invited into the instance the leader lands in; there it's a REPEATED form
 * field (one id each, never comma-separated), while the v2 client sends a JSON array — or
 * `null` when the player is alone, which is not an empty array and must not parse as one
 * bad id. Ids are parsed defensively, de-duplicated, and non-positive/garbage dropped.
 */
async function readMatchmakeBody(c: Context<App>): Promise<{
	joinMode: number
	additionalPlayerIds: number[]
	autoFollow: boolean
	keepWithParty: boolean
}> {
	const body = await readRequestFields(c)
	const joinMode = fieldInt(body, 'JoinMode') ?? 0

	const key = Object.keys(body).find((k) => k.toLowerCase() === 'additionalplayerids')
	const raw = key === undefined ? null : body[key]
	// Repeated form field or JSON array → the values; a lone value → a one-element list;
	// null/absent → nothing.
	const values = Array.isArray(raw) ? raw : raw === null || raw === undefined ? [] : [raw]
	const additionalPlayerIds = [
		...new Set(
			values
				.map((v) =>
					typeof v === 'number'
						? Math.trunc(v)
						: typeof v === 'string'
							? Number.parseInt(v.trim(), 10)
							: Number.NaN
				)
				.filter((n) => Number.isFinite(n) && n > 0)
		),
	]
	return {
		joinMode,
		additionalPlayerIds,
		autoFollow: fieldBool(body, 'AdditionalPlayersAutoFollow'),
		keepWithParty: fieldBool(body, 'ShouldKeepPlayerWithParty'),
	}
}

/**
 * Invite the caller's party members into the instance the caller just matchmade into —
 * the `AdditionalPlayerIds` fan-out. Each member gets the same game invite `POST /invite`
 * sends, pointing at this instance, so a party matchmake pulls the whole party along. The
 * leader is skipped (already in). Best-effort per member (sendGameInvite swallows its own
 * failures), and never blocks the matchmake beyond the sends themselves.
 *
 * Each member's invite is RECORDED, exactly as `POST /invite` records one, because the row
 * is what the member redeems the frame against: the 2025 client joins off a party invite
 * through `/matchmake/invite/{InviteId}` or `/matchmake/v2/player/{leaderId}`, and both
 * resolve a `room_invite` row. A fan-out that only pushed the frame minted no row, so every
 * party invite read as expired the moment it arrived while a manual `POST /invite` worked.
 */
async function inviteParty(
	c: Context<App>,
	leaderId: number,
	playerIds: number[],
	instance: RoomInstance
): Promise<void> {
	// One read of the leader's token for the whole party — every member gets the same
	// message, so the type can't differ between them.
	const type = await gameInviteType(c)
	await Promise.all(
		playerIds
			.filter((pid) => pid !== leaderId)
			.map(async (pid) => {
				// The row before the frame, as `POST /invite` does: the frame names the row's id,
				// so an invite that couldn't be recorded has nothing to redeem and isn't sent.
				const invite = await createRoomInvite(c.env.DB, leaderId, pid, instance.roomId)
				if (invite === null) {
					logger.error('failed to record party room invite', {
						fromPlayerId: leaderId,
						toPlayerId: pid,
						roomId: instance.roomId,
					})
					return
				}
				// The leader's own instance, which every member is being pulled into.
				const target: GameInviteTarget = {
					instanceId: String(instance.roomInstanceId),
					roomId: instance.roomId,
					name: instance.name,
					inviteId: invite.RoomInviteId,
				}
				await sendGameInvite(c, leaderId, pid, target, type)
			})
	)
}

/**
 * The outcome of resolving a room to join: the instance, or the `errorCode` to answer
 * with. Kept as a pair rather than a bare null so callers can tell a room that isn't
 * there (NoSuchRoom) from one the caller is banned from — those answer different codes.
 */
type ResolvedInstance =
	| { instance: RoomInstance; errorCode: MatchmakingErrorCode.Success }
	| { instance: null; errorCode: MatchmakingErrorCode }

/**
 * The operator's room substitutions, parsed from the `ROOM_REDIRECTS` var: a map of
 * the room id the client asks for to the room it actually enters (id or room name).
 * The var is comma-separated `<fromRoomId>=<to>` pairs, e.g. `2=MyHub,3=100`.
 *
 * Keyed on the source's numeric id rather than the path segment because the client can
 * matchmake by either id or name (`/matchmake/room/2` and `/matchmake/room/RecCenter`
 * are the same room), so the substitution is matched against the room D1 resolved —
 * one entry then covers both spellings. Unparseable pairs are skipped rather than
 * failing the matchmake: a typo in the knob must not take room entry down.
 */
function roomRedirects(env: Env): Map<number, string> {
	const map = new Map<number, string>()
	if (typeof env.ROOM_REDIRECTS !== 'string') return map
	for (const pair of env.ROOM_REDIRECTS.split(',')) {
		const eq = pair.indexOf('=')
		if (eq === -1) continue
		const from = Number(pair.slice(0, eq).trim())
		const to = pair.slice(eq + 1).trim()
		if (!Number.isInteger(from) || to === '') continue
		map.set(from, to)
	}
	return map
}

/**
 * Apply the operator's `ROOM_REDIRECTS` substitution to a room the client asked for.
 * Answers the room to actually enter, plus the subroom to enter it by.
 *
 * A substituted room drops the requested subroom: the id the client sent addresses a
 * subroom of the room it *asked* for, and the same number in the target room is a
 * different place entirely (or nothing at all), so entry falls back to the target's
 * default subroom. Substitution is a single hop — `2=3,3=2` swaps the two rooms rather
 * than looping — and an unresolvable target leaves the original room in place, so a
 * typo'd knob degrades to "no substitution" instead of a dead hub.
 *
 * Only builds NEWER than the 2023 client ({@link BUILD_2023}) are substituted. A caller on
 * that build or an older one — or on a token that names none, which matchmakes as
 * `GAME_VERSION` (see {@link callerGameVersion}) — enters the room they asked for.
 */
async function substituteRoom(
	c: Context<App>,
	room: Room,
	subRoomId?: number
): Promise<{ room: Room; subRoomId?: number }> {
	const fromId = typeof room.RoomId === 'number' ? room.RoomId : NaN
	const to = roomRedirects(c.env).get(fromId)
	if (to === undefined) return { room, subRoomId }

	const build = buildNumber(await callerGameVersion(c))
	if (build === null || build <= BUILD_2023) return { room, subRoomId }

	const toId = Number.parseInt(to, 10)
	const target = Number.isNaN(toId)
		? await getRoomByName(c.env.DB, to)
		: await getRoomById(c.env.DB, toId)
	if (!target) {
		logger.warn('room redirect target not found; entering the requested room', {
			roomId: fromId,
			target: to,
		})
		return { room, subRoomId }
	}

	logger.info('room redirected', { roomId: fromId, target: to })
	return { room: target, subRoomId: undefined }
}

/**
 * Whether {@link resolveRoomInstance} applies the room's accessibility gate
 * ({@link canEnterRoom}): `true` for the room routes, `'ignore-presence'` for the instance
 * clear (gated, but a player's presence in the room doesn't admit them), `false` otherwise.
 * `'staff'` is the room routes' gate for a caller holding `rooms:moderate`: admitted to any
 * room, but still a room route — an unpublished room's one shared private session applies.
 */
type AccessibilityGate = boolean | 'ignore-presence' | 'staff'

/**
 * Resolve a room by `:room` path segment (numeric id or name) from D1, then find a
 * joinable instance of it (public matchmakes reuse one via the `room_instance`
 * table) or create a new one. A null instance carries the error code to answer:
 * NoSuchRoom when the room isn't in the DB, BannedFromRoom when the caller is banned.
 *
 * Every matchmake that names a room lands here, so this is also where the operator's
 * room substitutions apply (`ROOM_REDIRECTS`) — everything downstream, from the ban
 * check to presence and the visit count, sees only the room actually entered.
 *
 * It is also where a session's client build is decided. An instance is reused only when
 * it is running the caller's own build, and a new one is stamped with it, so players
 * only ever share a Photon room with others on the same version of the room — two builds
 * in one instance disagree about how the scene and its objects serialize, and each side
 * simply fails to see what the other spawned. Players on another build therefore don't
 * count as somebody to join: a room busy with them reads as empty and the caller gets a
 * fresh instance beside them.
 */
async function resolveRoomInstance(
	c: Context<App>,
	roomKey: string,
	isPrivate: boolean,
	ownerId: number,
	requestedSubRoomId?: number,
	gateOnAccessibility: AccessibilityGate = false,
	eventId = 0,
	hosts?: () => Promise<readonly number[]>,
	/** `ShouldKeepPlayerWithParty`: join an instance a party member is in before anything else. */
	keepWithParty = false
): Promise<ResolvedInstance> {
	const id = Number.parseInt(roomKey, 10)
	const requested = Number.isNaN(id)
		? await getRoomByName(c.env.DB, roomKey)
		: await getRoomById(c.env.DB, id)
	if (!requested) return { instance: null, errorCode: NO_SUCH_ROOM }

	const { room, subRoomId } = await substituteRoom(c, requested, requestedSubRoomId)

	let f = instanceFieldsFromRoom(room, subRoomId)
	// An event's instances are named after the event: the 2026 client's profile and friends
	// status shows only the instance's name, so this is how "in <event>" reaches it.
	if (eventId > 0) {
		const event = await getEventById(c.env.DB, eventId)
		if (event?.Name) f.name = event.Name
	}

	// A banned player never gets an instance. This is the whole enforcement of a room
	// ban: the Photon room id only ever reaches a player through a matchmake, so
	// refusing here means they have no coordinates to join or interact with. Handled
	// before any instance is created or reused so a ban can't spawn one.
	if (await isPlayerBannedFromRoom(c.env.DB, f.roomId, ownerId)) {
		logger.info('matchmake refused: player banned from room', { roomId: f.roomId, ownerId })
		return { instance: null, errorCode: BANNED_FROM_ROOM }
	}

	// An unpublished room admits only its people (see canEnterRoom). Only the ROOM routes
	// ask for this: an event or a clubhouse matchmake has already decided the caller
	// belongs (invited to the event, a member of the club) and its room may well be private
	// — that's what holding an event in your own room looks like. Checked against the room
	// actually entered, after any substitution, and before an instance exists.
	if (
		gateOnAccessibility &&
		gateOnAccessibility !== 'staff' &&
		!(await canEnterRoom(c.env.DB, room, ownerId, gateOnAccessibility !== 'ignore-presence'))
	) {
		logger.info('matchmake refused: room is not published and player is not admitted', {
			roomId: f.roomId,
			ownerId,
			accessibility: room.Accessibility,
		})
		return { instance: null, errorCode: ROOM_IS_PRIVATE }
	}

	// The event and clubhouse routes skip that gate because their own guest list decides who
	// comes in — but a guest list can only open a room its HOSTS could open. Which room an
	// event or a club points at is just an id its creator typed, so without this, creating
	// an event (or a club) naming somebody else's unpublished room or dorm was a way into
	// it. `hosts` names who vouches for the room (the event's creator, the club's co-owners
	// and up); one of them, or the caller, must have standing on the room actually entered.
	// Read lazily: a published room never asks.
	if (hosts && !isOpenRoom(room) && !hasRoomStanding(room, ownerId)) {
		const hostIds = await hosts()
		if (!hostIds.some((hostId) => hasRoomStanding(room, hostId))) {
			logger.info('matchmake refused: room is not published and no host has standing on it', {
				roomId: f.roomId,
				ownerId,
				eventId,
				accessibility: room.Accessibility,
			})
			return { instance: null, errorCode: ROOM_IS_PRIVATE }
		}
	}

	// An unpublished room has no PUBLIC instances, whatever `JoinMode` asked for. The gate
	// above only decides who may START a session; a public one is then a door for everyone
	// it never admitted — a friend follows the owner in, and `IsPrivate: false` tells every
	// client the session is open. The owner walking through their own room's subroom door
	// posts `JoinMode` 0, so this has to be decided here rather than trusted from the body.
	// Room routes only, like the gate — an event or a clubhouse held in a private room is a
	// session its own guest list shares.
	//
	// It is also ONE session, not a fresh one per matchmake: an unpublished room has a
	// single private instance (per subroom and build), and everyone the gate admits is
	// placed in it — that is what "come look at my room" means to a co-owner. Spawning a
	// fresh instance each time, as `JoinMode` 2 does on a published room, put the creator
	// and each person they let in into separate empty copies of the room.
	const unpublished = gateOnAccessibility && !isPublished(room)
	const privateInstance = isPrivate || unpublished

	// The build this player is on, from their token. A 2023 client can't load a scene
	// saved at a newer persistence version, so it is refused the room outright (see
	// persistenceVersionRefusal) before any instance is created or reused.
	const tokenVersion = await callerVersion(c)
	const tooNew = persistenceVersionRefusal(room, tokenVersion)
	if (tooNew !== null) {
		logger.info('matchmake refused: room persistence version too new for client build', {
			roomId: f.roomId,
			ownerId,
			gameVersion: tokenVersion,
		})
		return { instance: null, errorCode: tooNew }
	}

	// Never place the player back into the instance they're already in: the client
	// keys the room transition off a changing `roomInstanceId`, so re-matchmaking into
	// your current instance (e.g. the only public instance of a room you're already in)
	// returns the same id and hangs the client mid-join. Exclude it from the join
	// search, which pushes them to another live instance if one exists or forces a
	// fresh one below. (Only the paths that reuse instances — public, and the shared
	// session of an unpublished room — need the read; a private matchmake into a
	// published room always gets a fresh instance.)
	const reusesInstance = unpublished || !privateInstance
	const currentInstanceId =
		reusesInstance || keepWithParty
			? (await getPresence<RoomInstance>(c.env.DB, ownerId))?.roomInstance?.roomInstanceId
			: undefined
	// The same BUILD (the date, with the client's point release dropped), with GAME_VERSION
	// standing in for a token that names none. It scopes the search below and is stamped on
	// the instance when one is created, which is what keeps a session to a single client
	// build — and lets every point release of that build share it.
	const gameVersion = gameBuild(tokenVersion) ?? GAME_VERSION
	// Reuse an existing joinable instance *of the same subroom and the same build* —
	// subrooms are separate places, so joining one must never land you in another, and
	// neither must a session running a different version of the room. A published room
	// reuses a public instance; an unpublished one reuses its single private session.
	// A private matchmake into a published room always gets a fresh instance. Create
	// one when there's nothing to join.
	//
	// An event's sessions are its own: an event matchmake reuses only an instance stamped
	// with that event (and stamps the one it creates), and a room matchmake — `eventId` 0
	// — never reuses an event's.
	//
	// A game room whose subrooms are interchangeable arenas (^Paintball, ^LaserTag), entered
	// with no subroom named, first looks across ALL its entry subrooms and joins the busiest
	// one — otherwise everyone is funnelled into the first arena while a game is waiting for
	// players in the next. Its subroom then decides the instance's scene, capacity and blob.
	//
	// Before any of that, a caller asking to be kept with their party (their party chat
	// thread) joins the instance of this room the most of them are already in — private,
	// in progress or not, since a party member isn't a stranger those keep out. A named
	// subroom still scopes it. A party with nobody here matchmakes as normal, but TOGETHER: the ordinary search below only
	// takes an instance with a free slot for every one of them (the caller included), and
	// when none has, a fresh instance is opened for the party.
	const partyMemberIds = keepWithParty ? await getPartyMemberIds(c.env.DB, ownerId) : []
	const seats = partyMemberIds.length + 1
	let instance = keepWithParty
		? await getPartyMemberInstance(
				c.env.DB,
				f.roomId,
				gameVersion,
				partyMemberIds,
				eventId,
				subRoomId,
				currentInstanceId
			)
		: null
	// The session the caller lands in decides whether it reads as private, and its subroom
	// what scene, capacity and blob they're served.
	let joinedPrivate = privateInstance
	if (instance) {
		joinedPrivate = instance.isPrivate
		f = { ...instanceFieldsFromRoom(room, instance.subRoomId), name: f.name }
	}
	instance ??=
		subRoomId === undefined && !privateInstance && eventId === 0 && isFillFirstRoom(room)
			? await getMostFilledJoinableInstance(
					c.env.DB,
					f.roomId,
					gameVersion,
					entrySubRooms(room).map((s) => ({
						subRoomId: s.SubRoomId as number,
						joinInProgress: s.SupportsJoinInProgress === true,
					})),
					currentInstanceId,
					seats
				)
			: null
	if (instance) f = { ...instanceFieldsFromRoom(room, instance.subRoomId), name: f.name }
	instance ??= unpublished
		? await getSharedPrivateInstance(
				c.env.DB,
				f.roomId,
				gameVersion,
				f.subRoomId,
				currentInstanceId,
				eventId,
				seats
			)
		: privateInstance
			? null
			: await getJoinableInstance(
					c.env.DB,
					f.roomId,
					gameVersion,
					f.subRoomId,
					currentInstanceId,
					eventId,
					f.supportsJoinInProgress,
					seats
				)
	if (!instance) {
		instance = await createRoomInstance(c.env.DB, {
			ownerAccountId: ownerId,
			roomId: f.roomId,
			subRoomId: f.subRoomId,
			location: f.location,
			dataBlob: f.dataBlob,
			photonRoomId: crypto.randomUUID(),
			name: f.name,
			maxCapacity: f.maxCapacity,
			isPrivate: privateInstance || f.isDorm,
			// An event's session is the client's MultiInstanceEvent, which is what makes the
			// 2026 client load the event behind it and run broadcasting there.
			roomInstanceType: eventId > 0 ? RoomInstanceType.MultiInstanceEvent : f.roomInstanceType,
			gameVersion,
			eventId,
		})
	}
	return {
		instance: roomInstanceFromRoom(
			c.env,
			room,
			joinedPrivate,
			instance.roomInstanceId,
			instance.photonRoomId,
			f.subRoomId,
			instance.eventId,
			instance.isInProgress,
			f.name
		),
		errorCode: MatchmakingErrorCode.Success,
	}
}

/**
 * The room matchmake, shared by the 2023 client's `/matchmake/room/{roomId}` (plus its
 * `/{subRoomId}` form) and the newer client's `/matchmake/v2/…` spelling of the same two
 * routes. The v2 paths behave identically for now — the client sends the same body and
 * reads the same envelope back — so they are the same handler under a second path rather
 * than a copy that can drift.
 *
 * The one gate that is these routes' alone is the room's ACCESSIBILITY (see
 * {@link canEnterRoom}): a room that isn't published answers `RoomIsPrivate` (25) to anyone
 * but its creator, its role holders and its invitees, in either join mode — a private
 * instance of an unpublished room is still a way into it. Staff holding `rooms:moderate`
 * are admitted to any room (a room nobody else can enter is one nobody can moderate),
 * though a room ban still refuses them. Those it does admit always get
 * a PRIVATE instance of it, whatever `JoinMode` they posted — and the SAME one: an
 * unpublished room has a single private instance per subroom and build, shared by
 * everyone it admits (see `getSharedPrivateInstance`).
 *
 * `subRoomId` is optional: absent, `resolveRoomInstance` falls back to the room's first
 * subroom (its default entrance).
 */
async function matchmakeIntoRoom(c: Context<App>) {
	const id = await authedId(c)
	if (id === null) return unauthorized(c)
	const { joinMode, additionalPlayerIds, autoFollow, keepWithParty } = await readMatchmakeBody(c)
	const rawSubRoomId = c.req.param('subRoomId')
	const subRoomId = rawSubRoomId === undefined ? undefined : Number.parseInt(rawSubRoomId, 10)
	const roles = await validateAndGetRoles(c.req.raw, await c.env.JWT_SECRET.get())
	const staff = roles !== null && (await can(roles, PERMISSIONS.ROOMS_MODERATE))
	const { instance, errorCode } = await resolveRoomInstance(
		c,
		c.req.param('roomId') ?? '',
		joinMode === 2,
		id,
		subRoomId,
		// Named by id, so the room's own accessibility is the gate (canEnterRoom): an
		// unpublished room refuses everyone but its people, its invitees and staff with 25.
		staff ? 'staff' : true,
		0,
		undefined,
		keepWithParty
	)
	if (!instance) return matchmakeResult(c, errorCode, null)
	await enterRoom(c, id, instance)
	// Pull the caller's party (AdditionalPlayerIds) into the instance they landed in —
	// unless their games follow on their own (AutoFollow), matchmaking after the caller.
	if (!autoFollow) await inviteParty(c, id, additionalPlayerIds, instance)
	return matchmakeResult(c, 0, instance)
}

/**
 * The authed player's personal dorm instance. Resolves their dorm room — the one they picked
 * through `rooms` `PUT /dormroom/me`, else their provisioned one, created on first access — then backs
 * it with a private `room_instance` carrying its own Photon room id (dorms are isolated
 * from each other). The room's current scene/saved data is re-read each time, so edits
 * show up on the next visit — what persists about a dorm is the ROOM and the scene saved
 * in it, not the session.
 *
 * One instance PER CLIENT BUILD: a dorm isn't private to its owner — they can invite
 * people in — so it's an instance like any other and a build gets its own. An owner on a
 * new build and a guest still on the old one end up in different sessions of the same
 * dorm and can't see each other, which is the point: a mixed instance is a room where
 * each side silently fails to see what the other spawned.
 *
 * A dorm instance is reused while it lasts — the owner leaving and coming back on the
 * same build lands in the same session — but it is swept like any other once it sits
 * empty past the grace window, and they simply get a fresh one on the next visit.
 */
async function playerDormInstance(c: Context<App>, accountId: number): Promise<RoomInstance> {
	// The dorm the player picked (`rooms` `PUT /dormroom/me`) replaces their provisioned one.
	const room = await getPlayerDormRoom(c.env.DB, c.env.RECFLARE_PLAYER_SETTINGS, accountId)
	const f = instanceFieldsFromRoom(room)
	const gameVersion = await callerGameVersion(c)
	// Reuse this build's dorm instance (private, so getJoinableInstance won't find it).
	let instance = (await getRoomInstancesByRoom(c.env.DB, f.roomId, gameVersion))[0]
	if (!instance) {
		instance = await createRoomInstance(c.env.DB, {
			ownerAccountId: accountId,
			roomId: f.roomId,
			subRoomId: f.subRoomId,
			location: f.location,
			dataBlob: f.dataBlob,
			photonRoomId: crypto.randomUUID(),
			name: f.name,
			maxCapacity: f.maxCapacity,
			isPrivate: true,
			roomInstanceType: f.roomInstanceType,
			gameVersion,
		})
	}
	return roomInstanceFromRoom(c.env, room, true, instance.roomInstanceId, instance.photonRoomId)
}

/**
 * Whether a matchmake is one a BANNED account is still allowed: the ones that can only put
 * them in their own dorm.
 *
 * `/matchmake/dorm` resolves the caller's dorm and nothing else. `/matchmake/none` normally
 * answers whatever instance their presence names, falling back to the dorm — so it is allowed
 * only because the handler sends a banned caller to the dorm outright (see `bannedToDorm`).
 * Both are in the list because which one the client calls on load-in depends on the build, and
 * a banned player who cannot complete either never reaches the screen telling them they are
 * banned.
 *
 * Matched on the path rather than the route, because the check runs in middleware, before Hono
 * has picked one. A trailing slash is accepted — the client sends both spellings elsewhere —
 * and nothing else is: `/matchmake/dormitory` must not read as the dorm.
 */
const isDormMatchmake = (path: string): boolean => /^\/matchmake\/(dorm|none)\/?$/.test(path)

const app = new Hono<App>()
	.use(
		'*',
		// middleware
		(c, next) =>
			useWorkersLogger(c.env.NAME, {
				environment: c.env.ENVIRONMENT,
				release: c.env.SENTRY_RELEASE,
			})(c, next)
	)

	// A banned player goes nowhere. Room bans are per-room and checked per route (they
	// depend on which room you're entering); a BAN isn't about a room at all, so it's
	// enforced once here, across every matchmake — by room, by subroom, by instance, into
	// a club's clubhouse, following a friend, and into their own dorm. A gate rather than
	// six copies of the same check: a route added later inherits it, and there is no
	// matchmake left that hands a banned player Photon coordinates.
	//
	// `resolveBan` matches the caller's own account AND the accounts they share a proven
	// platform identity or an IP with, so a ban survives the evader making a new account
	// (see bans-db.ts; the operator narrows the linked arms with BAN_EVASION_MATCH). The
	// arm that matched is logged, because "banned" and "shares a network with somebody
	// banned" are very different things to be looking at in a log.
	//
	// It answers the same BannedFromRoom the room bans do. The code is per-room in name
	// only — it's the one refusal the client renders as "you are banned" instead of a room
	// that mysteriously fails to load, and it's what the enum offers.
	//
	// ONE exception: a BLOCKED player may still matchmake into their own DORM.
	// `auth` already issues them a token, because the client has to be signed in to reach
	// `api`'s moderationBlockDetails — the screen that tells them they are banned, for how long
	// and why. Refused every matchmake, the client never finishes loading in and never draws
	// that screen, so a banned player saw nothing but a game that would not start. Their dorm
	// is private to them and reachable by nobody else, so letting them sit in it costs nothing
	// and is where they read the ban. Everything else — every public room, club, event,
	// instance, invite and follow — is still refused, which is the ban.
	//
	// Only the two load-in calls, `/matchmake/dorm` and `/matchmake/none` — which one the
	// client makes depends on the build. `dorm` resolves the CALLER'S dorm and nothing else;
	// `none` would otherwise hand back whatever instance their presence names, so for a banned
	// caller its handler answers the dorm outright rather than trusting a stale row.
	//
	// Ban EVASION gets the dorm too. `auth` signs those accounts in like any other, so refusing
	// them the dorm would leave the client stuck on load-in — the exact failure this exception
	// exists to fix — and they are held to it by the same gate. They see no block screen (that
	// describes the caller's OWN ban, and they have none), but a player sitting in their dorm
	// unable to enter any room is where a ban leaves them either way.
	//
	// Unauthenticated requests fall through untouched: the route's own `authedId` answers
	// 401, which mustn't turn into "banned" just because the token was missing.
	.use('/matchmake/*', async (c, next) => {
		const id = await authedId(c)
		if (id !== null) {
			const match = await resolveBan(c.env.DB, id, {
				identity: { ip: c.req.header('cf-connecting-ip') },
				arms: banEvasionMatch(c.env.BAN_EVASION_MATCH),
			})
			if (match && !isDormMatchmake(c.req.path)) {
				logger.info('matchmake refused: player banned', {
					accountId: id,
					via: match.via,
					bannedAccountId: match.bannedAccountId,
					path: c.req.path,
				})
				return matchmakeResult(c, BANNED_FROM_ROOM, null)
			}
			if (match) {
				// Tells `/matchmake/none` to answer the dorm rather than the caller's presence.
				c.set('bannedToDorm', true)
				logger.info('blocked player allowed into their own dorm', {
					accountId: id,
					via: match.via,
					reportId: match.ban.id,
					banExpires: match.ban.ban_expires,
				})
			}
		}
		await next()
	})

	.onError(withOnError())
	.notFound(withNotFound())

	// ---- Player presence -----------------------------------------------------
	// login records the session's `LoginLock` in presence so the heartbeat can verify
	// each beat belongs to this login; it must otherwise leave presence intact (clearing
	// the room instance here would bounce the player to the dorm). Presence is overwritten
	// by matchmake — which carries the lock forward — and expires on its own TTL.
	.post(
		'/player/login',
		describeRoute({
			tags: ['Presence'],
			summary: 'Record the session login lock',
			description: [
				'Records the posted `LoginLock` in the player’s presence so later heartbeats can',
				'verify they still own the session. Updates the live presence row if there is one,',
				'otherwise seeds a lobby presence (no room) carrying the lock. Empty ack.',
			].join(' '),
			requestBody: form(LoginLockRequest, 'The session LoginLock GUID'),
			responses: { 200: EMPTY_OK },
		}),
		async (c) => {
			const id = await authedId(c)
			if (id !== null) {
				const loginLock = await readLoginLock(c)
				if (loginLock !== undefined) {
					const presence = await getPresence<RoomInstance>(c.env.DB, id)
					if (presence) {
						presence.loginLock = loginLock
						await setPresence(c.env.DB, presence)
					} else {
						// No live presence yet — seed a lobby row (roomInstance null) holding the
						// lock, so it survives to the first matchmake (enterRoom carries it forward).
						const account = await getAccount(c.env.DB, id)
						await setPresence(c.env.DB, {
							accountId: id,
							roomInstance: null,
							statusVisibility: 0,
							deviceClass: account?.deviceClass ?? 0,
							vrMovementMode: 1,
							platform: account?.platform ?? 0,
							appVersion: (await callerVersion(c)) ?? GAME_VERSION,
							loginLock,
						})
					}
				}
			}
			return c.body(null, 200)
		}
	)
	.post(
		'/player/exclusivelogin',
		describeRoute({
			tags: ['Presence'],
			summary: 'Exclusive-login ack (no-op)',
			description: [
				'Player exclusive login. Carries the session `LoginLock` (as every presence',
				'lifecycle call does) but is currently a no-op ack. @todo implement login locking.',
			].join(' '),
			requestBody: form(LoginLockRequest, 'The session LoginLock GUID'),
			responses: { 200: json(ExclusiveLoginResponse, 'errorCode 0') },
		}),
		(c) => c.json({ errorCode: 0 })
	)

	// The client asks whether its `LoginLock` still holds the session. Nothing enforces the
	// lock yet (see exclusivelogin), so every lock verifies: a bare 200, no body.
	.post(
		'/player/verifylock',
		describeRoute({
			tags: ['Presence'],
			summary: 'Verify the session login lock (no-op)',
			description: [
				'Asks whether the session `LoginLock` is still the live one. Login locking is not',
				'enforced, so this always acks. Empty ack — there is no response shape.',
			].join(' '),
			requestBody: form(LoginLockRequest, 'The session LoginLock GUID'),
			responses: { 200: EMPTY_OK },
		}),
		(c) => c.body(null, 200)
	)

	// Logout clears the player's presence so they read offline immediately and the
	// instance they were in frees up (rather than waiting out the presence TTL).
	//
	// EXCEPTION: the account-creation bootstrap. The client fires a spurious
	// `player/logout` right after a new player is seeded into Orientation (the auth
	// worker writes that presence with instance id -2). Clearing presence there wipes
	// the seed and bounces the new player to the dorm — so a logout that still points
	// at Orientation is left as a no-op ack. An unauthenticated logout is also a no-op
	// (no player to clear). @kludge probably a better solution for this.
	.post(
		'/player/logout',
		describeRoute({
			tags: ['Presence'],
			summary: 'Clear presence on logout',
			description: [
				'Clears the player’s presence so they read offline immediately and the instance',
				'they were in frees up. Carries the session `LoginLock` (as every presence',
				'lifecycle call does). EXCEPTION: a logout whose presence still points at the',
				'Orientation seed (instance -2) is left as a no-op, so the account-creation',
				'bootstrap isn’t wiped. An unauthenticated logout is also a no-op.',
			].join(' '),
			requestBody: form(LoginLockRequest, 'The session LoginLock GUID'),
			responses: { 200: EMPTY_OK },
		}),
		async (c) => {
			const id = await authedId(c)
			if (id !== null) {
				const presence = await getPresence<RoomInstance>(c.env.DB, id)
				const instanceId = presence?.roomInstance?.roomInstanceId
				if (presence && instanceId !== ORIENTATION_INSTANCE_ID) {
					await deletePresence(c.env.DB, id)
					// The instance they were in lost a player — recompute its fullness so a
					// full room frees up. No-op for the synthetic dorm/orientation instances.
					if (instanceId != null) await refreshInstanceFullness(c.env.DB, instanceId)
					// Their presence changed — tell online friends they went offline. Presence
					// is already cleared, so notifyFriendsPresence reads null and sends the
					// offline snapshot (roomInstance null, isOnline false).
					await notifyFriendsPresence(c.env, id)
				}
			}
			return c.body(null, 200)
		}
	)

	// Photon disconnect notification (form body `PlayerId`/`RoomInstanceId`) — posted when
	// Photon sees a player drop a room instance. We don't act on it yet (presence is cleared
	// by logout and otherwise expires on its TTL), but the fields are parsed and logged so
	// the hook is in place for a future background reconciliation check.
	.post(
		'/player/notifydisconnect',
		describeRoute({
			tags: ['Presence'],
			summary: 'Photon disconnect notification',
			description: [
				'Posted by Photon when it sees a player drop a room instance (form body',
				'`PlayerId`/`RoomInstanceId`). Currently just logged and acked — presence is cleared',
				'by logout and otherwise expires on its TTL — but the hook is here for a future check.',
			].join(' '),
			requestBody: form(
				NotifyDisconnectRequest,
				'The disconnecting player and the instance they left'
			),
			responses: { 200: EMPTY_OK },
		}),
		async (c) => {
			const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
			const parseId = (v: unknown): number | null => {
				const n = typeof v === 'string' ? Number.parseInt(v, 10) : NaN
				return Number.isNaN(n) ? null : n
			}
			logger.info('player disconnect notification', {
				playerId: parseId(body.PlayerId),
				roomInstanceId: parseId(body.RoomInstanceId),
			})
			return c.body(null, 200)
		}
	)

	// Which room instance a player is in, as a bare number (`/tachyon?id=123`). The whole
	// presence blob is what `/player` serves; this answers the one field out of it, for a
	// caller that only needs to know where someone is.
	//
	// UNGATED, unlike the rest of this worker's presence surface: it takes the player id from
	// the query rather than from a token, so anyone can ask about anyone. What it discloses
	// is an instance id and nothing else — no room, no name, no status — and `/player` is
	// already ungated on the same rows.
	//
	// 0 for "not in an instance": the body is a number, so absence has to be one too, and a
	// real instance id is never 0 (the `room_instance` table is AUTOINCREMENT from 1). The
	// synthetic negatives ARE real answers and pass through — -2 is the Orientation seed.
	.get(
		'/tachyon',
		describeRoute({
			tags: ['Presence'],
			summary: 'The room instance a player is in',
			description: [
				'The `roomInstanceId` from a player’s live presence (`?id=123`), as a BARE NUMBER —',
				'the whole body is the id, not an object around it. The single field out of what',
				'`/player` serves whole.',
				'',
				'0 means not in an instance: no live presence, an expired row, or no usable `id`. A',
				'real instance id is never 0, so the sentinel can’t collide with one. Synthetic ids',
				'pass through as they stand — -2 is the Orientation presence the `auth` worker seeds',
				'a brand-new player with.',
				'',
				'Ungated: the player is named by the query rather than by a token, so anyone may ask',
				'about anyone. It discloses an instance id and nothing else.',
			].join(' '),
			parameters: [
				{
					name: 'id',
					in: 'query',
					required: false,
					description: 'The account to look up. Absent or unparseable answers 0',
					schema: { type: 'integer' },
				},
			],
			responses: { 200: json(InstanceIdResponse, 'The instance id, or 0') },
		}),
		async (c) => {
			const playerId = Number.parseInt(c.req.query('id') ?? '', 10)
			if (!Number.isInteger(playerId)) return c.json(NO_INSTANCE)

			const presence = await getPresence<RoomInstance>(c.env.DB, playerId)
			return c.json(presence?.roomInstance?.roomInstanceId ?? NO_INSTANCE)
		}
	)

	// What Tachyon needs to know about an instance to run a 2026 broadcast in it: the event
	// it belongs to, and whether `account` may broadcast that event. Asked when a player joins
	// (so the room server knows which instances are siblings, and whether to clear a stale
	// broadcast of theirs) and again on `RR_StartBroadcast`, which carries no body: this
	// answer is the only authorization a broadcast gets.
	//
	// Ungated, like `/tachyon`: it discloses an instance's event id and a yes/no.
	.get(
		'/tachyon/event',
		describeRoute({
			tags: ['Presence'],
			summary: 'The event a room instance belongs to, for Tachyon',
			description: [
				'`?instance=<roomInstanceId>&account=<accountId>` → `{ eventId, canBroadcast }`.',
				'`eventId` is the player event the instance was matchmade for, 0 for none.',
				'`canBroadcast` is true when `account` created that event, it is multi-instance, and',
				'it has not ended (five minutes of grace). There is no start bound: matchmaking lets',
				'people in early, and the client offers Start Broadcasting whenever the creator stands',
				'in one of the event’s instances. Unparseable parameters answer',
				'`{ eventId: 0, canBroadcast: false }`. Ungated: it discloses an instance’s event id',
				'and nothing more.',
			].join(' '),
			parameters: [
				{
					name: 'instance',
					in: 'query',
					required: true,
					description: 'The room instance',
					schema: { type: 'integer' },
				},
				{
					name: 'account',
					in: 'query',
					required: false,
					description: 'The account that would broadcast',
					schema: { type: 'integer' },
				},
			],
			responses: {
				200: json(TachyonEventResponse, 'The event, and whether the account may broadcast it'),
			},
		}),
		async (c) => {
			const instanceId = Number.parseInt(c.req.query('instance') ?? '', 10)
			const accountId = Number.parseInt(c.req.query('account') ?? '', 10)
			const eventId = await instanceEventId(c.env.DB, instanceId)
			const event = eventId === 0 ? null : await getEventById(c.env.DB, eventId)
			if (event === null) return c.json({ eventId: 0, canBroadcast: false })
			return c.json({
				eventId,
				canBroadcast: Number.isInteger(accountId) && canBroadcastEvent(event, accountId),
			})
		}
	)

	// Tachyon reporting a broadcast it STARTED or STOPPED (2026). This, not the client's own
	// `POST /api/playerevents/v1/broadcast`, is what makes an event broadcasting: the
	// organizer's client posts that route on every spawn, broadcasting or not, while the room
	// server only reports a broadcast it is really relaying. Records it in `event_broadcast`
	// (every event read carries it as `BroadcastingRoomInstanceId`) and pushes
	// `PlayerEventUpdated` to everyone Going and everyone in one of the event's instances, so
	// open event pages flip their broadcast buttons at once.
	//
	// Authenticated with the BROADCASTER's own token, which Tachyon keeps from the connection
	// handshake, so a report can only be about the caller's own broadcast: starting needs what
	// `/tachyon/event` grants, stopping only needs to be the broadcaster on record.
	.post(
		'/tachyon/broadcast',
		describeRoute({
			tags: ['Presence'],
			summary: 'Tachyon reports a broadcast started or stopped',
			description: [
				'JSON `{ instance, active, joined? }`, sent by Tachyon with the broadcaster’s own',
				'bearer token when it starts (`active: true`) or stops a broadcast. A start records',
				'the instance as the event’s broadcast if the caller may broadcast it (creator of a',
				'multi-instance event that has not ended); a stop clears it if the caller is the',
				'broadcaster on record for that instance, or for any instance with `joined: true`',
				'(the reset Tachyon sends when the creator joins an instance). A change pushes',
				'`PlayerEventUpdated` to everyone Going and everyone in one of the event’s',
				'instances. Answers `{ eventId, broadcasting }`; `eventId` is 0 when the instance',
				'belongs to no event.',
			].join(' '),
			security: AUTHED,
			requestBody: jsonBody(TachyonBroadcastRequest, 'The instance and what happened'),
			responses: {
				200: json(TachyonBroadcastResponse, 'The event and whether it now broadcasts from there'),
				400: { description: 'No usable `instance` or `active` (empty body)' },
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return c.body(null, 401)
			const body = (await c.req.json().catch(() => null)) as {
				instance?: unknown
				active?: unknown
				joined?: unknown
			} | null
			const instanceId = Number(body?.instance)
			if (!Number.isInteger(instanceId) || typeof body?.active !== 'boolean') {
				return c.body(null, 400)
			}
			const active = body.active
			const eventId = await instanceEventId(c.env.DB, instanceId)
			const event = eventId === 0 ? null : await getEventById(c.env.DB, eventId)
			if (event === null) return c.json({ eventId: 0, broadcasting: false })

			let changed: boolean
			if (active) {
				if (!canBroadcastEvent(event, id)) {
					logger.info('tachyon broadcast refused', { eventId, instanceId, accountId: id })
					return c.json({ eventId, broadcasting: false })
				}
				changed = event.BroadcastingRoomInstanceId !== instanceId
				await startEventBroadcast(c.env.DB, eventId, instanceId, id)
			} else {
				changed = await stopEventBroadcast(
					c.env.DB,
					eventId,
					id,
					body.joined === true ? undefined : instanceId
				)
			}
			if (changed) {
				logger.info('tachyon broadcast', { eventId, instanceId, accountId: id, active })
				await notifyEventBroadcast(c.env, eventId)
			}
			return c.json({ eventId, broadcasting: active })
		}
	)

	// The busiest clubhouses right now — a bare array of `{ RoomId, ClubId, PlayerCount }`,
	// which is why it lives here rather than in `clubs`: the answer is live presence, and
	// presence is this worker's. Active means someone is THERE, so an empty clubhouse is
	// absent rather than listed at zero and a quiet server answers `[]`.
	//
	// Ungated, like `/tachyon`: nothing in it is per-caller, and it names only public clubs
	// and how busy they are.
	.get(
		'/clubhousesearch/mostactivenow',
		describeRoute({
			tags: ['Presence'],
			summary: 'The busiest clubhouses right now',
			description: [
				'One row per clubhouse with players in it this second, busiest first — a bare array',
				'of `{ RoomId, ClubId, PlayerCount }`.',
				'',
				'Live presence FILTERS here rather than merely ranking: a club whose clubhouse is',
				'empty is absent rather than listed with a `PlayerCount` of 0, and a club with no',
				'clubhouse can never appear at all, so this is `[]` when nobody is anywhere. Public,',
				'non-subscription clubs only — the same eligibility `clubs` `/club/search` applies,',
				`since this is a search too. Ties break on ClubId, and at most ${MOST_ACTIVE_CLUBHOUSE_LIMIT} rows`,
				'come back: it fills a carousel, not a directory.',
				'',
				'Ungated — nothing in the answer is per-caller.',
			].join(' '),
			responses: { 200: json(ActiveClubhouseDto.array(), 'The busiest clubhouses, or []') },
		}),
		async (c) => c.json(await getMostActiveClubhouses(c.env.DB))
	)

	.get('/player', describeRoute(batchPlayerRouteSpec('query')), batchPlayers)
	// The 2023 client asks about its whole friends list at once and posts the ids in a
	// form-urlencoded body rather than hanging a few hundred of them off the URL. Same
	// lookup as the GET, which stays for callers that prefer a query string.
	.post('/player', describeRoute(batchPlayerRouteSpec('body')), batchPlayers)

	.post(
		'/player/heartbeat',
		describeRoute({
			tags: ['Presence'],
			summary: 'Presence heartbeat',
			description: [
				'Returns the player’s current presence payload without mutating any stored fields —',
				'the only side effect is refreshing the row’s TTL, and even that only when the TTL',
				'is close to lapsing so a still player isn’t written on every beat. The posted',
				'`LoginLock` is verified against the one recorded at login: a heartbeat carrying a',
				'different lock is a superseded session and gets an empty body. With no stored',
				'presence the player isn’t in a room yet (roomInstance null, isOnline false).',
			].join(' '),
			security: AUTHED,
			requestBody: form(LoginLockRequest, 'The session LoginLock GUID (verified, not stored)'),
			responses: {
				200: json(PlayerDto, 'The player’s current presence payload'),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			// The body is either a JSON status blob (no longer read — presence is returned
			// verbatim) or a form carrying the session `LoginLock`. We only read the
			// LoginLock, to verify this beat still owns the session; a JSON body simply
			// yields no lock (parseBody fails and is swallowed).
			const postedLock = await readLoginLock(c)

			// The build this session is on, off its own token (see callerVersion). The
			// heartbeat is where a version change shows up first: a player who quit and
			// relaunched on a new build heartbeats with a new token against the presence row
			// the old session left behind.
			const version = await callerVersion(c)

			// Return the player's stored presence (set at login/matchmake), mirroring the
			// reference server's HeartbeatDB.GetPlayerHeartbeat. No presence → the player
			// isn't in a room yet, so roomInstance=null / isOnline=false.
			const presence = await getPresence<RoomInstance>(c.env.DB, id)
			if (presence) {
				// A heartbeat whose LoginLock disagrees with the one recorded at login belongs
				// to a superseded session — return nothing so that stale client stops acting as
				// the live one. (No posted lock, or none recorded yet, skips the check.)
				if (
					postedLock !== undefined &&
					presence.loginLock !== undefined &&
					presence.loginLock !== postedLock
				) {
					return c.body(null, 200)
				}

				// Adopt the token's build when it differs from what the row holds, so the
				// version friends see follows the player onto their new build rather than
				// waiting for a re-matchmake.
				const versionChanged = version !== null && presence.appVersion !== version
				if (versionChanged) presence.appVersion = version

				// Otherwise the heartbeat's only side effect is refreshing the TTL, and only
				// once it's within PRESENCE_REFRESH_THRESHOLD (s) of lapsing — a still player is
				// refreshed periodically rather than re-written on every beat. `expiresAt` is
				// epoch seconds.
				const nowSeconds = Math.floor(Date.now() / 1000)
				if (versionChanged || presence.expiresAt - nowSeconds <= PRESENCE_REFRESH_THRESHOLD) {
					await setPresence(c.env.DB, presence)
				}
			}

			return c.json(playerPayload(id, presence, version))
		}
	)

	.put(
		'/player/statusvisibility',
		describeRoute({
			tags: ['Presence'],
			summary: 'Set status visibility',
			description: [
				'Updates the stored presence’s status visibility. No-op when the player has no live',
				'presence or an unauthenticated/invalid token — always acks 200.',
			].join(' '),
			requestBody: form(StatusVisibilityRequest, 'The statusVisibility value'),
			responses: { 200: EMPTY_OK },
		}),
		async (c) => {
			const id = await authedId(c)
			if (id !== null) {
				const sv = await readPostedInt(c, 'statusVisibility')
				const presence = await getPresence<RoomInstance>(c.env.DB, id)
				if (presence && Number.isInteger(sv) && sv >= 0 && sv <= 3) {
					presence.statusVisibility = sv
					await setPresence(c.env.DB, presence)
					// The settings menu reads the cached own-player presence. A heartbeat
					// response alone does not refresh it; publish the native hub update.
					try {
						await c.env.RECFLARE_NOTIFICATIONS_HUB.getByName(HUB_INSTANCE).notifyPlayersEphemeral(
							[id],
							NotificationType.SubscriptionUpdatePresence,
							playerPayload(id, presence)
						)
					} catch (error) {
						logger.error('failed to push own visibility update', {
							playerId: id,
							error: String(error),
						})
					}
					await notifyFriendsPresence(c.env, id)
				}
			}
			return c.body(null, 200)
		}
	)

	// The player's VR locomotion mode. It is PRESENCE state, not a `playersettings` key:
	// every presence payload already carries `vrMovementMode` (the reference keeps it on
	// its player-state row beside `statusVisibility`), and matchmaking reads it to refuse a
	// room whose owner doesn't support the mode (result 32). The 2026 client posts it here
	// when the player changes locomotion: `vrMovementMode=1` is walk, 0 teleport. Friends aren't told — the
	// field is blanked to 0 in the presence frame they get anyway.
	.put(
		'/player/vrmovementmode',
		describeRoute({
			tags: ['Presence'],
			summary: 'Set VR movement mode',
			description: [
				'Updates the stored presence’s `vrMovementMode`, which the heartbeat and the',
				'`/player` lookups then echo. No-op when the player has no live presence, the value',
				'isn’t a non-negative integer, or the token is missing/invalid — always acks 200.',
			].join(' '),
			requestBody: form(VrMovementModeRequest, 'The vrMovementMode value'),
			responses: { 200: EMPTY_OK },
		}),
		async (c) => {
			const id = await authedId(c)
			if (id !== null) {
				const mode = await readPostedInt(c, 'vrMovementMode')
				const presence = await getPresence<RoomInstance>(c.env.DB, id)
				if (presence && Number.isInteger(mode) && mode >= 0 && presence.vrMovementMode !== mode) {
					presence.vrMovementMode = mode
					await setPresence(c.env.DB, presence)
					// Refresh the client's cached own-player presence, as statusvisibility does.
					try {
						await c.env.RECFLARE_NOTIFICATIONS_HUB.getByName(HUB_INSTANCE).notifyPlayersEphemeral(
							[id],
							NotificationType.SubscriptionUpdatePresence,
							playerPayload(id, presence)
						)
					} catch (error) {
						logger.error('failed to push own movement mode update', {
							playerId: id,
							error: String(error),
						})
					}
				}
			}
			return c.body(null, 200)
		}
	)

	// The song a player is listening to in the patched client's music player. The client
	// puts it on each new song (or seek) and deletes it on pause, stop, or when the player
	// turns sharing off. It rides on presence, so friends read it from the presence payload
	// (`nowPlaying`). Never shown to non-friends.
	.put(
		'/player/nowplaying',
		describeRoute({
			tags: ['Presence'],
			summary: 'Share the song you are listening to',
			description: [
				'Stores the caller’s current song on their presence, where friends see it as',
				'`nowPlaying`. `position` and `duration` are in seconds. The title is length-limited,',
				'stripped of markup and profanity-masked. It lapses shortly after the song would have',
				'ended. No-op when the caller has no live presence.',
			].join(' '),
			security: AUTHED,
			requestBody: jsonBody(NowPlayingRequest, 'The song'),
			responses: {
				200: EMPTY_OK,
				400: { description: 'Missing title, or times out of range' },
				401: UNAUTHORIZED_RESPONSE,
				429: { description: 'Too many updates' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)
			const body = NowPlayingRequest.safeParse(await c.req.json().catch(() => null))
			if (!body.success) return c.body(null, 400)
			const title = songTitle(body.data.title)
			const duration = Math.floor(body.data.duration)
			const position = Math.floor(body.data.position)
			if (!title || duration < 1 || duration > MAX_SONG_SECONDS || position < 0) {
				return c.body(null, 400)
			}
			const limit = await takeRateLimit(c.env.DB, `nowplaying:${id}`, NOW_PLAYING_PER_MINUTE, 60)
			if (!limit.allowed) {
				c.header('Retry-After', String(limit.retryAfter))
				return c.body(null, 429)
			}
			await setNowPlaying(c.env.DB, id, {
				title,
				duration,
				position: Math.min(position, duration),
			})
			return c.body(null, 200)
		}
	)
	.delete(
		'/player/nowplaying',
		describeRoute({
			tags: ['Presence'],
			summary: 'Stop sharing your song',
			security: AUTHED,
			responses: { 200: EMPTY_OK, 401: UNAUTHORIZED_RESPONSE },
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)
			await clearNowPlaying(c.env.DB, id)
			return c.body(null, 200)
		}
	)
	// The patched client's in-game Browser (see web-screens-db.ts for the rules). Registering is
	// for listed developers; anyone in the screen's room may ask what it shows. Both lists are
	// re-read every time, so removing a developer or a site takes effect within seconds.
	.post(
		'/webscreen',
		describeRoute({
			tags: ['Web screens'],
			summary: 'Register an in-game Browser',
			description: [
				'Records a web page for the room the caller is in and answers the id to store on the',
				'screen. The caller must hold the developer role and be on the Browser account list',
				'(a refusal is flagged), and the page must be on the Browser site list.',
			].join(' '),
			security: AUTHED,
			responses: {
				200: { description: '`{ id, url, sites }`' },
				400: { description: 'Not a public web address' },
				401: UNAUTHORIZED_RESPONSE,
				403: { description: 'Not allowed to make Browsers, or the site is not listed' },
				409: { description: 'The caller is not in a room' },
				429: { description: 'Too many requests' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)
			const limit = await takeRateLimit(c.env.DB, `webscreen:${id}`, WEB_SCREENS_PER_MINUTE, 60)
			if (!limit.allowed) {
				c.header('Retry-After', String(limit.retryAfter))
				return c.body(null, 429)
			}
			const body: { url?: unknown } = await c.req.json().catch(() => ({}))
			const written = typeof body.url === 'string' ? body.url : ''
			if (!(await mayMakeWebScreens(c.env.DB, id))) {
				await addWebScreenFlag(c.env.DB, { accountId: id, reason: 'not_allowed', url: written })
				logger.warn('refused a Browser from an account that may not make them', { accountId: id })
				return c.json({ error: 'not_allowed' }, 403)
			}
			const url = normalizeWebUrl(written)
			if (url === null) return c.json({ error: 'bad_address' }, 400)
			const sites = await listWebSites(c.env.DB)
			if (!webSiteAllows(sites, url)) return c.json({ error: 'site_not_listed' }, 403)
			const presence = await getPresence<{ roomId?: number }>(c.env.DB, id)
			const roomId = presence?.roomInstance?.roomId
			if (!roomId) return c.json({ error: 'not_in_room' }, 409)
			const screen = await createWebScreen(c.env.DB, { url, accountId: id, roomId })
			return c.json({ id: screen.screenId, url: screen.url, sites })
		}
	)
	.get(
		'/webscreen/:id',
		describeRoute({
			tags: ['Web screens'],
			summary: 'What an in-game Browser shows',
			description: [
				'The page of a registered screen and the site list the client must keep it to. 404 for',
				'an unknown screen, one whose maker may no longer make Browsers, one whose site was',
				'removed, or a caller who is not in the screen’s room.',
			].join(' '),
			security: AUTHED,
			responses: {
				200: { description: '`{ url, sites }`' },
				401: UNAUTHORIZED_RESPONSE,
				404: { description: 'Nothing to show' },
				429: { description: 'Too many requests' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)
			const limit = await takeRateLimit(c.env.DB, `webscreen-view:${id}`, WEB_VIEWS_PER_MINUTE, 60)
			if (!limit.allowed) {
				c.header('Retry-After', String(limit.retryAfter))
				return c.body(null, 429)
			}
			const screen = await getWebScreen(c.env.DB, c.req.param('id'))
			if (!screen || !(await mayMakeWebScreens(c.env.DB, screen.accountId))) {
				return c.body(null, 404)
			}
			const sites = await listWebSites(c.env.DB)
			if (!webSiteAllows(sites, screen.url)) return c.body(null, 404)
			const presence = await getPresence<{ roomId?: number }>(c.env.DB, id)
			if (presence?.roomInstance?.roomId !== screen.roomId) return c.body(null, 404)
			return c.json({ url: screen.url, sites })
		}
	)

	// The caller's "avoid juniors" preference. It's asked of this worker because it's a
	// matchmaking question, but it isn't matchmaking state: the setting is written by the
	// client through the `playersettings` worker, so this reads that worker's KV map
	// directly (read-only) rather than keeping a second copy of the same toggle here.
	.get(
		'/player/avoidjuniors',
		describeRoute({
			tags: ['Player settings'],
			summary: 'The player’s “avoid juniors” preference',
			description: [
				'Whether the authenticated player asked to be kept away from junior accounts, read',
				'from their settings map in the `playersettings` KV. The body is a bare JSON boolean',
				'(`true`/`false`), not an envelope. A player who never set it reads `false`.',
			].join(' '),
			security: AUTHED,
			responses: {
				200: json(AvoidJuniorsResponse, 'The preference; `false` when never set'),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			return c.json(await readAvoidJuniors(c.env, id))
		}
	)

	// Set the preference. Answers the RESULTING value rather than an empty ack, the way the
	// GET does — the client has just changed a toggle it renders, and a body it can read
	// back can't disagree with what was stored.
	.put(
		'/player/avoidjuniors',
		describeRoute({
			tags: ['Player settings'],
			summary: 'Set the player’s “avoid juniors” preference',
			description: [
				'Stores the posted preference in the authenticated player’s settings map (the',
				'`playersettings` KV) and answers the resulting value as a bare JSON boolean. The',
				'write merges, so the player’s other settings are left alone. A body with no readable',
				'`avoidJuniors` value leaves the setting as it was and answers the stored value — a',
				'no-op 200, not a 400.',
			].join(' '),
			security: AUTHED,
			requestBody: form(AvoidJuniorsRequest, 'The preference to store'),
			responses: {
				200: json(AvoidJuniorsResponse, 'The preference now stored'),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const posted = await readAvoidJuniorsBody(c)
			if (posted === undefined) return c.json(await readAvoidJuniors(c.env, id))

			await writeAvoidJuniors(c.env, id, posted)
			return c.json(posted)
		}
	)

	// ---- Room navigation -----------------------------------------------------
	// Each matchmake persists the resulting instance as the player's presence so the
	// heartbeat can replay it (keeping client presence in sync).
	//
	// Every route here answers through `matchmakeResult`, which stamps the response with
	// the `result` code and echoes back the request's `CorrelationId` — the client won't
	// accept a session it can't correlate to the attempt it made.
	//
	// Matchmake into a club's clubhouse (`/matchmake/club/{clubId}`). Registered before
	// the single-segment `/matchmake/:room` route so `club` isn't read as a room name.
	// Members only: the clubhouse is the club's private space, so a non-member (or
	// someone with a pending request, or banned) is refused rather than let in.
	.post(
		'/matchmake/club/:clubId{[0-9]+}',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into a club’s clubhouse',
			description: [
				'Looks the club up, checks the caller is a member of it, and places them into an',
				'instance of its clubhouse room. Returns errorCode 20 with a null instance when the',
				'club is unknown, has no clubhouse set, or the caller isn’t a member — and errorCode',
				'55 when they are banned from the clubhouse room.',
			].join(' '),
			security: AUTHED,
			requestBody: form(JoinModeRequest, 'Optional JoinMode'),
			parameters: [
				{
					name: 'clubId',
					in: 'path',
					required: true,
					description: 'Club id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeResponse,
					'The clubhouse instance (or a null instance with errorCode 20 / 55 when it can’t be entered)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const clubId = Number.parseInt(c.req.param('clubId'), 10)
			const club = await getClubSummary(c.env.DB, clubId)
			// One response for "no such club", "no clubhouse", and "not a member": the
			// client only needs "you're not going there", and a distinct code for the last
			// case would tell a non-member which clubs exist and have a clubhouse.
			if (!club?.clubhouseRoomId) return matchmakeResult(c, NO_SUCH_ROOM, null)
			if (!(await isClubMember(c.env.DB, clubId, id))) {
				return matchmakeResult(c, NO_SUCH_ROOM, null)
			}

			const joinMode = await readJoinMode(c)
			const { instance, errorCode } = await resolveRoomInstance(
				c,
				String(club.clubhouseRoomId),
				joinMode === 2,
				id,
				undefined,
				false,
				0,
				// An unpublished clubhouse is open to the club only if someone who runs the
				// club also has standing on the room (see resolveRoomInstance).
				async () =>
					(await getClubMembers(c.env.DB, clubId, undefined, undefined))
						.filter((m) => m.MembershipType >= ClubMembershipType.Coowner)
						.map((m) => m.AccountId)
			)
			if (!instance) return matchmakeResult(c, errorCode, null)
			await enterRoom(c, id, instance)
			return matchmakeResult(c, 0, instance)
		}
	)

	// Matchmake into a player event (`/matchmake/event/{playerEventId}`) — the "join" on
	// an event. The event names the room (and optionally the subroom) to enter, so this
	// is a room matchmake behind an access check on the EVENT.
	.post(
		'/matchmake/event/:eventId{[0-9]+}',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into a player event',
			description: [
				'Places the caller into an instance of the event’s room — its subroom too, when the',
				'event pins one. Who may join: anyone, if the event is Public (1) or Unlisted (2),',
				'since unlisted only keeps an event out of the listings rather than closing it; and',
				'otherwise only the event’s creator or a player who has been invited to it (any',
				'`event_attendee` row, whatever their answer — being able to decline and change your',
				'mind is the point). Everyone else gets errorCode 35 (EventIsPrivate) with a null',
				'instance; an unknown event is the opaque errorCode 20, and 55 when the caller is',
				'banned from the room the event runs in.',
				'',
				'The event’s start and end times are NOT enforced — the reference has codes for',
				'both (4 EventNotStarted, 5 EventAlreadyFinished) but nothing here has been observed',
				'sending them, and locking a creator out of their own room before the hour would be',
				'worse than letting people in early.',
			].join(' '),
			security: AUTHED,
			requestBody: form(MatchmakeRoomRequest, 'Optional JoinMode and AdditionalPlayerIds'),
			parameters: [
				{
					name: 'eventId',
					in: 'path',
					required: true,
					description: 'Player event id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeResponse,
					'The event’s instance (or a null instance with errorCode 20 / 35 / 55)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const eventId = Number.parseInt(c.req.param('eventId'), 10)
			const event = await getEventById(c.env.DB, eventId)
			// Opaque, like the club path: an unknown event and one the caller can't see
			// shouldn't be distinguishable by probing ids.
			if (event === null) return matchmakeResult(c, NO_SUCH_ROOM, null)

			const open =
				event.Accessibility === Accessibility.Public ||
				event.Accessibility === Accessibility.Unlisted
			// An `event_attendee` row is the invite: bulkInvite writes one, and so does
			// responding, so anyone who was invited or answered passes. The creator is checked
			// separately so an event whose creator deleted their own response still lets them in.
			if (
				!open &&
				event.CreatorPlayerId !== id &&
				(await getEventResponse(c.env.DB, eventId, id)) === null
			) {
				logger.info('matchmake refused: not invited to private event', { eventId, id })
				return matchmakeResult(c, EVENT_IS_PRIVATE, null)
			}

			const { joinMode, additionalPlayerIds, autoFollow, keepWithParty } =
				await readMatchmakeBody(c)
			// The event id scopes the session: the caller joins an instance already stamped
			// with this event, or opens one that is — never the room's ordinary instances.
			const { instance, errorCode } = await resolveRoomInstance(
				c,
				String(event.RoomId),
				joinMode === 2,
				id,
				event.SubRoomId ?? undefined,
				false,
				eventId,
				// An event in an unpublished room is open to its guests only if the event's
				// creator has standing on that room (see resolveRoomInstance).
				async () => [event.CreatorPlayerId],
				keepWithParty
			)
			if (!instance) return matchmakeResult(c, errorCode, null)
			await enterRoom(c, id, instance)
			if (!autoFollow) await inviteParty(c, id, additionalPlayerIds, instance)
			return matchmakeResult(c, 0, instance)
		}
	)

	// Follow a friend into the room they're in (`/matchmake/player/{playerId}`). Friends
	// ONLY — the caller must be a mutual friend of the target, or it's refused; otherwise
	// anyone could read a player's presence and warp to them. Reads the friend's current
	// instance from their stored presence and places the caller into that same instance
	// (the real, un-redacted Photon coordinates — the caller is authorized to join).
	// Registered before the single-segment `/matchmake/:room` route so `player` isn't read
	// as a room name. Returns errorCode 20 with a null instance when the target isn't a
	// friend or isn't currently in a room.
	.post(
		'/matchmake/player/:playerId{[0-9]+}',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Follow a friend into their room',
			description: [
				'Places the caller into the room instance the target player is currently in, read',
				'from the target’s stored presence. FRIENDS ONLY: the caller must be a mutual friend',
				'of the target (otherwise anyone could read a player’s presence and warp to them).',
				'Returns errorCode 20 with a null instance when the target isn’t a friend, is the',
				'caller themselves, or isn’t currently in a room, and errorCode 55 when the caller is',
				'banned from the room the friend is in — this path hands out join coordinates without',
				'going through the room resolver, so it carries its own ban check.',
			].join(' '),
			security: AUTHED,
			requestBody: form(CorrelationIdRequest, 'The attempt’s CorrelationId'),
			parameters: [
				{
					name: 'playerId',
					in: 'path',
					required: true,
					description: 'The friend to follow (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeResponse,
					'The friend’s instance (or a null instance with errorCode 20 / 55 when it can’t be joined)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const targetId = Number.parseInt(c.req.param('playerId'), 10)
			// Friends only, and never yourself — otherwise refuse without leaking whether the
			// target is even online (same opaque NoSuchRoom the club path uses).
			if (targetId === id || !(await areFriends(c.env.DB, id, targetId))) {
				return matchmakeResult(c, NO_SUCH_ROOM, null)
			}

			// The instance the friend is currently in, straight off their presence row.
			const targetPresence = await getPresence<RoomInstance>(c.env.DB, targetId)
			const instance = targetPresence?.roomInstance ?? null
			if (!instance) return matchmakeResult(c, NO_SUCH_ROOM, null)

			// This path hands out a Photon room id without going through
			// resolveRoomInstance, so the room's bans have to be checked here too —
			// otherwise following a friend in is a way around a ban.
			if (await isPlayerBannedFromRoom(c.env.DB, instance.roomId, id)) {
				logger.info('follow refused: player banned from room', { roomId: instance.roomId, id })
				return matchmakeResult(c, BANNED_FROM_ROOM, null)
			}

			// Nor through the room's accessibility gate: friendship is not a key to a room its
			// owner hasn't published, so the friend must be someone that room admits on their
			// own account (canEnterRoom). The same opaque refusal as "not in a room" — a
			// distinct code would tell the caller where their friend is. An instance naming no
			// stored room (a dorm's synthetic one) has nothing to gate on.
			const followedRoom = await getRoomById(c.env.DB, instance.roomId)
			if (followedRoom && !(await canEnterRoom(c.env.DB, followedRoom, id))) {
				logger.info('follow refused: friend is in an unpublished room', {
					roomId: instance.roomId,
					targetId,
					id,
				})
				return matchmakeResult(c, NO_SUCH_ROOM, null)
			}

			// Nor does it go through the build scoping the room matchmakes get by
			// construction, so a player on another build could otherwise follow their way
			// into a session that can't render them. Compared against the FRIEND's presence
			// rather than the instance's stamp: they're the person actually standing in
			// there, their row is already read, and the two agree anyway (every matchmake
			// writes the build it placed them under).
			const followed = crossBuildRefusal(
				await callerGameVersion(c),
				targetPresence?.appVersion ?? GAME_VERSION
			)
			if (followed !== null) {
				logger.info('follow refused: friend is on another client build', {
					roomInstanceId: instance.roomInstanceId,
					targetId,
					id,
				})
				return matchmakeResult(c, followed, null)
			}

			// Join that same instance (same id + Photon room) and store it as the caller's
			// presence, so the heartbeat replays it and their own friend fan-out fires.
			await enterRoom(c, id, instance)
			return matchmakeResult(c, 0, instance)
		}
	)

	// The newer client's join-by-player (`/matchmake/v2/player/{playerId}`). Same move as
	// the v1 follow above — land in the instance the target is standing in — and the newer
	// client sends it for two different buttons, so it admits the caller two ways:
	//
	// - An INVITE: the caller holds a standing `room_invite` row FROM the target (the newer
	//   client's invite frame doesn't always carry a redeemable `InviteId` — the party
	//   fan-out sends 0 — so it redeems by player instead of by row id, and this is that
	//   path). Everything the target sent stays checkable: the newest row is enough, since
	//   any live row is authorization. The row is consumed on a successful join: an invite
	//   authorizes one entry, and since this path follows the target's LIVE presence rather
	//   than the room the invite named, keeping it would leave a standing key into whatever
	//   instance they're in later.
	// - A FRIEND in a PUBLIC instance: "Join" on a friend's profile or the friends list,
	//   which sends no invite at all. Gated on mutual friendship like the v1 follow, and —
	//   unlike it — on the instance being public: a private session admits people through
	//   the invite branch, which is what an invite is for. Nothing is consumed.
	//
	// Every refusal is checked with the invite (if any) still standing, so a retry works.
	//
	// Like the follow and invite paths, this hands out real Photon coordinates without
	// going through resolveRoomInstance, so it carries its own ban and build checks.
	// `/matchmake/v2/` answers the PascalCase envelope via `matchmakeResult`, as the v2
	// room routes do.
	.post(
		'/matchmake/v2/player/:playerId{[0-9]+}',
		describeRoute({
			tags: ['Navigation', '2025'],
			summary: 'Join the player who invited you (v2)',
			description: [
				'Places the caller into the room instance the target player is currently in, read from',
				'the target’s stored presence. Two ways in. INVITE: the caller holds a `room_invite`',
				'row FROM the target (as `POST /invite` writes them) — the newer client redeems an',
				'invite by its sender when the frame carries no usable `RoomInviteId`. The invite is',
				'SINGLE-USE: a successful join deletes the row, so the same invite can’t be redeemed',
				'again into wherever that player goes next (a refusal leaves it standing, so a retry',
				'still works). FRIEND: with no invite, a mutual friend may join the target’s PUBLIC',
				'instance (the profile/friends-list “Join”); a private instance still takes an invite.',
				'Answers 40',
				'(RoomInviteExpired) when neither holds — not a friend, or a friend whose instance is',
				'private — so nothing about a stranger’s whereabouts leaks (expiry deletes rows, so',
				'“never invited” and “expired” are one answer), 2 (PlayerNotOnline) when the target',
				'isn’t in a room, 17',
				'(AlreadyInTargetInstance) when the caller is already standing there, 3',
				'(InsufficientSpace) when it filled up, and 55 (BannedFromRoom) when the caller is',
				'banned from that room.',
				'',
				'2025-client route: it answers the PascalCase `ErrorCode`/`RoomInstance` envelope, as',
				'the other `/matchmake/v2/*` routes do.',
			].join(' '),
			security: AUTHED,
			requestBody: form(CorrelationIdRequest, 'The attempt’s CorrelationId'),
			parameters: [
				{
					name: 'playerId',
					in: 'path',
					required: true,
					description: 'The player to join (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeV2Response,
					'The target’s instance, or a null RoomInstance with the refusal code'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const targetId = Number.parseInt(c.req.param('playerId'), 10)
			// The first key: a standing invite from the target to the caller. No row means
			// never invited or already swept — the same thing, since expiry deletes rows.
			// Nobody holds a self-invite, and nobody is their own friend, so joining yourself
			// is refused by both keys.
			const invite = await getLatestRoomInviteBetween(c.env.DB, targetId, id)
			// The second: mutual friendship, which admits the caller only to a PUBLIC instance
			// (checked below, once the instance is known). Not read when an invite stands.
			const friend = invite === null && (await areFriends(c.env.DB, id, targetId))
			if (invite === null && !friend) {
				logger.info('v2 player matchmake refused: no invite from target, not a friend', {
					targetId,
					id,
				})
				return matchmakeResult(c, MatchmakingErrorCode.RoomInviteExpired, null)
			}

			// Where the target is NOW, straight off their presence row — not an invite's
			// stored RoomId, which records where they were when they sent it.
			const targetPresence = await getPresence<RoomInstance>(c.env.DB, targetId)
			const instance = targetPresence?.roomInstance ?? null
			if (!instance) {
				logger.info('v2 player matchmake refused: target is not in a room', { targetId, id })
				return matchmakeResult(c, MatchmakingErrorCode.PlayerNotOnline, null)
			}

			// Friendship alone doesn't open a private session: that's what an invite is for.
			// The same opaque 40 as a stranger gets — a distinct code would tell a friend the
			// target is in a private room, which the target's presence settings may hide.
			if (invite === null && instance.isPrivate) {
				logger.info('v2 player matchmake refused: friend’s instance is private, no invite', {
					roomInstanceId: instance.roomInstanceId,
					targetId,
					id,
				})
				return matchmakeResult(c, MatchmakingErrorCode.RoomInviteExpired, null)
			}

			// Already standing there: nothing to do, and re-entering would churn presence and
			// re-fire the friend fan-out for a move that didn't happen.
			const own = await getPresence<RoomInstance>(c.env.DB, id)
			if (own?.roomInstance?.roomInstanceId === instance.roomInstanceId) {
				return matchmakeResult(c, MatchmakingErrorCode.AlreadyInTargetInstance, null)
			}

			// Real Photon coordinates without resolveRoomInstance, so the room's bans have to
			// be checked here — otherwise an invite is a way around one.
			if (await isPlayerBannedFromRoom(c.env.DB, instance.roomId, id)) {
				logger.info('v2 player matchmake refused: player banned from room', {
					roomId: instance.roomId,
					id,
				})
				return matchmakeResult(c, BANNED_FROM_ROOM, null)
			}

			// Nor the build scoping a room matchmake has by construction. Compared against the
			// TARGET's presence — they're the person actually standing in there.
			const refusal = crossBuildRefusal(
				await callerGameVersion(c),
				targetPresence?.appVersion ?? GAME_VERSION
			)
			if (refusal !== null) {
				logger.info('v2 player matchmake refused: target is on another client build', {
					roomInstanceId: instance.roomInstanceId,
					targetId,
					id,
				})
				return matchmakeResult(c, refusal, null)
			}

			// Fullness read fresh, like the invite path: joins off an invite cluster exactly
			// when a nearly-full instance is still filling. Null means a synthetic instance
			// with no row (a dorm), which has no head-count to check.
			if ((await refreshInstanceFullness(c.env.DB, instance.roomInstanceId)) === true) {
				logger.info('v2 player matchmake refused: instance is full', {
					roomInstanceId: instance.roomInstanceId,
					id,
				})
				return matchmakeResult(c, MatchmakingErrorCode.InsufficientSpace, null)
			}

			// Same instance, same Photon room, stored as the caller's presence so their
			// heartbeat replays it and their own friend fan-out fires.
			await enterRoom(c, id, instance)

			// An invite is spent: it was authorization for THIS join, and leaving the row
			// standing would make it a permanent key into whatever instance the target is in
			// later — this path reads their live presence, not the room the invite named.
			// Dropped only once the caller is actually in, so every refusal above (target not
			// in a room, full, banned, wrong build) leaves the invite redeemable for a retry.
			// A friend's join consumed nothing; there's nothing to drop.
			if (invite !== null) await deleteRoomInvite(c.env.DB, invite.RoomInviteId)
			return matchmakeResult(c, MatchmakingErrorCode.Success, instance)
		}
	)

	// Accept a game invite and land in the inviter's instance
	// (`/matchmake/invite/{roomInviteId}`). The 2025 client's join button on an invite: it
	// carries the `RoomInviteId` minted by `POST /invite`, and this resolves that row to the
	// instance the INVITER is standing in right now.
	//
	// The row is the authorization. Only the player the invite was addressed to
	// (`ToPlayerId`) may redeem it, checked against the caller's own token — an invite id is
	// a small integer handed out to somebody else, so an ungated version of this would let
	// anyone walk into any private instance by counting upward. It is also single-target:
	// the inviter can't redeem their own invite, since they aren't its `ToPlayerId`.
	//
	// Where the caller goes is read from the inviter's LIVE presence, not from the invite's
	// `RoomId`: the row records which room was named when the invite was sent, while the
	// invitee needs the instance the inviter is in when they actually click, which may be a
	// different one (or none). Registered before `/matchmake/:room` so `invite` isn't read
	// as a room name.
	.post(
		'/matchmake/invite/:inviteId{[0-9]+}',
		describeRoute({
			tags: ['Navigation', '2025'],
			summary: 'Accept a game invite',
			description: [
				'Places the caller into the room instance the INVITER is currently in, resolved from',
				'the `room_invite` row named by `roomInviteId` and the inviter’s live presence (not the',
				'invite’s stored `RoomId`, which records where they were when they sent it).',
				'',
				'ADDRESSEE ONLY: the caller must be the invite’s `ToPlayerId`, or it answers 76',
				'(InstanceJoinNotPermitted) — the id is a small integer held by another player, so an',
				'ungated form of this would be a way into any private instance. Answers 40',
				'(RoomInviteExpired) for an invite that isn’t there any more, 2 (PlayerNotOnline) when',
				'the inviter isn’t in a room, 17 (AlreadyInTargetInstance) when the caller is already',
				'standing in it, 3 (InsufficientSpace) when it filled up, and 55 (BannedFromRoom) when',
				'the caller is banned from the room they’d be joining.',
				'',
				'2025-client route: it answers the PascalCase `ErrorCode`/`RoomInstance` envelope, as',
				'the `/matchmake/v2/*` routes do, and has no older lowercase spelling.',
			].join(' '),
			security: AUTHED,
			requestBody: form(CorrelationIdRequest, 'The attempt’s CorrelationId'),
			parameters: [
				{
					name: 'inviteId',
					in: 'path',
					required: true,
					description: 'The `RoomInviteId` from `POST /invite` (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeV2Response,
					'The inviter’s instance, or a null instance with the refusal code'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const inviteId = Number.parseInt(c.req.param('inviteId'), 10)
			const invite = await getRoomInvite(c.env.DB, inviteId)
			// No row means no longer good — expiry deletes rows rather than flagging them, and
			// ids are never reused, so "never existed" and "expired" are the same answer here.
			// (78 ChatPartyInviteNotFound is for a CHAT party invite, a different object.)
			if (invite === null) {
				logger.info('invite matchmake refused: no such invite', { inviteId, id })
				return matchmakeResult(c, MatchmakingErrorCode.RoomInviteExpired, null)
			}

			// The gate: an invite is redeemable only by the player it was addressed to. Told
			// as "not permitted" rather than "no such invite" — the caller is holding an id
			// that is real, and pretending otherwise doesn't hide anything they don't have.
			if (invite.ToPlayerId !== id) {
				logger.info('invite matchmake refused: caller is not the invitee', {
					inviteId,
					toPlayerId: invite.ToPlayerId,
					id,
				})
				return matchmakeResult(c, MatchmakingErrorCode.InstanceJoinNotPermitted, null)
			}

			// Where the inviter is NOW. An inviter who has left (or whose presence lapsed) has
			// nothing to join, which is what PlayerNotOnline says.
			const inviterPresence = await getPresence<RoomInstance>(c.env.DB, invite.FromPlayerId)
			const instance = inviterPresence?.roomInstance ?? null
			if (!instance) {
				logger.info('invite matchmake refused: inviter is not in a room', {
					inviteId,
					fromPlayerId: invite.FromPlayerId,
					id,
				})
				return matchmakeResult(c, MatchmakingErrorCode.PlayerNotOnline, null)
			}

			// Already standing there: nothing to do, and re-entering would churn presence and
			// re-fire the friend fan-out for a move that didn't happen.
			const own = await getPresence<RoomInstance>(c.env.DB, id)
			if (own?.roomInstance?.roomInstanceId === instance.roomInstanceId) {
				return matchmakeResult(c, MatchmakingErrorCode.AlreadyInTargetInstance, null)
			}

			// Like the follow-a-friend path, this hands out real Photon coordinates without
			// going through resolveRoomInstance, so the room's bans have to be checked here —
			// otherwise an invite is a way around one.
			if (await isPlayerBannedFromRoom(c.env.DB, instance.roomId, id)) {
				logger.info('invite matchmake refused: player banned from room', {
					roomId: instance.roomId,
					id,
				})
				return matchmakeResult(c, BANNED_FROM_ROOM, null)
			}

			// Nor does it get the build scoping a room matchmake has by construction. Compared
			// against the INVITER's presence — they're the person actually standing in there.
			const refusal = crossBuildRefusal(
				await callerGameVersion(c),
				inviterPresence?.appVersion ?? GAME_VERSION
			)
			if (refusal !== null) {
				logger.info('invite matchmake refused: inviter is on another client build', {
					roomInstanceId: instance.roomInstanceId,
					fromPlayerId: invite.FromPlayerId,
					id,
				})
				return matchmakeResult(c, refusal, null)
			}

			// Fullness read fresh rather than off the stored flag, which is only as current as
			// the last person to move: an invite is usually redeemed seconds after it's sent,
			// which is exactly when a nearly-full instance is still filling. Null means a
			// synthetic instance with no row (a dorm), which has no head-count to check.
			if ((await refreshInstanceFullness(c.env.DB, instance.roomInstanceId)) === true) {
				logger.info('invite matchmake refused: instance is full', {
					roomInstanceId: instance.roomInstanceId,
					id,
				})
				return matchmakeResult(c, MatchmakingErrorCode.InsufficientSpace, null)
			}

			// Same instance, same Photon room, stored as the caller's presence so their
			// heartbeat replays it and their own friend fan-out fires.
			await enterRoom(c, id, instance)
			return matchmakeResult(c, MatchmakingErrorCode.Success, instance)
		}
	)

	// Join one SPECIFIC live instance by id (`/matchmake/instance/{roomInstanceId}`) —
	// the action behind the owner's instance listing (`GET /room/{roomId}/instances`),
	// where they pick a session of their room and drop into it. Unlike every other
	// matchmake this targets a fixed instance: nothing is reused, nothing is created,
	// and a full or in-progress instance is still entered (moderating a full instance
	// is the point). OWNER-ONLY, gated with the same creator-or-co-owner check as the
	// listing — the Photon room id is the join coordinate, so an open version of this
	// would let anyone warp into any private session by guessing an id. Registered
	// before the `/matchmake/room/…` routes so `instance` isn't read as a room name.
	.post(
		'/matchmake/instance/:instanceId{[0-9]+}',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Join a specific instance (owner only)',
			description: [
				'Places the caller into one specific live instance of their own room, picked by id',
				'from the owner’s instance listing. Gated to the room’s creator or a co-owner.',
				'Unlike the other matchmakes this never reuses or creates an instance, and enters',
				'even a full or in-progress one. Returns errorCode 20 with a null instance when the',
				'instance or its room is gone, or the caller doesn’t manage that room; errorCode 55',
				'when banned.',
			].join(' '),
			security: AUTHED,
			requestBody: form(CorrelationIdRequest, 'The attempt’s CorrelationId'),
			parameters: [
				{
					name: 'instanceId',
					in: 'path',
					required: true,
					description: 'Room instance id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeResponse,
					'The instance (or a null instance with errorCode 20 / 55 when it can’t be joined)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const instanceId = Number.parseInt(c.req.param('instanceId'), 10)
			// The stored row rather than the client DTO: this needs the instance's own
			// `gameVersion`, which the DTO drops.
			const stored = await getStoredRoomInstance(c.env.DB, instanceId)
			// One opaque refusal for "no such instance", "no such room" and "not yours":
			// a distinct code for the last would confirm which instance ids are live.
			if (!stored) return matchmakeResult(c, NO_SUCH_ROOM, null)
			const room = await getRoomById(c.env.DB, stored.roomId)
			if (!room) return matchmakeResult(c, NO_SUCH_ROOM, null)
			if (!canManageRoom(room, id)) {
				logger.info('instance matchmake refused: not the room’s owner', {
					roomInstanceId: instanceId,
					roomId: stored.roomId,
					accountId: id,
				})
				return matchmakeResult(c, NO_SUCH_ROOM, null)
			}

			// Like the follow-a-friend path, this hands out a Photon room id without going
			// through resolveRoomInstance, so the room's bans are checked here too. An owner
			// can't ban themselves out of their own room in practice, but a co-owner can be
			// banned, and a ban must beat every route that yields join coordinates.
			if (await isPlayerBannedFromRoom(c.env.DB, stored.roomId, id)) {
				logger.info('instance matchmake refused: player banned from room', {
					roomId: stored.roomId,
					id,
				})
				return matchmakeResult(c, BANNED_FROM_ROOM, null)
			}

			// Owning the room doesn't make an older client able to render a session running a
			// newer build. This path picks a fixed instance, so unlike a room matchmake there
			// is no same-build instance to fall back to — the owner is refused and can enter
			// the room normally instead, which gets them a session of their own build.
			const crossBuild = crossBuildRefusal(await callerGameVersion(c), stored.gameVersion)
			if (crossBuild !== null) {
				logger.info('instance matchmake refused: instance is on another client build', {
					roomInstanceId: instanceId,
					instanceVersion: stored.gameVersion,
					accountId: id,
				})
				return matchmakeResult(c, crossBuild, null)
			}

			// Rebuild the wire instance from the room (fresh scene + published save) keyed to
			// this instance's own id and Photon room, so the owner lands in exactly the
			// session they picked rather than a new one alongside it.
			const instance = roomInstanceFromRoom(
				c.env,
				room,
				stored.isPrivate,
				stored.roomInstanceId,
				stored.photonRoomId,
				stored.subRoomId,
				stored.eventId,
				false,
				stored.eventId > 0 ? stored.name : undefined
			)
			await enterRoom(c, id, instance)
			return matchmakeResult(c, 0, instance)
		}
	)

	// Matchmake into a specific subroom of a room (`/matchmake/room/{roomId}/{subRoomId}`
	// — the client uses this to enter a room's other scenes). The subroom decides the
	// scene the client loads and which instances are joinable, so it must be carried
	// through; an unknown subroom falls back to the room's first.
	.post(
		'/matchmake/room/:roomId/:subRoomId{[0-9]+}',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into a specific subroom',
			description: [
				'Enters a specific subroom (scene) of a room. The subroom decides the scene loaded',
				'and which instances are joinable; an unknown subroom falls back to the room’s first.',
			].join(' '),
			security: AUTHED,
			requestBody: form(MatchmakeRoomRequest, 'Optional JoinMode and AdditionalPlayerIds'),
			parameters: [
				{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
				{
					name: 'subRoomId',
					in: 'path',
					required: true,
					description: 'Subroom id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeResponse,
					'The instance (or a null instance with errorCode 20 on an unknown room, 55 when banned, 25 on an unpublished room the caller is not admitted to)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		matchmakeIntoRoom
	)

	// The 2023 client uses a two-segment matchmake/room/{roomId}. Look the room up
	// in D1 so the instance carries its real scene, and store it as presence.
	.post(
		'/matchmake/room/:roomId',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into a room (default subroom)',
			description: [
				'The 2023 client’s two-segment matchmake. Resolves the room from D1 so the instance',
				'carries its real scene, and stores it as presence.',
			].join(' '),
			security: AUTHED,
			requestBody: form(MatchmakeRoomRequest, 'Optional JoinMode and AdditionalPlayerIds'),
			parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
			responses: {
				200: json(
					MatchmakeResponse,
					'The instance (or a null instance with errorCode 20 on an unknown room, 55 when banned, 25 on an unpublished room the caller is not admitted to)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		matchmakeIntoRoom
	)

	// The newer client asks for the same two room matchmakes under a `/v2/` prefix
	// (`/matchmake/v2/room/{roomId}` and `/matchmake/v2/room/{roomId}/{subRoomId}`). The
	// MATCHMAKING is the same — same rooms, same instance table, same refusals — and so
	// these share the handler. They do NOT put the two clients in one session, though: an
	// instance is scoped to the caller's build, and a v1 and a v2 player are by definition
	// on different ones, so each stands in their own instance of the room. That is the
	// point — the two builds can't render each other's scene.
	//
	// What differs is the wire on both ends: the request is JSON with real types rather
	// than a urlencoded form, and the response is the PascalCase
	// envelope (`ErrorCode`/`CorrelationId`/`RoomInstance`, no `result` twin, no Photon
	// coordinates or DataBlob on the instance, plus `MatchmakingPolicy`). Neither is
	// handled here: `readRequestFields` takes either encoding and `matchmakeResult` picks
	// the envelope off the path, so the ban gate's refusal is a v2 refusal too.
	//
	// Registered after the unprefixed pair (order is irrelevant to matching: `v2` is a
	// literal second segment, so nothing else can claim these paths).
	.post(
		'/matchmake/v2/room/:roomId/:subRoomId{[0-9]+}',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into a specific subroom (v2)',
			description: [
				'The newer client’s `/v2/` spelling of the subroom matchmake. Enters the same',
				'instances as `POST /matchmake/room/{roomId}/{subRoomId}`; the body is JSON and the',
				'response is the PascalCase v2 envelope.',
			].join(' '),
			security: AUTHED,
			requestBody: jsonBody(MatchmakeRoomV2Request, 'Optional JoinMode and AdditionalPlayerIds'),
			parameters: [
				{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } },
				{
					name: 'subRoomId',
					in: 'path',
					required: true,
					description: 'Subroom id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(
					MatchmakeV2Response,
					'The instance (or a null RoomInstance with ErrorCode 20 on an unknown room, 55 when banned, 25 on an unpublished room the caller is not admitted to)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		matchmakeIntoRoom
	)
	.post(
		'/matchmake/v2/room/:roomId',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into a room (v2, default subroom)',
			description: [
				'The newer client’s `/v2/` spelling of the room matchmake. Enters the same instances',
				'as `POST /matchmake/room/{roomId}`; the body is JSON and the response is the',
				'PascalCase v2 envelope.',
			].join(' '),
			security: AUTHED,
			requestBody: jsonBody(MatchmakeRoomV2Request, 'Optional JoinMode and AdditionalPlayerIds'),
			parameters: [{ name: 'roomId', in: 'path', required: true, schema: { type: 'string' } }],
			responses: {
				200: json(
					MatchmakeV2Response,
					'The instance (or a null RoomInstance with ErrorCode 20 on an unknown room, 55 when banned, 25 on an unpublished room the caller is not admitted to)'
				),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		matchmakeIntoRoom
	)
	// Matchmake with no target. The client posts this when it needs an instance but isn't
	// going anywhere in particular — at startup, and while sitting in Orientation. It
	// answers the instance the player is ALREADY in, so it never warps anyone out of the
	// room they're standing in; only a player with no live presence falls back to their
	// dorm. Either way presence is re-committed, which refreshes its TTL.
	.post(
		'/matchmake/none',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake with no target',
			description: [
				'Answers the instance the caller is already in, rather than sending them anywhere —',
				'this is what the client posts at startup and while in Orientation, so forcing a',
				'destination here would warp the player out of the room they are standing in. A',
				'caller with no live presence (their TTL lapsed, or they have never entered a room)',
				'falls back to their personal dorm. Re-commits presence either way, refreshing its',
				'TTL.',
			].join(' '),
			security: AUTHED,
			requestBody: form(CorrelationIdRequest, 'The attempt’s CorrelationId'),
			responses: {
				200: json(MatchmakeResponse, 'The caller’s current instance, or their dorm'),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			// A BANNED caller gets their dorm whatever their presence says. The ban gate let them
			// this far so the client can finish loading in and draw the block screen; answering
			// the instance a stale presence row names would walk them back into a public room.
			const presence = c.get('bannedToDorm') ? null : await getPresence<RoomInstance>(c.env.DB, id)
			const current = presence?.roomInstance ?? (await playerDormInstance(c, id))
			await enterRoom(c, id, current)
			return matchmakeResult(c, 0, current)
		}
	)

	.post(
		'/matchmake/dorm',
		describeRoute({
			tags: ['Navigation'],
			summary: 'Matchmake into the player’s dorm',
			description: [
				'Single-segment matchmake into the caller’s personal dorm, stored as presence. The',
				'client only ever calls this with the `dorm` keyword — real rooms go through',
				'`/matchmake/room/:roomId`. Returns errorCode 55 with a null instance when the',
				'account is banned: a ban keeps a player out of their own dorm too.',
			].join(' '),
			security: AUTHED,
			requestBody: form(CorrelationIdRequest, 'The attempt’s CorrelationId'),
			responses: {
				200: json(MatchmakeResponse, 'The dorm instance (or a null instance with errorCode 55)'),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const instance = await playerDormInstance(c, id)
			await enterRoom(c, id, instance)
			return matchmakeResult(c, 0, instance)
		}
	)

	// The realtime credentials the caller should connect with: a freshly minted Photon
	// auth token, the Photon applications, and the Photon room they belong in. That last
	// one comes from the caller's own presence — the instance matchmaking put them in —
	// so it's the same name every other player in that instance is given. The reference
	// reads presence and nothing else; we fall back to looking the `roomInstanceId` query
	// param up when presence has no room (it expires on a TTL, and the client sometimes
	// asks before matchmaking has landed), and to an empty string when neither resolves.
	//
	// The Tachyon server is resolved from the same instance ({@link tachyonServerFor}), so
	// the player who created the session and everyone who joins it later are all sent to
	// one server without this endpoint having to remember what it told the first caller.
	.get(
		'/player/connection-info',
		describeRoute({
			tags: ['Presence'],
			summary: 'Photon connection info',
			description: [
				'The realtime (Photon) credentials the caller should connect with, in a',
				'`{ success, value, error }` envelope: a freshly minted `photonAuthToken`, the',
				'Photon application ids, and the `photonRoomId` of the instance the caller is in',
				'(from their presence, falling back to the `roomInstanceId` query param). The voice',
				'fields name the Tachyon server that instance was assigned — one entry out of the',
				'`TACHYON_HOST_PORT` pool, chosen by instance id so every player in a session is',
				'handed the same one, with a generated `voiceServerId` (`tachyon-1`, `tachyon-2`,',
				'…). Both are empty when the pool is unset or the caller is in no instance. A',
				'sandbox account is picked out of the `TACHYON_HOST_PORT_SANDBOX` pool instead, the',
				'same way, with ids `dev-1`, `dev-2`, …; a caller whose token’s `rn.ver` is a build',
				'under staged rollout (`ROLLOUT_GAME_VERSIONS`, by default `20260323`; or whatever',
				'`TACHYON_ROLLOUT_GAME_VERSIONS` names instead, so a build can keep its own voice',
				'servers after its rollout ends) out of `TACHYON_HOST_PORT_ROLLOUT`, with ids',
				'`rollout-1`, `rollout-2`, …. Sandbox wins when',
				'both apply, and either special pool left unset falls back to the live one.',
				'`experiments` carries the client’s networking flags.',
			].join(' '),
			security: AUTHED,
			parameters: [
				{
					name: 'roomInstanceId',
					in: 'query',
					required: false,
					description: 'The instance being connected to; used only when presence has no room',
					schema: { type: 'string' },
				},
			],
			responses: {
				200: json(ConnectionInfoResponse, 'The Photon credentials, room, and experiment flags'),
				401: UNAUTHORIZED_RESPONSE,
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const apps = photonApps(c.env)
			const presence = await getPresence<RoomInstance>(c.env.DB, id)
			// Presence first (it's the instance the player is actually in); the query param
			// only stands in when there's no live presence to read. The instance id travels
			// with the Photon room because the Tachyon server is derived from it — resolving
			// one without the other would hand a joiner the right Photon room on a different
			// game server than the rest of their session.
			let roomInstanceId = presence?.roomInstance?.roomInstanceId ?? 0
			let photonRoomId = presence?.roomInstance?.photonRoomId ?? ''
			if (!photonRoomId) {
				const requested = Number.parseInt(c.req.query('roomInstanceId') ?? '', 10)
				if (!Number.isNaN(requested)) {
					const instance = await getRoomInstance(c.env.DB, requested)
					roomInstanceId = instance?.roomInstanceId ?? 0
					photonRoomId = instance?.photonRoomId ?? ''
				}
			}
			const account = await getAccount(c.env.DB, id)
			// The instance's server, the same one every other player in it is handed — except
			// that a SANDBOX account is picked out of the sandbox pool, and a caller on a
			// rollout-pool build out of the rollout pool, instead of the live one.
			const tachyon = tachyonServerFor(
				tachyonPoolFor(c.env, {
					isSandbox: account?.isSandbox === true,
					isRollout: isRolloutGameVersion(await callerVersion(c), tachyonRolloutGameBuilds(c.env)),
				}),
				roomInstanceId,
				roomInstanceId > 0 ? await instanceEventId(c.env.DB, roomInstanceId) : 0
			)

			// Identifies the player to Photon. Signed with the shared JWT secret; the token's
			// `aud` is the realtime app it's for. Nothing verifies it while Photon is
			// self-hosted, so it's identifying rather than authorizing.
			const photonAuthToken = await generatePhotonAuthToken(
				id,
				{
					platformId: account?.platformId ?? '',
					platform: presence?.platform ?? 0,
					deviceClass: presence?.deviceClass ?? 0,
					audience: apps.photonRealtimeAppId,
				},
				await c.env.JWT_SECRET.get()
			)

			return c.json({
				success: true,
				value: {
					photonAuthToken,
					...apps,
					photonRoomId,
					// The Tachyon server this instance runs on, picked out of the operator's
					// pool by {@link tachyonServerFor} — empty strings when the pool is empty
					// or the caller is in no instance, and out of the sandbox pool for a
					// sandbox account. Empty rather than null: the client's
					// decoder is likelier to accept a missing-value string than a null on a
					// string field. The presence payload's NULL_CONNECTION_INFO keeps its
					// nulls — that one never carries credentials.
					voiceConnectionInfo: tachyon.hostPort,
					voiceServerId: tachyon.serverId,
					experiments: PHOTON_EXPERIMENTS,
				},
				error: null,
			})
		}
	)

	// The regions to probe, which the two ping-report routes below are the other half of.
	// Unauthenticated: it's a fixed public list, and the client fetches it early. A bare
	// array — no `{ success, value, error }` envelope.
	.get(
		'/player/qos',
		describeRoute({
			tags: ['Presence'],
			summary: 'QoS probe targets',
			description: [
				'The regions the client pings to measure latency, reporting the results back through',
				'`PUT /player/photonregionpings`. Rec Room’s own probe endpoints, served verbatim —',
				'recflare runs none of its own, and the resulting ranking is unused anyway: every',
				'session is pinned to the one region `/player/connection-info` hands out.',
			].join(' '),
			responses: { 200: json(QosRegion.array(), 'The regions to probe, as `host:port`') },
		}),
		(c) => c.json(QOS_REGIONS)
	)

	// Region ping reports — accept-and-ack (the reference returns Ok()).
	.put(
		'/player/photonregionpings',
		describeRoute({
			tags: ['Presence'],
			summary: 'Photon region pings (no-op ack)',
			description: 'Region latency report; accepted and ignored.',
			responses: { 200: EMPTY_OK },
		}),
		(c) => c.body(null, 200)
	)
	.put(
		'/player/gameserverregionpings',
		describeRoute({
			tags: ['Presence'],
			summary: 'Game-server region pings (no-op ack)',
			description: 'Region latency report; accepted and ignored.',
			responses: { 200: EMPTY_OK },
		}),
		(c) => c.body(null, 200)
	)

	// ---- Social --------------------------------------------------------------
	// Invite a player to join the caller in their room instance. The caller is the
	// inviter (from the Bearer token); the form carries the target `playerId` and the
	// `roomInstanceId` they're being invited into. Delivers a game-invite Message to the
	// target over the notify hub as a MessageReceived frame — the client renders the
	// join prompt from it. When the room instance resolves, its RoomId rides along on the
	// message so the client knows which room the invite points at. The invite is also
	// recorded as a `room_invite` row, and that row IS the response —
	// `{ RoomInviteId, FromPlayerId, ToPlayerId, RoomId }` (a bad playerId is a 400, a
	// missing token a 401). Hub delivery is best-effort, so a target who's offline simply
	// has the frame queued (or dropped) without failing the invite.
	.post(
		'/invite',
		describeRoute({
			tags: ['Social'],
			summary: 'Invite a player into the caller’s room instance',
			description: [
				'Sends a game invite from the caller (the Bearer token) to `playerId` for',
				'`roomInstanceId`. Delivered to the target over the notify hub as a `MessageReceived`',
				'notification carrying a game-invite `Message`; the resolved instance’s `RoomId` rides',
				'on the message. The invite is recorded as a `room_invite` row and that row is the',
				'response (bad `playerId` → 400); hub delivery is best-effort.',
			].join(' '),
			security: AUTHED,
			requestBody: form(InviteRequest, 'The target player and the room instance'),
			responses: {
				200: json(InviteResponse, 'The invite that was sent'),
				400: { description: 'Missing, non-numeric, or zero playerId (empty body)' },
				401: UNAUTHORIZED_RESPONSE,
				500: { description: 'The invite could not be recorded; nothing was sent (empty body)' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
			const str = (v: unknown) => (typeof v === 'string' ? v : '')
			const toPlayerId = Number.parseInt(str(body.playerId), 10)
			// A missing or zero target is a bad request (mirrors the reference's guard).
			if (Number.isNaN(toPlayerId) || toPlayerId === 0) return c.body(null, 400)

			const roomInstanceIdStr = str(body.roomInstanceId)
			const roomInstanceId = Number.parseInt(roomInstanceIdStr, 10)

			// Resolve the instance to stamp the invite's RoomId — the client reads it to know
			// which room the invite points at. A missing/unknown instance just leaves RoomId
			// null (buildNotificationPayload drops it from the frame), as the reference does.
			// The whole instance, not just its room: a v2 invite names it by `Name` too, and an
			// unresolved one leaves that empty rather than guessing at a name.
			const instance =
				!Number.isNaN(roomInstanceId) && roomInstanceId > 0
					? await getRoomInstance(c.env.DB, roomInstanceId)
					: null
			// Only a room the sender is STANDING IN: the row's `room_id` is a key into that room
			// for the invitee (canEnterRoom), so stamping whatever instance id the body named
			// let anyone mint a key to an unpublished room — for a second account or for
			// themselves — by naming one of its live instances. An instance the sender isn't in
			// is treated as unresolved: the invite still goes out and still redeems against
			// the sender's live presence, it just opens no room on its own.
			const senderRoomId = (await getPresence<RoomInstance>(c.env.DB, id))?.roomInstance?.roomId
			const invited = instance !== null && instance.roomId === senderRoomId ? instance : null
			const roomId: number | null = invited?.roomId ?? null

			// Record the invite before delivering it: the row is what mints the `RoomInviteId`
			// the response carries, while the frame itself is fire-and-forget.
			const invite = await createRoomInvite(c.env.DB, id, toPlayerId, roomId)
			// No row, no id to answer with — and nothing for a later lookup or expiry to find.
			// A server fault rather than the caller's, so don't push the frame either: an
			// invite the response can't name is worse than no invite.
			if (invite === null) {
				logger.error('failed to record room invite', { fromPlayerId: id, toPlayerId, roomId })
				return c.body(null, 500)
			}

			// The `room_invite` row just written is what a v2 invite names as its `InviteId` —
			// the only real invite id this server has.
			await sendGameInvite(
				c,
				id,
				toPlayerId,
				{
					instanceId: roomInstanceIdStr,
					roomId,
					name: invited?.name ?? '',
					inviteId: invite.RoomInviteId,
				},
				await gameInviteType(c)
			)
			return c.json(invite)
		}
	)

	// ---- Room instance -------------------------------------------------------
	.post(
		'/roominstance/:id/reportjoinresult',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Report join result (no-op ack)',
			description: 'The client reports how a join went; accepted and ignored.',
			parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
			responses: { 200: EMPTY_OK },
		}),
		(c) => c.body(null, 200)
	)

	// The instance's in-progress flag, flipped when a session starts (e.g. a game round
	// begins). Deliberately NOT owner-gated, unlike the other room-instance mutations:
	// this is set by whoever in the room starts the game, not by the room's owner — a
	// gate here would break game starts for everyone else. Body is a form post:
	// `inProgress=True|False`.
	.put(
		'/roominstance/:id/inprogress',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Set instance in-progress flag',
			description: [
				'Flips the instance’s in-progress flag when a session starts (e.g. a round begins).',
				'Set by whoever in the room starts the game — any authenticated player, not just the',
				'room’s owner. Body is `inProgress=True|False`.',
			].join(' '),
			security: AUTHED,
			requestBody: form(InProgressRequest, 'The inProgress flag'),
			parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
			responses: {
				200: EMPTY_OK,
				401: UNAUTHORIZED_RESPONSE,
				404: { description: 'Non-numeric id or no such instance (empty body)' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const instanceId = Number.parseInt(c.req.param('id'), 10)
			if (Number.isNaN(instanceId)) return c.body(null, 404)

			const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
			const inProgress =
				typeof body.inProgress === 'string' && body.inProgress.toLowerCase() === 'true'

			const instance = await setRoomInstanceInProgress(c.env.DB, instanceId, inProgress)
			if (!instance) return c.body(null, 404)
			return c.body(null, 200)
		}
	)

	// How matchmaking treats this instance (`policy=0|1|2`: Default, Avoid, Ignore —
	// see MatchmakingPolicy). Gated on STANDING IN the instance rather than owning the
	// room: whoever is in a session decides whether more players should be matched into
	// it, the way in-progress is set by whoever starts the game. `Ignore` drops the
	// instance from both reuse searches; invites, room codes and the owner's session
	// picker still reach it. Empty ack.
	.put(
		'/roominstance/:id/matchpolicy',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Set an instance’s matchmaking policy',
			description: [
				'Sets the instance’s `matchmakingPolicy`: 0 Default (matchmaking places players in',
				'it), 1 Avoid (it ranks behind every Default instance), 2 Ignore (matchmaking never',
				'places anyone in it; invites, room codes and the owner’s session picker still do).',
				'Players already inside are unaffected. Auth-gated and gated to a caller whose live',
				'presence puts them IN this instance (403 otherwise) — not the room’s owner. Body is',
				'`policy=<0|1|2>`; anything else is a 400. Empty ack.',
			].join(' '),
			security: AUTHED,
			requestBody: form(MatchPolicyRequest, 'The policy'),
			parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
			responses: {
				200: EMPTY_OK,
				400: { description: '`policy` missing or not 0, 1 or 2 (empty body)' },
				401: UNAUTHORIZED_RESPONSE,
				403: { description: 'The caller is not in this instance (empty body)' },
				404: { description: 'Non-numeric id or no such instance (empty body)' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const instanceId = Number.parseInt(c.req.param('id'), 10)
			if (Number.isNaN(instanceId)) return c.body(null, 404)

			const body = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>)
			const policy = typeof body.policy === 'string' ? Number.parseInt(body.policy, 10) : Number.NaN
			if (!isMatchmakingPolicy(policy)) return c.body(null, 400)

			if (!(await getRoomInstance(c.env.DB, instanceId))) return c.body(null, 404)
			const presence = await getPresence<RoomInstance>(c.env.DB, id)
			if (presence?.roomInstance?.roomInstanceId !== instanceId) return c.body(null, 403)

			await setRoomInstanceMatchmakingPolicy(c.env.DB, instanceId, policy)
			return c.body(null, 200)
		}
	)

	// Close a live instance to strangers (`/roominstance/{id}/markprivate`) — the owner
	// makes the session they're running private, so public matchmaking stops feeding new
	// players into it (getJoinableInstance only reuses non-private instances). Everyone
	// already inside stays put; this shuts the door rather than clearing the room.
	// OWNER-ONLY (same creator-or-co-owner gate as the instance listing): whether a
	// session is open is the room owner's call, not a passer-by's. Generic empty ack.
	.post(
		'/roominstance/:id/markprivate',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Mark an instance private (owner only)',
			description: [
				'Marks a live instance private, so public matchmaking stops placing new players',
				'into it. Players already inside are unaffected. Auth-gated and gated to the',
				'instance’s room’s creator or a co-owner (403 otherwise). Empty ack.',
			].join(' '),
			security: AUTHED,
			parameters: [
				{
					name: 'id',
					in: 'path',
					required: true,
					description: 'Room instance id',
					schema: { type: 'string' },
				},
			],
			responses: {
				200: EMPTY_OK,
				401: UNAUTHORIZED_RESPONSE,
				403: { description: 'Not the room’s creator or a co-owner (empty body)' },
				404: { description: 'Non-numeric id or no such instance (empty body)' },
			},
		}),
		async (c) => {
			const id = await authedId(c)
			if (id === null) return unauthorized(c)

			const instanceId = Number.parseInt(c.req.param('id'), 10)
			if (Number.isNaN(instanceId)) return c.body(null, 404)

			const stored = await getRoomInstance(c.env.DB, instanceId)
			if (!stored) return c.body(null, 404)
			const room = await getRoomById(c.env.DB, stored.roomId)
			if (!room || !canManageRoom(room, id)) return c.body(null, 403)

			await setRoomInstancePrivate(c.env.DB, instanceId, true)
			return c.body(null, 200)
		}
	)

	// Clear a room's instances and re-matchmake everyone who was in them — the website's
	// "Clear instances" (room edit page). Open to the room's managers (creator, co-owners)
	// and to staff, who may clear any room id. CORS-open because the website calls it from
	// the browser; nothing else on this worker is. Audited, naming which hat the actor wore.
	.use('/room/:roomId/instances/clear', withDefaultCors())
	.post(
		'/room/:roomId{[0-9]+}/instances/clear',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Clear a room’s instances',
			description: [
				'Deletes every instance of the room, then re-matchmakes each player who was in one',
				'as if they had joined the room again themselves (on their own build, into the',
				'subroom they were in; a private instance’s players stay together), and sends each',
				'a `PresenceUpdate` about themselves naming where they landed. A player the',
				'matchmake refuses is listed with its `errorCode`. The room’s creator, a co-owner,',
				'or staff (any room id); 401/403/404 as JSON `{ error }`.',
			].join(' '),
			security: AUTHED,
			parameters: [
				{
					name: 'roomId',
					in: 'path',
					required: true,
					description: 'Room id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: { description: '`{ roomId, deleted, players }`' },
				401: { description: 'No valid token' },
				403: { description: 'Not the room’s creator, a co-owner, or staff' },
				404: { description: 'No such room (non-staff)' },
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const accountId = await validateAndGetAccountId(c.req.raw, secret)
			const roles = await validateAndGetRoles(c.req.raw, secret)
			if (accountId === null || roles === null) return c.json({ error: 'Unauthorized' }, 401)

			const roomId = Number.parseInt(c.req.param('roomId'), 10)
			const staff = await can(roles, PERMISSIONS.ROOMS_MODERATE)
			if (!staff) {
				const room = await getRoomById(c.env.DB, roomId)
				if (!room) return c.json({ error: 'No such room' }, 404)
				if (!canManageRoom(room, accountId)) return c.json({ error: 'Forbidden' }, 403)
			}

			const { deleted, players } = await clearAndRematchmake(c, roomId)

			const via = staff ? 'staff' : 'manager'
			try {
				await writeAuditLog(c.env.DB, {
					playerId: accountId,
					action: 'clear_room_instances',
					data: { roomId, deleted, players, via },
				})
			} catch (err) {
				logger.error('could not write an audit log row', {
					action: 'clear_room_instances',
					accountId,
					error: err instanceof Error ? err.message : String(err),
				})
			}
			logger.info('cleared room instances', {
				accountId,
				via,
				roomId,
				deletedCount: deleted.length,
				playerCount: players.length,
			})
			return c.json({ roomId, deleted, players })
		}
	)

	// The room's live instances — the owner's view of active sessions of their room.
	// Auth-gated (401) and gated to the room's managers (403 otherwise): the caller must
	// be the room's creator or hold a Creator/CoOwner role on it, or be staff holding
	// `rooms:moderate` (moderator and above), who may list any room. Unknown room → 404. Returns a
	// summary per instance (empty when the room has no live instances) — id, subroom,
	// fullness, creation time and who's currently in it — not the client's
	// RoomInstance DTO: this is a management listing, so it answers "who's in there"
	// and withholds the connection details of a session the owner isn't joining.
	.get(
		'/room/:roomId{[0-9]+}/instances',
		describeRoute({
			tags: ['Room instance'],
			summary: 'A room’s live instances',
			description: [
				'The owner’s view of active sessions of their room — each instance with the',
				'players currently in it. Auth-gated and gated to the room’s creator, a',
				'co-owner, or staff (moderator and above, any room); 403 otherwise.',
				'Unknown room → 404.',
			].join(' '),
			security: AUTHED,
			parameters: [
				{
					name: 'roomId',
					in: 'path',
					required: true,
					description: 'Room id (digits only)',
					schema: { type: 'string', pattern: '^[0-9]+$' },
				},
			],
			responses: {
				200: json(RoomInstanceSummaryDto.array(), 'Live instances (empty when none)'),
				401: UNAUTHORIZED_RESPONSE,
				403: { description: 'Not the room’s creator, a co-owner, or staff (empty body)' },
				404: { description: 'No such room (empty body)' },
			},
		}),
		async (c) => {
			const secret = await c.env.JWT_SECRET.get()
			const id = await validateAndGetAccountId(c.req.raw, secret)
			if (id === null) return unauthorized(c)

			const roomId = Number.parseInt(c.req.param('roomId'), 10)
			const room = await getRoomById(c.env.DB, roomId)
			if (!room) return c.body(null, 404)
			// The room's creator *or* a co-owner (Role 30) may see its live instances —
			// same owner-or-co-owner gate the rooms worker uses for room-admin actions.
			// Staff see any room's: the same `rooms:moderate` that lets them clear it.
			if (
				!canManageRoom(room, id) &&
				!(await can(await validateAndGetRoles(c.req.raw, secret), PERMISSIONS.ROOMS_MODERATE))
			) {
				return c.body(null, 403)
			}

			return c.json(await getRoomInstanceSummariesByRoom(c.env.DB, roomId))
		}
	)

	// Rooms flagged as needing a developer/moderator to spawn in. No such queue
	// yet → empty list.
	.get(
		'/rooms/requiring/developer',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Rooms requiring a developer',
			description: 'Rooms flagged as needing a developer/moderator to spawn in. No queue yet → [].',
			responses: { 200: json(RoomInstanceDto.array(), 'Always empty for now') },
		}),
		(c) => c.json([])
	)

	// Rooms flagged as requiring an RR+ subscription. No such queue yet → empty list.
	.get(
		'/rooms/requiring/rrplus',
		describeRoute({
			tags: ['Room instance'],
			summary: 'Rooms requiring RR+',
			description: 'Rooms flagged as requiring an RR+ subscription. No queue yet → [].',
			responses: { 200: json(RoomInstanceDto.array(), 'Always empty for now') },
		}),
		(c) => c.json([])
	)

/**
 * Cron: sweep presence that has aged past its TTL, then the instances left empty.
 *
 * The presence purge isn't about correctness of `/player` — reads already ignore
 * expired rows. It's that a player who crashed or hard-quit never matchmakes out of
 * their instance, so nothing recomputes that instance's fullness and it can stay
 * flagged full (and unjoinable) with nobody in it. Note the instances the expiring
 * rows point at *before* deleting: the sweep is the only thing that notices those
 * departures.
 *
 * Emptying an instance is what makes it garbage — nothing ever reuses it, and a
 * joiner handed one would land alone in a Photon room everyone left — so the empty
 * sweep runs next. It reads presence without consulting expiry, so it depends on
 * running after the purge above: this order is what makes a lapsed row count as a
 * departure. Fullness is recomputed last, so it works from the final head-count and
 * skips (returns null for) the instances just deleted.
 *
 * A lapsed row is also the player going offline, exactly as a logout is — the client just
 * never got to post one (it crashed, or lost its connection). So the sweep tells each
 * lapsed player's online friends what `POST /player/logout` would have: the offline
 * SubscriptionUpdatePresence. Without it a crashed player's friends kept seeing them
 * online until their own client re-read the friends list. The account ids are read
 * before the purge (the rows are what remembers who lapsed) and the frames sent after
 * it, so `notifyFriendsPresence` reads no presence and sends the offline snapshot.
 */
async function sweepExpiredPresence(env: Env): Promise<void> {
	const staleInstanceIds = await getExpiredPresenceInstanceIds(env.DB)
	const lapsedPlayerIds = await getExpiredPresenceAccountIds(env.DB)
	const removed = await deleteExpiredPresence(env.DB)
	const emptyInstanceIds = await deleteEmptyRoomInstances(env.DB)
	for (const instanceId of staleInstanceIds) {
		await refreshInstanceFullness(env.DB, instanceId)
	}
	for (const playerId of lapsedPlayerIds) {
		await notifyFriendsPresence(env, playerId)
	}
	// Sample the player count into `stat` — taken after the purge, so it's the live
	// rows and not the ones that just lapsed. One row per cron run: the `online` series.
	const online = await countOnlinePlayers(env.DB)
	await recordStat(env.DB, 'online', online)
	// The tagged logger is request-scoped (its middleware never runs for a cron), so
	// log plainly here — Workers observability picks it up either way.
	console.log(
		`presence sweep: removed ${removed} expired rows, deleted ${emptyInstanceIds.length} empty instances, refreshed ${staleInstanceIds.length} instances, ${online} online`
	)
}

// The generated spec. Documentation only — no request is validated against it (see
// openapi.ts). `hide: true` keeps this route out of its own output. Registered on
// `app` before it's wrapped in the exported handler below.
app.get(
	'/openapi.json',
	describeRoute({ hide: true }),
	withCleanSpec(
		openAPIRouteHandler(app, {
			documentation: {
				info: {
					title: 'recflare match',
					version: '1.0.0',
					description: [
						'Matchmaking and presence for recflare, a private-server reimplementation of the Rec',
						'Room backend. Rooms and room instances are D1-backed (matchmaking finds or creates a',
						'`room_instance` per session); presence — the instance each player is currently in —',
						'lives in the shared `presence` table and expires on a TTL. A cron sweep clears',
						'expired presence, frees up instances a crashed player never left, and deletes',
						'instances nobody is standing in any more.',
					].join('\n'),
				},
				servers: [{ url: 'https://match.recflare.net', description: 'Production' }],
				components: {
					securitySchemes: {
						bearerAuth: {
							type: 'http',
							scheme: 'bearer',
							bearerFormat: 'JWT',
							description: 'An `access_token` from the auth worker’s `POST /connect/token`.',
						},
					},
				},
			},
		})
	)
)

// The HTTP surface is a standard Hono app, exported by name so it can be mounted
// uniformly like every other worker (e.g. by a combined/facade worker). The cron
// that sweeps expired presence is exported alongside it.
export { app }

export const scheduled: ExportedHandlerScheduledHandler<Env> = (_controller, env, ctx) => {
	ctx.waitUntil(sweepExpiredPresence(env))
}

// Standalone entry: a Worker only runs `scheduled` when it's on the default export,
// so match keeps the object form the runtime requires to fire its `*/5 * * * *` cron.
export default withDatabase<Env>({ fetch: app.fetch, scheduled })
