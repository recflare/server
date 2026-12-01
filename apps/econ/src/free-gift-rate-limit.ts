/** Best-effort edge-cache cooldown, with an in-isolate guard for concurrent sends. */
export const freeGiftCooldowns = new Map<number, number>()
const COOLDOWN_MS = 24 * 60 * 60 * 1000

export const freeGiftCacheKey = (accountId: number, origin: string) =>
	new Request(new URL(`/__free-gift-rate-limit/${accountId}`, origin).href)

export async function reserveFreeGift(accountId: number, origin: string): Promise<number> {
	const now = Date.now()
	for (const [id, expiresAt] of freeGiftCooldowns) {
		if (expiresAt <= now) freeGiftCooldowns.delete(id)
	}
	const existing = freeGiftCooldowns.get(accountId)
	if (existing !== undefined) return Math.ceil((existing - now) / 1000)
	const expiresAt = now + COOLDOWN_MS
	freeGiftCooldowns.set(accountId, expiresAt)
	try {
		const key = freeGiftCacheKey(accountId, origin)
		const cached = await caches.default.match(key)
		const cachedExpiry = cached ? Number(await cached.text()) : 0
		if (cachedExpiry > now) {
			freeGiftCooldowns.set(accountId, cachedExpiry)
			return Math.ceil((cachedExpiry - now) / 1000)
		}
		await caches.default.put(
			key,
			new Response(String(expiresAt), { headers: { 'Cache-Control': 'public, max-age=86400' } })
		)
		return 0
	} catch (error) {
		freeGiftCooldowns.delete(accountId)
		throw error
	}
}

export async function releaseFreeGift(accountId: number, origin: string): Promise<void> {
	freeGiftCooldowns.delete(accountId)
	await caches.default.delete(freeGiftCacheKey(accountId, origin))
}
