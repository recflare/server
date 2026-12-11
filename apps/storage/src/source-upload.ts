import { presignUrl } from './r2-presign'

import type { R2UploadConfig } from './video-upload'

/**
 * Studio source files sent straight to R2. `POST /upload/unityassets` takes every source file in
 * one multipart request, so a project hits the Worker's request and memory limits. The patched
 * Studio SDK instead asks `POST /upload/unityassets/presign` for one presigned `PUT` per file and
 * sends each file to the CDN bucket itself; the bytes never pass through a Worker.
 *
 * Objects land under the same content-addressed key the multipart route writes
 * (`unityasset/<name>`, see {@link sourceFileName}), so everything that reads sources — the
 * manifest, cloud builds — is unchanged. Each URL is bound to the file's SHA-256 and length, so
 * R2 refuses any other bytes: nobody can store different content under a name derived from
 * someone else's file.
 */

/** How long a presigned source upload stays valid. Large projects upload one file at a time. */
export const SOURCE_UPLOAD_TTL_SECONDS = 3600

/** The largest single source file accepted by default (R2's single `PUT` ceiling is 5 GiB). */
export const DEFAULT_MAX_SOURCE_FILE_BYTES = 1024 * 1024 * 1024

/** Above R2's single-`PUT` limit a file cannot be sent this way at all. */
const R2_MAX_PUT_BYTES = 5 * 1024 * 1024 * 1024 - 1

/** Files one presign request may name. Signing is local CPU work; no subrequests are made. */
export const MAX_SOURCE_FILES_PER_REQUEST = 10_000

/** The bucket `CDN_ASSETS` is bound to; see video-upload.ts. */
const CDN_BUCKET = 'recflare-cdn'

/**
 * A source file's stored name: its SHA-256 read as an unsigned little-endian integer, written in
 * base 36, padded to 50 digits, first 40 characters. That is the SDK's own algorithm — its source
 * manifest names each file this way before upload, so a different name would not round-trip.
 */
export function sourceFileName(sha256: Uint8Array): string {
	return sha256
		.reduceRight((n, byte) => n * 256n + BigInt(byte), 0n)
		.toString(36)
		.padStart(50, '0')
		.slice(0, 40)
}

/** The configured per-file cap, clamped to what one R2 `PUT` can hold. */
export function maxSourceFileBytes(value: unknown): number {
	const n = typeof value === 'number' ? value : Number.parseInt(String(value ?? ''), 10)
	if (!Number.isSafeInteger(n) || n <= 0) return DEFAULT_MAX_SOURCE_FILE_BYTES
	return Math.min(n, R2_MAX_PUT_BYTES)
}

/** One file the SDK is about to upload, as validated from the request. */
export interface SourceUploadPlan {
	name: string
	/** Base64 SHA-256, exactly as R2's `x-amz-checksum-sha256` header carries it. */
	hash: string
	size: number
}

/**
 * Validate the request body. The SDK sends its own `UploadFileResponseDTO` list: `Hash` is the
 * file's base64 SHA-256 and `OwnershipProof` its length in bytes (the DTO has no size field, and
 * reusing it keeps the SDK patch free of new types). Answers the plans in request order, or an
 * error message.
 */
export function planSourceUploads(
	body: unknown,
	maxFileBytes: number
): { plans: SourceUploadPlan[] } | { error: string; status: 400 | 413 } {
	if (!Array.isArray(body) || body.length === 0)
		return { error: 'Expected a non-empty array of files.', status: 400 }
	if (body.length > MAX_SOURCE_FILES_PER_REQUEST)
		return { error: `At most ${MAX_SOURCE_FILES_PER_REQUEST} files per request.`, status: 400 }
	const plans: SourceUploadPlan[] = []
	for (const entry of body) {
		const record = (entry ?? {}) as Record<string, unknown>
		const hash = typeof record.Hash === 'string' ? record.Hash : ''
		let digest: Uint8Array
		try {
			digest = Uint8Array.from(atob(hash), (ch) => ch.charCodeAt(0))
		} catch {
			return { error: 'Each file needs its base64 SHA-256 in Hash.', status: 400 }
		}
		if (digest.length !== 32)
			return { error: 'Each file needs its base64 SHA-256 in Hash.', status: 400 }
		const size =
			typeof record.OwnershipProof === 'string' && /^\d{1,13}$/.test(record.OwnershipProof)
				? Number(record.OwnershipProof)
				: Number.NaN
		if (!Number.isSafeInteger(size) || size < 0)
			return { error: 'Each file needs its length in bytes in OwnershipProof.', status: 400 }
		if (size > maxFileBytes)
			return { error: `A source file exceeds the ${maxFileBytes}-byte limit.`, status: 413 }
		plans.push({ name: sourceFileName(digest), hash: btoa(String.fromCharCode(...digest)), size })
	}
	return { plans }
}

/**
 * A presigned `PUT` for one source file. The signature covers its length and its SHA-256
 * checksum, so R2 stores exactly the bytes that were declared or nothing.
 */
export function presignSourceUpload(config: R2UploadConfig, plan: SourceUploadPlan): Promise<string> {
	return presignUrl({
		method: 'PUT',
		host: `${config.accountId}.r2.cloudflarestorage.com`,
		path: `/${CDN_BUCKET}/unityasset/${plan.name}`,
		region: 'auto',
		accessKeyId: config.accessKeyId,
		secretAccessKey: config.secretAccessKey,
		expiresIn: SOURCE_UPLOAD_TTL_SECONDS,
		headers: {
			'content-length': String(plan.size),
			'x-amz-checksum-sha256': plan.hash,
		},
	})
}
