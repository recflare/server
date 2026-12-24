import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import { featuredRows } from './home'
import { pickInvention } from './invention'
import { asInteraction, clearedMessage } from './room'
import { gameLinkTarget, matchSiteRoute } from './routes'
import SiteApp from './SiteApp'

/** What a route answers when the server has no such API: the site's own HTML page. */
const HTML = { text: '<!doctype html><html><body>RecFlare</body></html>' }

const ROOM = {
	RoomId: 5,
	Name: 'Lounge',
	CreatorAccountId: 7,
	Accessibility: 1,
	Stats: { VisitCount: 10, CheerCount: 3, FavoriteCount: 1 },
}

describe('game share links', () => {
	it('maps the addresses the game hands out to this site', () => {
		expect(gameLinkTarget('/d/room/Lounge')).toBe('/rooms/Lounge')
		expect(gameLinkTarget('/user/tester')).toBe('/u/tester')
		expect(gameLinkTarget('/event/12')).toBe('/events/12')
		expect(gameLinkTarget('/d/event/12/')).toBe('/events/12')
		expect(gameLinkTarget('/rooms/Lounge')).toBeNull()
		expect(matchSiteRoute('/user/a%20b', '?tab=rooms')).toEqual({
			page: 'redirect',
			to: '/u/a%20b?tab=rooms',
		})
		expect(matchSiteRoute('/image/41')).toEqual({ page: 'image', id: 41 })
		expect(matchSiteRoute('/d/store/invention/9')).toEqual({ page: 'invention', id: 9 })
	})

	it('replaces the address without a history entry', async () => {
		mockFetch(() => undefined)
		const before = window.history.length
		renderWith(<SiteApp />, { path: '/d/room/Lounge' })
		await waitFor(() => expect(window.location.pathname).toBe('/rooms/Lounge'))
		expect(window.history.length).toBe(before)
	})
})

describe('home (featured rooms and optional sections)', () => {
	it('reads the featured row defensively', () => {
		expect(featuredRows({ title: 'Staff picks', rooms: [{ roomId: 1, name: 'A' }, null] })).toEqual(
			{ title: 'Staff picks', rooms: [{ roomId: 1, name: 'A' }] }
		)
		expect(featuredRows({})).toEqual({ title: null, rooms: [] })
	})

	it("shows the staff picks under the server's title", async () => {
		const calls = mockFetch(({ url }) => {
			if (url === '/api/featured-rooms')
				return {
					json: { title: 'Staff picks', rooms: [{ roomId: 5, name: 'Lounge', imageName: null }] },
				}
			return HTML
		})
		renderWith(<SiteApp />, { path: '/' })
		expect(await screen.findByText('Staff picks')).toBeInTheDocument()
		expect(screen.getByRole('link', { name: /\^Lounge/ })).toHaveAttribute('href', '/rooms/Lounge')
		expect(calls.some((c) => c.url.startsWith('/api/home/featured-rooms'))).toBe(false)
	})

	it('draws no error box when the optional home APIs are missing', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === '/api/featured-rooms') return { status: 500, json: { error: 'boom' } }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/' })
		await waitFor(() => expect(calls.some((c) => c.url === '/api/featured-rooms')).toBe(true))
		// the card shows while the call is out, and goes once it fails
		await waitFor(() => expect(screen.queryByText('Featured rooms')).not.toBeInTheDocument())
		expect(screen.queryByRole('alert')).not.toBeInTheDocument()
	})
})

