/**
 * Ownership proofs for uploaded CDN blobs.
 *
 * The real Rec Room service returns a per-file `OwnershipProof` from an upload
 * (`RecNet.Storage/UploadFileResponseDTO.OwnershipProof`) and the client round-trips it into
 * a room save (`RecNet.Rooms.FileWithOwnershipProofDTO.OwnershipProof`). The save then
 * rejects a file whose proof does not match the caller. Without that check, anyone who learns
 * another creator's blob key (room reads disclose them, CDN reads are unauthenticated) can name
 * it in a save against their OWN room and become the apparent owner of the stolen content.
 *
 * A proof is `base64(HMAC-SHA256(JWT_SECRET, `${boundKey}:${accountId}`))`. `boundKey` is the
 * `<date>/<uuid>.<ext>` filename the `storage` worker returns and the client sends back verbatim,
 * NOT the R2 key with its subfolder — both workers have the filename directly, so there is no
 * subfolder to reconstruct and no risk of a mismatch. Forging a proof needs the shared signing
 * secret, so a scraped key cannot be claimed under a different account.
 *
 * Reuses the WebCrypto HMAC-SHA256 shape from r2-presign.ts.
 */

const encoder = new TextEncoder()

/** The signed message a proof covers: the file's own name bound to the account that uploaded it. */
function proofMessage(boundKey: string, accountId: number): string {
	return `${boundKey}:${accountId}`
}

async function hmacSha256(secret: string, message: string): Promise<ArrayBuffer> {
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	)
	return crypto.subtle.sign('HMAC', key, encoder.encode(message))
}

const toBase64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes)))

/**
 * The proof the `storage` worker hands back for a stored file. The client keeps it and sends it
 * in the room save; {@link verifyOwnershipProof} checks it there.
 */
export async function signOwnershipProof(
	secret: string,
	boundKey: string,
	accountId: number
): Promise<string> {
	return toBase64(await hmacSha256(secret, proofMessage(boundKey, accountId)))
}

/**
 * Whether `proof` is a proof THIS account was given for THIS file. A missing or malformed proof
 * is false, never a throw, so the save route can fall back to the R2 owner stamp. The compare is
 * constant-time over the recomputed proof, so a timing side channel does not leak it byte by byte.
 */
export async function verifyOwnershipProof(
	secret: string,
	proof: string | null | undefined,
	boundKey: string,
	accountId: number
): Promise<boolean> {
	if (typeof proof !== 'string' || proof === '') return false
	const expected = await signOwnershipProof(secret, boundKey, accountId)
	if (proof.length !== expected.length) return false
	let diff = 0
	for (let i = 0; i < expected.length; i++) diff |= proof.charCodeAt(i) ^ expected.charCodeAt(i)
	return diff === 0
}
