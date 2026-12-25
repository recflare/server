import type { HonoApp } from '@repo/hono-helpers'
import type { SharedHonoEnv, SharedHonoVariables } from '@repo/hono-helpers/src/types'
// Type-only import (erased at build) of the DO class owned by the `notify`
// worker, so the cross-worker RPC stub is fully typed.
import type { NotificationsHub } from '../../notify/src/notifications-hub'

export type Env = SharedHonoEnv & {
	// Shared Secrets Store binding for the HS256 JWT signing key. Resolve the value
	// with `await env.JWT_SECRET.get()`; all workers bind the same store so tokens
	// signed by `auth` verify here.
	JWT_SECRET: SecretsStoreSecret
	/**
	 * The `econ` worker, over a service binding. `POST /api/avatar/v2/gifts/generate` (the quest
	 * podium's box) is called on this host but granted by `econ`, which owns the inventory and
	 * the gift boxes — so it is forwarded there. Unbound, the route answers its old token gift.
	 */
	ECON?: Fetcher
	/**
	 * Base domain the share-link URL is derived from, e.g. `rec.example.com`.
	 * Injected at deploy time via `--var DOMAIN`; defaults in `wrangler.jsonc`
	 * for local dev and tests.
	 */
	DOMAIN: string
	/**
	 * Maximum accepted size of each API-owned image upload, in bytes —
	 * `RECFLARE_MAX_API_UPLOAD_BYTES` in the root `.env`, which reaches a worker with the
	 * prefix stripped like every other knob. (It was once read under the prefixed name,
	 * which only `wrangler.jsonc` ever set: the operator's value arrived and was ignored.)
	 * `storage` reads the same var for its own Image uploads.
	 */
	MAX_API_UPLOAD_BYTES?: string
	/**
	 * The client builds `/api/versioncheck/v4` answers "current" for, as a comma-separated
	 * list of builds (`20230414,20250718`), or `off` for none. Unset means the default
	 * `SUPPORTED_GAME_VERSIONS` in @repo/domain. Set for every worker from the root `.env`
	 * (`RECFLARE_SUPPORTED_GAME_VERSIONS`), so `auth` refuses a token to exactly the builds
	 * this flags for an update. Read through `supportedGameBuilds`, which also folds in
	 * every build under rollout (below).
	 */
	SUPPORTED_GAME_VERSIONS?: string
	/**
	 * The builds under staged rollout (`RECFLARE_ROLLOUT_GAME_VERSIONS`), same format;
	 * `off` ends the rollout. Unset means the default `ROLLOUT_GAME_VERSIONS` in
	 * @repo/domain. A rollout build is always "current" here — it is `auth` that decides who
	 * may sign in on it — so the version check never sends a supporter to update.
	 */
	ROLLOUT_GAME_VERSIONS?: string
	// Shared rooms database (schema/migrations owned by the `rooms` worker). Used
	// read-only here to resolve room roles for `/api/rooms/v1/verifyRole`.
	DB: D1Database
	// Image bucket (shared with the `img` worker, which serves objects back by
	// key). Uploaded saved images are written here.
	IMAGES: R2Bucket
	// Shared CDN bucket (owned by the `cdn` worker, written by `storage`). Read
	// here only to hash an invention's uploaded data blob under `invention/`.
	CDN_ASSETS: R2Bucket
	/**
	 * The per-player settings map the `playersettings` worker owns (`player:<id>` → JSON
	 * `{ key: value }`). Read and written here by
	 * `GET|PUT /api/players/v1/playerPhotoTaggingSetting`: the photo-tagging preference is
	 * one key (`playerPhotoTaggingSetting`) in that shared bag, not a store of its own, so
	 * the write MERGES — see `writePhotoTaggingSetting`.
	 */
	RECFLARE_PLAYER_SETTINGS: KVNamespace
	// SignalR notifications hub (DO owned by the `notify` worker). Bound here to
	// push RelationshipChanged notifications when a player's relationship changes.
	RECFLARE_NOTIFICATIONS_HUB: DurableObjectNamespace<NotificationsHub>
	/**
	 * How far a ban reaches beyond the account it was handed to — the operator knob `match`
	 * and `auth` read (see `banEvasionMatch` in bans-db.ts). Unset means both linked arms.
	 * Read here by the saved-image upload.
	 */
	BAN_EVASION_MATCH?: string
}

/** Variables can be extended */
export type Variables = SharedHonoVariables

export interface App extends HonoApp {
	Bindings: Env
	Variables: Variables
}