describe('photo page /image/<id>', () => {
	const IMAGE = {
		Id: 41,
		ImageName: 'p.jpg',
		Accessibility: 0,
		AccessibilityLocked: false,
		PlayerId: 7,
		TaggedPlayerIds: [],
		RoomId: null,
		CreatedAt: '2026-10-14T10:00:00Z',
		Description: 'Sunset',
		CheerCount: 2,
	}

	it('lets the owner make a photo public, then delete it after a confirm', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/images/v6/41`) return { json: IMAGE }
			if (url === `${HOSTS.api}/api/images/v2/modifyaccessibility`)
				return { json: { success: true } }
			if (url === `${HOSTS.api}/api/images/v1/deletesaved`) return { json: { success: true } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/image/41', session: signedIn([]) })
		expect(await screen.findByText('Sunset')).toBeInTheDocument()
		expect(
			calls.find((c) => c.url === `${HOSTS.api}/api/images/v6/41`)!.headers.Authorization
		).toMatch(/^Bearer /)

		await user.click(screen.getByRole('button', { name: 'Make public' }))
		expect(await screen.findByText('Anyone can see this photo now.')).toBeInTheDocument()
		expect(
			calls.find((c) => c.url === `${HOSTS.api}/api/images/v2/modifyaccessibility`)!.body
		).toEqual({ ImageName: 'p.jpg', Accessibility: 1 })
		expect(screen.getByRole('button', { name: 'Make private' })).toBeInTheDocument()

		await user.click(screen.getByRole('button', { name: 'Delete' }))
		const dialog = await screen.findByRole('alertdialog')
		expect(calls.some((c) => c.url.endsWith('/deletesaved'))).toBe(false)
		await user.click(within(dialog).getByRole('button', { name: 'Delete photo' }))
		expect(await screen.findByText('The photo was deleted.')).toBeInTheDocument()
		const del = calls.find((c) => c.url === `${HOSTS.api}/api/images/v1/deletesaved`)!
		expect(del.method).toBe('POST')
		expect(del.body).toEqual({ ImageName: 'p.jpg' })
	})

	it('lets staff delete a private photo that is not theirs', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/images/v6/41`)
				return { json: { ...IMAGE, Accessibility: 0, PlayerId: 2 } }
			if (url === `${HOSTS.api}/api/images/v1/deletesaved`) return { json: { success: true } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: '/image/41',
			session: signedIn(['moderator'], { accountId: 8 }),
		})
		await user.click(await screen.findByRole('button', { name: 'Delete photo' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Delete photo' }))
		expect(await screen.findByText('The photo was deleted.')).toBeInTheDocument()
		expect(calls.find((c) => c.url.endsWith('/deletesaved'))!.body).toEqual({ ImageName: 'p.jpg' })
	})

	it("shows someone else's public photo without the owner controls", async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/images/v6/41`
				? { json: { ...IMAGE, Accessibility: 1, PlayerId: 2 } }
				: undefined
		)
		renderWith(<SiteApp />, { path: '/image/41', session: signedIn([]) })
		expect(await screen.findByText('Sunset')).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: /Make (public|private)/ })).not.toBeInTheDocument()
	})

	it('says there is no photo for a 404', async () => {
		mockFetch(() => undefined)
		renderWith(<SiteApp />, { path: '/image/41' })
		expect(await screen.findByText(/This photo is private or doesn't exist/)).toBeInTheDocument()
	})
})

describe('my photos', () => {
	it('makes a photo private from the open photo', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/images/v4/player/7`)
				return {
					json: [
						{
							SavedImageId: 1,
							ImageName: 'a.jpg',
							Accessibility: 1,
							CreatedAt: '2026-10-20T10:00:00Z',
						},
					],
				}
			if (url === `${HOSTS.api}/api/images/v2/modifyaccessibility`)
				return { json: { success: true } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/account/photos', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Open photo' }))
		const dialog = await screen.findByRole('dialog')
		await user.click(within(dialog).getByRole('button', { name: 'Make private' }))
		expect(await within(dialog).findByRole('button', { name: 'Make public' })).toBeInTheDocument()
		expect(
			calls.find((c) => c.url === `${HOSTS.api}/api/images/v2/modifyaccessibility`)!.body
		).toEqual({ ImageName: 'a.jpg', Accessibility: 0 })
	})
})

