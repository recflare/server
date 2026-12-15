import type { HonoApp } from '@repo/hono-helpers'
import type { SharedHonoEnv, SharedHonoVariables } from '@repo/hono-helpers/src/types'

export type Env = SharedHonoEnv & {
	/** Maximum accepted binary upload size in bytes. */
	MAX_UPLOAD_BYTES?: string | number
	/**
	 * Maximum accepted Image (FileType 3) size in bytes — the website's picture upload.
	 * `RECFLARE_MAX_API_UPLOAD_BYTES` in the root `.env`: the knob that bounds the photos the
	 * game posts to `api`, read here so a picture has one limit whichever worker takes it.
	 * Never above MAX_UPLOAD_BYTES; unset or invalid, that limit stands.
	 */
	MAX_API_UPLOAD_BYTES?: string | number
	/**
	 * Largest single Studio source file `POST /upload/unityassets/presign` signs an upload for,
	 * in bytes (`RECFLARE_MAX_SOURCE_UPLOAD_BYTES`). Default 1 GiB, at most R2's 5 GiB `PUT`.
	 */
	MAX_SOURCE_UPLOAD_BYTES?: string | number
	// Shared Secrets Store binding for the HS256 JWT signing key. Resolve the value
	// with `await env.JWT_SECRET.get()`; all workers bind the same store so tokens
	// signed by `auth` verify here.
	JWT_SECRET: SecretsStoreSecret
	// Shared CDN R2 bucket (`recflare-cdn`, owned by the `cdn` worker). Client
	// uploads are written here under a per-FileType subfolder; the `cdn` worker
	// serves them back.
	CDN_ASSETS: R2Bucket
	// Shared `recflare` D1 database. This worker owns the `file` table on it: who uploaded
	// each file that came through here.
	DB: D1Database
	/**
	 * Cloudflare account id for the R2 S3 endpoint (`<id>.r2.cloudflarestorage.com`), which the
	 * developer video upload presigns against (src/video-upload.ts) — the one thing the
	 * `CDN_ASSETS` binding cannot supply. `RECFLARE_R2_ACCOUNT_ID` in the root `.env`. OPTIONAL:
	 * unset closes `POST /upload/video` (503).
	 */
	R2_ACCOUNT_ID?: string
	/**
	 * An R2 API token's access key id and secret, scoped to Object Read & Write on the CDN bucket
	 * — what signs the upload URL. Same account-level Secrets Store as JWT_SECRET; the bindings
	 * must resolve for the deploy, so an operator who wants no video uploads creates them with any
	 * placeholder value, which leaves the route closed.
	 */
	R2_ACCESS_KEY_ID: SecretsStoreSecret
	R2_SECRET_ACCESS_KEY: SecretsStoreSecret
	/**
	 * How far a ban reaches beyond the account it was handed to — the operator knob `match`
	 * and `auth` read (see `banEvasionMatch` in the api worker's bans-db.ts). Unset means
	 * both linked arms. Read here by every upload.
	 */
	BAN_EVASION_MATCH?: string
}

/** Variables can be extended */
export type Variables = SharedHonoVariables

export interface App extends HonoApp {
	Bindings: Env
	Variables: Variables
}
