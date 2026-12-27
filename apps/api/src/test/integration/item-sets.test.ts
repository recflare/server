import { adminSecretsStore, env, SELF } from 'cloudflare:test'
import { beforeAll, beforeEach, expect, it } from 'vitest'

import { AUDIT_LOG_SCHEMA_DDL, AVATAR_STUDIO_SCHEMA } from '@repo/domain'
import { generateToken } from '@repo/jwt'

import { ITEM_SET_SCHEMA_DDL } from '../../custom-avatar-item-sets-db'
import { SCHEMA_DDL } from '../../custom-avatar-items-db'

import type { Env } from '../../context'

declare module 'cloudflare:test' {
	interface ProvidedEnv extends Env {}
}

const base = 'https://example.com/api/customAvatarItems/v1'
const sets = base + '/itemsets'
const ids = [1, 2, 3, 4, 5].map((n) => `00000000-0000-4000-8000-00000000000${n}`)
const [red, blue, hidden, foreign, foreign2] = ids as [string, string, string, string, string]

async function headers(id = 42, roles = ['betastudio']): Promise<Record<string, string>> {
	return {
		Authorization: 'Bearer ' + (await generateToken(String(id), 'fixture', 0, 'test-key', roles)),
	}
}
const send = async (
	method: string,
	url: string,
	body?: unknown,
	auth?: Record<string, string>
): Promise<Response> =>
	SELF.fetch(url, {
		method,
		headers: { ...(auth ?? (await headers())), 'Content-Type': 'application/json' },
		body: body === undefined ? undefined : JSON.stringify(body),
	})

interface Served {
	Name: string
	CreatorAccountId: number
	CustomAvatarItems: Array<{
		CustomAvatarItemId: string
		CurrentSaves: Array<{ UnityAsset: string }>
	}>
}
const served = async (id: string, query = '') => {
	const res = await SELF.fetch(`${base}/${id}/itemset${query}`)
	expect(res.status).toBe(200)
	return res.json<Served>()
}
const cards = async (id: string) =>
	(await served(id)).CustomAvatarItems.map((i) => i.CustomAvatarItemId)

beforeAll(async () => {
	await adminSecretsStore(env.JWT_SECRET).create('test-key')
	for (const sql of [
		...SCHEMA_DDL,
		...ITEM_SET_SCHEMA_DDL,
		...AUDIT_LOG_SCHEMA_DDL,
		...AVATAR_STUDIO_SCHEMA,
	])
		await env.DB.prepare(sql).run()
	await env.DB.prepare("INSERT INTO avatar_studio_access VALUES (42,1,'now','now')").run()
})
beforeEach(async () => {
	await env.DB.prepare('DELETE FROM custom_avatar_item').run()
	await env.DB.prepare('DELETE FROM custom_avatar_item_set').run()
	await env.DB.prepare('DELETE FROM custom_avatar_item_set_item').run()
	for (const id of ids)
		await env.DB.prepare('INSERT INTO custom_avatar_item (data) VALUES (?)')
			.bind(
				JSON.stringify({
					CustomAvatarItemId: id,
					CreatorAccountId: id === foreign || id === foreign2 ? 43 : 42,
					Name: id,
					Price: 100,
					Accessibility: id === hidden ? 0 : 1,
					OutfitType: 101,
					PurchaseCurrencyType: 2,
					CurrentSaves: [{ BodyType: 0, UnityAsset: 'a.assetbundle', UnityAsset2: null }],
				})
			)
			.run()
})

it('serves the set in the creator’s order, without unpublished items', async () => {
	const made = await send('POST', sets, { Name: ' Tees ', ItemIds: [blue, hidden, red] })
	expect(await made.json()).toMatchObject({
		success: true,
		value: { Name: 'Tees', ItemIds: [blue, hidden, red] },
	})
	const set = await served(red.toUpperCase())
	expect(Object.keys(set)).toEqual(['Name', 'CreatorAccountId', 'CustomAvatarItems'])
	expect(set).toMatchObject({ Name: 'Tees', CreatorAccountId: 42 })
	expect(await cards(red)).toEqual([blue, red])
	const quest = await served(red, '?unityAssetTarget=2')
	expect(quest.CustomAvatarItems[0]!.CurrentSaves[0]!.UnityAsset).toBe('quest/a.assetbundle')
})

it('answers an empty set for an item in none', async () => {
	expect(await served(foreign)).toEqual({ Name: '', CreatorAccountId: 0, CustomAvatarItems: [] })
})

it('hides the set for private and deleted items, and hides a lone published item', async () => {
	await send('POST', sets, { Name: 'Tees', ItemIds: [red, blue, hidden] })
	const empty = { Name: '', CreatorAccountId: 0, CustomAvatarItems: [] }
	expect(await served(hidden)).toEqual(empty)
	await env.DB.prepare('DELETE FROM custom_avatar_item WHERE custom_avatar_item_id = ?')
		.bind(red)
		.run()
	expect(await served(red)).toEqual(empty)
	expect(await served(blue)).toEqual(empty)
})

it('moves an item to its newest set, edits and deletes', async () => {
	await send('POST', sets, { Name: 'One', ItemIds: [red, blue] })
	await send('POST', sets, { Name: 'Two', ItemIds: [red, hidden] })
	const list = async () =>
		(await (await send('GET', sets)).json<{ value: Array<{ Id: number; ItemIds: string[] }> }>())
			.value
	const [one, two] = await list()
	expect([one!.ItemIds, two!.ItemIds]).toEqual([[blue], [red, hidden]])
	const edit = { Name: 'One', ItemIds: [blue, red] }
	expect((await send('PUT', `${sets}/${one!.Id}`, edit)).status).toBe(200)
	expect(await cards(red)).toEqual([blue, red])
	expect((await send('DELETE', `${sets}/${one!.Id}`)).status).toBe(200)
	expect(await cards(red)).toEqual([])
	expect((await list()).map((s) => s.Id)).toEqual([two!.Id])
})

it('needs avatar access, and only touches the caller’s own items and sets', async () => {
	const body = { Name: 'Tees', ItemIds: [red, blue] }
	expect((await SELF.fetch(sets)).status).toBe(401)
	expect((await send('POST', sets, body, await headers(42, ['gameClient']))).status).toBe(403)
	// Consumables alone do not grant access to item sets.
	await env.DB.prepare('UPDATE avatar_studio_access SET flags=8 WHERE account_id=42').run()
	expect((await send('GET', sets)).status).toBe(403)
	await env.DB.prepare('UPDATE avatar_studio_access SET flags=1 WHERE account_id=42').run()
	expect((await send('POST', sets, { ...body, ItemIds: [red, foreign] })).status).toBe(403)
	const { value } = await (await send('POST', sets, body)).json<{ value: { Id: number } }>()
	const other = await headers(43, ['artteam'])
	const theirs = { Name: 'Mine now', ItemIds: [foreign, foreign2] }
	expect((await send('PUT', `${sets}/${value.Id}`, theirs, other)).status).toBe(404)
	expect((await send('DELETE', `${sets}/${value.Id}`, undefined, other)).status).toBe(404)
	expect(await cards(red)).toEqual([red, blue])
})

it('refuses a bad name or item list', async () => {
	for (const body of [
		null,
		{ Name: ' ', ItemIds: [red, blue] },
		{ Name: 'x'.repeat(65), ItemIds: [red, blue] },
		{ Name: 'x', ItemIds: [red, red] },
		{ Name: 'x', ItemIds: [red, 7] },
	])
		expect((await send('POST', sets, body)).status).toBe(400)
})