describe('room page interactions and owner tools', () => {
	it('reads an interaction answer', () => {
		expect(asInteraction({ Cheered: true, Favorited: false })).toEqual({
			Cheered: true,
			Favorited: false,
		})
		expect(asInteraction({})).toBeNull()
	})

	it('cheers with PUT and un-favourites with DELETE, moving the counts', async () => {
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: ROOM }
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [] }
			if (url === `${HOSTS.rooms}/rooms/5/interactionby/me`)
				return { json: { Cheered: false, Favorited: true } }
			if (url === `${HOSTS.rooms}/rooms/5/interactionby/me/cheer` && method === 'PUT')
				return { json: { Cheered: true, Favorited: true } }
			if (url === `${HOSTS.rooms}/rooms/5/interactionby/me/favorite` && method === 'DELETE')
				return { json: { Cheered: true, Favorited: false } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn([], { accountId: 9 }) })
		const cheer = await screen.findByRole('button', { name: '3 cheers' })
		expect(cheer).toHaveAttribute('aria-pressed', 'false')
		await user.click(cheer)
		expect(await screen.findByRole('button', { name: '4 cheers' })).toHaveAttribute(
			'aria-pressed',
			'true'
		)
		await user.click(screen.getByRole('button', { name: '1 favourite' }))
		expect(await screen.findByRole('button', { name: '0 favourites' })).toHaveAttribute(
			'aria-pressed',
			'false'
		)
		expect(calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.url}`)).toEqual([
			`PUT ${HOSTS.rooms}/rooms/5/interactionby/me/cheer`,
			`DELETE ${HOSTS.rooms}/rooms/5/interactionby/me/favorite`,
		])
	})

	it('shows plain counts signed out', async () => {
		const calls = mockFetch(({ url }) =>
			url === `${HOSTS.rooms}/rooms?id=5` ? { json: ROOM } : undefined
		)
		renderWith(<SiteApp />, { path: '/rooms/5' })
		expect(await screen.findByText('3 cheers')).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: '3 cheers' })).not.toBeInTheDocument()
		expect(calls.some((c) => c.url.includes('interactionby'))).toBe(false)
	})

	it('lets the owner switch anticheat and clear the instances', async () => {
		const owned = { ...ROOM, hasAnticheat: false, SubRooms: [] }
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: owned }
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [owned] }
			if (url === `${HOSTS.rooms}/rooms/5/anticheat`)
				return { json: { success: true, error: '', value: { RoomId: 5, hasAnticheat: true } } }
			if (url === 'https://match.test/room/5/instances/clear')
				return { json: { deleted: [1, 2], players: [{ playerId: 3, roomInstanceId: 8 }] } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn([]) })
		const toggle = await screen.findByRole('switch', { name: 'Anticheat in this room' })
		await user.click(toggle)
		expect(await screen.findByText('Anticheat is on.')).toBeInTheDocument()
		const put = calls.find((c) => c.url === `${HOSTS.rooms}/rooms/5/anticheat`)!
		expect(put.method).toBe('PUT')
		expect(put.body).toEqual({ enabled: 'true' })

		await user.click(await screen.findByRole('button', { name: 'Clear instances' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Clear instances' }))
		expect(
			await screen.findByText(
				'Cleared 2 instances of ^Lounge. Moved 1 player into a fresh instance.'
			)
		).toBeInTheDocument()
		const clear = calls.find((c) => c.url === 'https://match.test/room/5/instances/clear')!
		expect(clear.method).toBe('POST')
		expect(clear.headers.Authorization).toMatch(/^Bearer /)
	})

	it('links the owner straight to a save on the CDN, which answers no CORS', async () => {
		const owned = {
			...ROOM,
			SubRooms: [
				{
					SubRoomId: 7,
					Name: 'Home',
					Accessibility: 1,
					DataBlob: '2026-01-02/sub.room',
					CurrentSave: { SubRoomDataSaveId: 3, DataBlob: '2026-01-02/save.room' },
				},
			],
		}
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: owned }
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [owned] }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn([]) })
		await screen.findByText('Save DataBlob')
		// the site's own Download page is linked from the nav too
		const links = screen
			.getAllByRole('link', { name: 'Download' })
			.filter((a) => a.getAttribute('href') !== '/download')
		expect(links.map((a) => a.getAttribute('href'))).toEqual([
			`${HOSTS.cdn}/room/2026-01-02/save.room`,
			`${HOSTS.cdn}/room/2026-01-02/sub.room`,
		])
		for (const a of links) expect(a).toHaveAttribute('download')
		// jsdom doesn't follow the link; the page must not fetch the bytes itself
		await user.click(links[0]!)
		expect(calls.some((c) => c.url.startsWith(HOSTS.cdn))).toBe(false)
	})

	it('lets the owner open the public page and come back to the editor', async () => {
		const owned = { ...ROOM, hasAnticheat: false, SubRooms: [] }
		mockFetch(({ url }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5` || url === `${HOSTS.rooms}/rooms?name=Lounge`)
				return { json: owned }
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [owned] }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn([]) })
		await user.click(await screen.findByRole('link', { name: 'View room page' }))
		const edit = await screen.findByRole('link', { name: 'Edit room' })
		expect(screen.queryByRole('switch', { name: 'Anticheat in this room' })).toBeNull()
		await user.click(edit)
		expect(
			await screen.findByRole('switch', { name: 'Anticheat in this room' })
		).toBeInTheDocument()
	})

	it("opens the owner's own private room, which the public lookup refuses", async () => {
		const owned = { ...ROOM, Accessibility: 0, SubRooms: [] }
		mockFetch(({ url }) => {
			// the public lookups 404 for a private room
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [owned] }
			return undefined
		})
		const { unmount } = renderWith(<SiteApp />, { path: '/rooms/Lounge', session: signedIn([]) })
		expect(
			await screen.findByRole('switch', { name: 'Anticheat in this room' })
		).toBeInTheDocument()
		unmount()
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn([]) })
		expect(
			await screen.findByRole('switch', { name: 'Anticheat in this room' })
		).toBeInTheDocument()
	})

	it('still says a private room is private to someone who does not own it', async () => {
		mockFetch(({ url }) => (url === `${HOSTS.rooms}/rooms/ownedby/me` ? { json: [] } : undefined))
		renderWith(<SiteApp />, { path: '/rooms/Lounge', session: signedIn([]) })
		expect(
			await screen.findByText(/private or doesn't exist|Couldn't load this room/)
		).toBeInTheDocument()
	})

	it('lets staff rename a room they do not own', async () => {
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: ROOM }
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [] }
			if (url === `${HOSTS.rooms}/rooms/5/name` && method === 'PUT')
				return { json: { Success: true } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn(['moderator']) })
		const field = await screen.findByLabelText('Room name')
		await user.clear(field)
		await user.type(field, 'Tidy Name')
		await user.click(screen.getByRole('button', { name: 'Save name' }))
		expect(await screen.findByText('Room name saved.')).toBeInTheDocument()
		const put = calls.find((c) => c.url === `${HOSTS.rooms}/rooms/5/name`)!
		expect(put.body).toEqual({ name: 'Tidy Name' })
	})

	describe("staff on someone else's private room", () => {
		const PRIVATE = {
			...ROOM,
			CreatorAccountId: 2,
			Accessibility: 0,
			SubRooms: [
				{
					SubRoomId: 11,
					Name: 'Home',
					Accessibility: 0,
					MaxPlayers: 8,
					StagedSubRoomDataSaveId: null as number | null,
					CurrentSave: {
						SubRoomDataSaveId: 90,
						DataBlob: '2026-01-02/save.room',
						UnityAssetId: 'build-1',
						ReferencedUnityAssetIds: ['ref-1'],
						CreatedAt: '2026-01-02T00:00:00Z',
					},
				},
			],
		}
		/** `rooms`: the name lookup answers a private room only to a caller with a token. */
		const api = (room = PRIVATE) =>
			mockFetch(({ url, method, headers }) => {
				if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: room }
				if (url === `${HOSTS.rooms}/rooms?name=Lounge`)
					return { json: headers.Authorization ? room : {} }
				if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [] }
				if (url === `${HOSTS.rooms}/rooms/5/subrooms/11/saves/95`)
					return { json: { UnityAssetId: 'build-2', ReferencedUnityAssetIds: ['ref-2'] } }
				if (url === `${HOSTS.storage}/upload`) return { json: { filename: 'new.room' } }
				if (url === `${HOSTS.rooms}/rooms/5/subrooms/11/data` && method === 'POST')
					return { json: { success: true, value: { room } } }
				return undefined
			})

		it.each(['/rooms/Lounge', '/rooms/5'])(
			'opens %s for staff, with a way to edit it',
			async (path) => {
				api()
				renderWith(<SiteApp />, { path, session: signedIn(['developer']) })
				expect(await screen.findByRole('link', { name: 'Edit room' })).toHaveAttribute(
					'href',
					'/rooms/Lounge?view=edit'
				)
				expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Lounge')
			}
		)

		it.each(['/rooms/Lounge', '/rooms/5', '/rooms/5?view=edit'])(
			'keeps %s from a plain player',
			async (path) => {
				api()
				renderWith(<SiteApp />, { path, session: signedIn([]) })
				expect(await screen.findByText(/private or doesn't exist/)).toBeInTheDocument()
				expect(screen.queryByText('Save DataBlob')).toBeNull()
			}
		)

		it('shows staff the subrooms and their saves', async () => {
			api()
			renderWith(<SiteApp />, {
				path: '/rooms/Lounge?view=edit',
				session: signedIn(['moderator']),
			})
			expect(await screen.findByText("This isn't your room")).toBeInTheDocument()
			expect(screen.getByText('Save DataBlob')).toBeInTheDocument()
			expect(screen.getByText(/Published save #90/)).toBeInTheDocument()
			expect(screen.queryByRole('link', { name: 'My rooms' })).toBeNull()
		})

		it.each([
			['published', null, 'build-1', 'ref-1'],
			['staged', 95, 'build-2', 'ref-2'],
		])(
			'keeps the Studio build of the %s save when replacing a scene',
			async (_, staged, build, ref) => {
				const calls = api({
					...PRIVATE,
					SubRooms: [{ ...PRIVATE.SubRooms[0]!, StagedSubRoomDataSaveId: staged }],
				})
				const user = userEvent.setup()
				renderWith(<SiteApp />, { path: '/rooms/5?view=edit', session: signedIn(['developer']) })
				const file = new File(['scene'], 'a.room')
				// jsdom's File has no arrayBuffer
				file.arrayBuffer = async () => new TextEncoder().encode('scene').buffer as ArrayBuffer
				await user.upload(await screen.findByLabelText(/Scene file/), file)
				await user.click(screen.getByRole('button', { name: 'Upload scene' }))
				await screen.findByText(/The new scene is live now/)
				const save = calls.find((c) => c.url.endsWith('/subrooms/11/data'))!
				expect(save.body).toMatchObject({
					UnityAssetId: build,
					ReferencedUnityAssetIds: [ref],
					AutoPublish: true,
				})
			}
		)
	})

	it('shows a dorm to its owner and staff only, even when it is unlisted', async () => {
		const dorm = { ...ROOM, Name: "@tester's Dorm", Accessibility: 2, IsDorm: true }
		mockFetch(({ url }) => {
			if (url.startsWith(`${HOSTS.rooms}/rooms?name=`)) return { json: dorm }
			// the owner's own list leaves dorms out
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [] }
			return undefined
		})
		const path = '/rooms/%40tester%27s%20Dorm'
		const visitors = [undefined, signedIn([], { accountId: 8 })]
		for (const session of visitors) {
			const { unmount } = renderWith(<SiteApp />, { path, session })
			expect(await screen.findByText(/private or doesn't exist/)).toBeInTheDocument()
			unmount()
		}
		for (const session of [signedIn([]), signedIn(['moderator'], { accountId: 8 })]) {
			const { unmount } = renderWith(<SiteApp />, { path, session })
			expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent('Dorm')
			unmount()
		}
	})

	it('does not offer a rename to a plain player', async () => {
		mockFetch(({ url }) => {
			if (url === `${HOSTS.rooms}/rooms?id=5`) return { json: ROOM }
			if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: [] }
			return undefined
		})
		renderWith(<SiteApp />, { path: '/rooms/5', session: signedIn([]) })
		await screen.findByRole('heading', { level: 1 })
		expect(screen.queryByLabelText('Room name')).toBeNull()
	})

	it('words a clear', () => {
		expect(clearedMessage('^A', { deleted: [], players: [] })).toBe('^A had no instances.')
		expect(clearedMessage('^A', { deleted: [1], players: [{}] })).toBe(
			"Cleared 1 instance of ^A. 1 player couldn't be moved."
		)
	})
})

