import { env, SELF } from 'cloudflare:test'
import { beforeAll, expect, it } from 'vitest'

import { CURATED_LIST_SCHEMA_DDL, setListItems } from '@repo/domain'

const origin = 'https://discovery.example.com'
beforeAll(async () => {
	for (const sql of CURATED_LIST_SCHEMA_DDL) await env.DB.prepare(sql).run()
})

it('serves curated sizes and banners through page and bulk reads and invalidates stale ETags', async () => {
	const key = { creatorAccountId: 1, type: 1, name: 'staffpicks', accessibility: 1 }
	const sectionId = 'Rooms_StaffPicks_PlayHighlight'
	for (const [style, size] of [
		['large', 'all=highlight_scale_150'],
		['portrait', 'all=highlight_portrait'],
		['small', 'all=highlight_scale_75'],
		['standard', ''],
		['scale100', 'all=highlight_scale_100'],
		['fit4', 'all=highlight_fitperrow_4'],
		['fit5', 'all=highlight_fitperrow_5'],
		['fit6', 'all=highlight_fitperrow_6'],
	] as const) {
		await setListItems(env.DB, key, ['52'], style)
		for (const path of ['/sections/pagesource/PlayHighlight', `/sections/bulk?id=${sectionId}`]) {
			const rows = (await (await SELF.fetch(origin + path)).json()) as Array<{
				id: string
				displayMetadata: string
			}>
			expect(
				JSON.parse(rows.find((row) => row.id === sectionId)!.displayMetadata).sizePerPlatform
			).toBe(size)
		}
	}
	const before = await SELF.fetch(`${origin}/sections/pagesource/PlayHighlight`)
	await setListItems(env.DB, key, ['52'], 'banner')
	const fresh = await SELF.fetch(`${origin}/sections/pagesource/PlayHighlight`, {
		headers: { 'if-none-match': before.headers.get('etag')! },
	})
	expect(fresh.status).toBe(200)
	const rows = (await fresh.json()) as Array<Record<string, unknown>>
	expect(rows.find((row) => row.id === sectionId)).toMatchObject({
		sectionType: 6,
		source: 'Room',
		sourceMetadata: '52',
	})
	const bulk = (await (
		await SELF.fetch(`${origin}/sections/bulk?id=${sectionId}`)
	).json()) as Array<Record<string, unknown>>
	expect(bulk[0]).toMatchObject({ sectionType: 6, sourceMetadata: '52' })
	await setListItems(env.DB, key, [], 'banner')
	expect(await (await SELF.fetch(`${origin}/sections/bulk?id=${sectionId}`)).json()).toEqual([])
})