describe('invention page /d/store/invention/<id>', () => {
	const INV = {
		InventionId: 9,
		CreatorPlayerId: 2,
		Name: 'Jetpack',
		Description: 'Flies.',
		Price: 0,
		IsPublished: false,
		NumDownloads: 4,
		CheerCount: 1,
	}

	it('keeps unpublished inventions to staff', () => {
		expect(pickInvention([INV], 9, false)).toBeNull()
		expect(pickInvention([INV], 9, true)).toEqual(INV)
		expect(pickInvention({}, 9, true)).toBeNull()
	})

	it('hides an unpublished invention from a visitor', async () => {
		const calls = mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/inventions/v2/batch?id=9` ? { json: [INV] } : undefined
		)
		renderWith(<SiteApp />, { path: '/d/store/invention/9' })
		expect(await screen.findByText(/This invention isn't published/)).toBeInTheDocument()
		expect(calls[0]!.headers.Authorization).toBeUndefined()
	})

	it('lets staff see and delete an unpublished invention after a confirm', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/inventions/v2/batch?id=9`) return { json: [INV] }
			if (url === `${HOSTS.api}/api/inventions/v2/delete`) return { json: { Success: true } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/d/store/invention/9', session: signedIn(['moderator']) })
		expect(await screen.findByRole('heading', { name: 'Jetpack' })).toBeInTheDocument()
		expect(screen.getByText('Unpublished. Only staff can see it.')).toBeInTheDocument()
		expect(
			calls.find((c) => c.url.includes('/inventions/v2/batch'))!.headers.Authorization
		).toMatch(/^Bearer /)
		await user.click(screen.getByRole('button', { name: 'Delete invention' }))
		const dialog = await screen.findByRole('alertdialog')
		expect(calls.some((c) => c.url.endsWith('/inventions/v2/delete'))).toBe(false)
		await user.click(within(dialog).getByRole('button', { name: 'Delete invention' }))
		expect(await screen.findByText('Jetpack was deleted.')).toBeInTheDocument()
		expect(calls.find((c) => c.url.endsWith('/inventions/v2/delete'))!.body).toEqual({
			InventionId: 9,
		})
	})

	it('shows an in-band refusal inside the dialog', async () => {
		mockFetch(({ url }) => {
			if (url === `${HOSTS.api}/api/inventions/v2/batch?id=9`)
				return { json: [{ ...INV, IsPublished: true }] }
			if (url === `${HOSTS.api}/api/inventions/v2/delete`)
				return { json: { Success: false, Error: 'Not allowed.' } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/d/store/invention/9', session: signedIn(['developer']) })
		await user.click(await screen.findByRole('button', { name: 'Delete invention' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Delete invention' }))
		expect(await within(dialog).findByText('Not allowed.')).toBeInTheDocument()
	})
})

describe('custom avatar item publish', () => {
	const ITEM = {
		CustomAvatarItemId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
		CreatorAccountId: 7,
		Name: 'Tee',
		Accessibility: 0,
		DesignFilename: 'design.png',
	}

	it('lets the creator publish their item', async () => {
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.api}/api/customAvatarItems/v1/bulk`) return { json: [ITEM] }
			if (
				url === `${HOSTS.api}/api/customAvatarItems/v1/${ITEM.CustomAvatarItemId}` &&
				method === 'PUT'
			)
				return { json: { Value: { ...ITEM, Accessibility: 1 }, Error: null } }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, {
			path: `/d/store/customavataritem/${ITEM.CustomAvatarItemId}`,
			session: signedIn([]),
		})
		await user.click(await screen.findByRole('button', { name: 'Publish' }))
		expect(await screen.findByRole('button', { name: 'Unpublish' })).toBeInTheDocument()
		expect(screen.getByText('Published.')).toBeInTheDocument()
		const put = calls.find((c) => c.method === 'PUT')!
		expect(put.body).toEqual({ Name: null, Description: null, Price: null, Accessibility: 1 })
	})

	it("lets staff delete someone else's item, but not the game's own", async () => {
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.api}/api/customAvatarItems/v1/bulk`) return { json: [ITEM] }
			if (method === 'DELETE') return { json: {} }
			return undefined
		})
		const user = userEvent.setup()
		const path = `/d/store/customavataritem/${ITEM.CustomAvatarItemId}`
		renderWith(<SiteApp />, { path, session: signedIn(['moderator'], { accountId: 8 }) })
		await user.click(await screen.findByRole('button', { name: 'Delete item' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Delete item' }))
		expect(await screen.findByText('Tee was deleted.')).toBeInTheDocument()
		const del = calls.find((c) => c.method === 'DELETE')!
		expect(del.url).toBe(`${HOSTS.api}/api/customAvatarItems/v1/${ITEM.CustomAvatarItemId}`)
	})

	it('hides the staff delete on a first-party item and from non-staff', async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/customAvatarItems/v1/bulk`
				? { json: [{ ...ITEM, CreatorAccountId: 1 }] }
				: undefined
		)
		const { unmount } = renderWith(<SiteApp />, {
			path: `/d/store/customavataritem/${ITEM.CustomAvatarItemId}`,
			session: signedIn(['moderator'], { accountId: 8 }),
		})
		await screen.findByRole('heading', { name: 'Tee' })
		expect(screen.queryByRole('button', { name: 'Delete item' })).toBeNull()
		unmount()
		mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/customAvatarItems/v1/bulk` ? { json: [ITEM] } : undefined
		)
		renderWith(<SiteApp />, {
			path: `/d/store/customavataritem/${ITEM.CustomAvatarItemId}`,
			session: signedIn([], { accountId: 8 }),
		})
		await screen.findByRole('heading', { name: 'Tee' })
		expect(screen.queryByRole('button', { name: 'Delete item' })).toBeNull()
	})

	it("offers nothing on someone else's item", async () => {
		mockFetch(({ url }) =>
			url === `${HOSTS.api}/api/customAvatarItems/v1/bulk` ? { json: [ITEM] } : undefined
		)
		renderWith(<SiteApp />, {
			path: `/d/store/customavataritem/${ITEM.CustomAvatarItemId}`,
			session: signedIn([], { accountId: 8 }),
		})
		expect(await screen.findByRole('heading', { name: 'Tee' })).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: 'Publish' })).not.toBeInTheDocument()
	})
})

describe('bio', () => {
	it('loads the bio, then saves it as a form', async () => {
		const calls = mockFetch(({ url, method }) => {
			if (url === `${HOSTS.accounts}/account/7/bio`) return { json: { bio: 'Old' } }
			if (url === `${HOSTS.accounts}/account/me/bio` && method === 'PUT') return { json: {} }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/account/bio', session: signedIn([]) })
		const box = await within(await screen.findByRole('region', { name: 'Bio' })).findByLabelText(
			'Bio'
		)
		await waitFor(() => expect(box).toHaveValue('Old'))
		await user.clear(box)
		await user.type(box, 'I build rooms.')
		await user.click(screen.getByRole('button', { name: 'Save bio' }))
		// the row collapses and shows the new bio
		await waitFor(() => expect(screen.queryByRole('region', { name: 'Bio' })).toBeNull())
		expect(screen.getByRole('button', { name: /^Bio/ })).toHaveTextContent('I build rooms.')
		expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ bio: 'I build rooms.' })
	})

	it('names the rule for an empty 400', async () => {
		mockFetch(({ url, method }) => {
			if (url === `${HOSTS.accounts}/account/7/bio`) return { json: { bio: '' } }
			if (method === 'PUT') return { status: 400, text: '' }
			return undefined
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/account/bio', session: signedIn([]) })
		const box = await within(await screen.findByRole('region', { name: 'Bio' })).findByLabelText(
			'Bio'
		)
		await waitFor(() => expect(box).toBeEnabled())
		await user.type(box, 'rude')
		await user.click(screen.getByRole('button', { name: 'Save bio' }))
		expect(await screen.findByText(/Keep it to 255 characters/)).toBeInTheDocument()
	})
})
