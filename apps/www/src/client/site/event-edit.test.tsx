import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn } from '@/test/utils'

import {
	createBody,
	defaultTimes,
	editRequests,
	fromLocalInput,
	toLocalInput,
	validateEvent,
} from './event-logic'
import { matchSiteRoute } from './routes'
import SiteApp from './SiteApp'

import type { Recorded } from '@/test/utils'
import type { EventValues } from './event-logic'

const H = 3600_000
const API = HOSTS.api
const local = (ms: number) => toLocalInput(Date.now() + ms)

const base: EventValues = {
	name: 'Paintball night',
	description: 'Bring friends',
	roomId: 40,
	subRoomId: null,
	start: local(2 * H),
	end: local(3 * H),
	visibility: 'public',
	tags: ['party'],
	multiInstance: false,
	imageName: null,
	chat: false,
	broadcastBy: 'none',
	requestBy: 'none',
}

describe('event rules', () => {
	it('checks the name, the room and the times', () => {
		const now = Date.now()
		expect(validateEvent(base, { now })).toEqual({})
		expect(validateEvent({ ...base, name: '  ' }, { now }).name).toMatch(/name/)
		expect(validateEvent({ ...base, name: 'x'.repeat(65) }, { now }).name).toMatch(/64/)
		expect(validateEvent({ ...base, description: 'x'.repeat(513) }, { now }).description).toMatch(
			/512/
		)
		expect(validateEvent({ ...base, roomId: null }, { now }).room).toMatch(/room/)
		expect(validateEvent({ ...base, start: local(-H) }, { now }).start).toMatch(/future/)
		expect(validateEvent({ ...base, end: base.start }, { now }).end).toMatch(/after/)
		expect(validateEvent({ ...base, end: local(2 * H + 25 * H) }, { now }).end).toMatch(/24 hours/)
		expect(validateEvent({ ...base, start: '', end: '' }, { now })).toMatchObject({
			start: expect.any(String),
			end: expect.any(String),
		})
	})

	it('holds an edit to the future only when the start moved', () => {
		const past = { ...base, start: local(-2 * H), end: local(-H) }
		expect(validateEvent(past, { saved: past })).toEqual({})
		expect(validateEvent({ ...past, start: local(-3 * H) }, { saved: past }).start).toMatch(
			/future/
		)
	})

	it('defaults to a start on the half hour, an hour long', () => {
		const t = defaultTimes(Date.parse('2026-05-01T10:01:00'))
		expect(t).toEqual({ start: '2026-05-01T10:30', end: '2026-05-01T11:30' })
		expect(fromLocalInput('nope')).toBeNaN()
	})

	it('sends shared chat with overflow, and broadcast settings only for a developer', () => {
		const multi = { ...base, multiInstance: true, chat: true, broadcastBy: 'all' as const }
		expect(createBody(multi, false)).not.toHaveProperty('DefaultBroadcastPermissions')
		expect(createBody(multi, false)).toMatchObject({ SupportMultiInstanceRoomChat: true })
		expect(createBody({ ...base, chat: true }, false)).not.toHaveProperty(
			'SupportMultiInstanceRoomChat'
		)
		expect(createBody({ ...multi }, true)).toMatchObject({
			IsMultiInstance: true,
			SupportMultiInstanceRoomChat: true,
			DefaultBroadcastPermissions: 2147483647,
			CanRequestBroadcastPermissions: 0,
		})
		expect(createBody({ ...base, broadcastBy: 'all' }, true)).not.toHaveProperty(
			'DefaultBroadcastPermissions'
		)
	})

	it('sends a subroom only when one is chosen, and an edit only when it changed', () => {
		expect(createBody(base, false)).not.toHaveProperty('SubRoomId')
		expect(createBody({ ...base, subRoomId: 101 }, false)).toMatchObject({ SubRoomId: 101 })
		const out = editRequests(base, { ...base, subRoomId: 101 }, false)
		expect(out).toHaveLength(1)
		expect(out[0]).toMatchObject({ method: 'POST', path: '', body: { json: { SubRoomId: 101 } } })
		const back = editRequests({ ...base, subRoomId: 101 }, base, false)
		expect(back[0]!.body).toEqual({ json: { SubRoomId: null } })
	})

	it('builds no request for an unchanged draft and one per changed group', () => {
		expect(editRequests(base, { ...base }, true)).toEqual([])
		const out = editRequests(
			base,
			{ ...base, name: 'Rematch', end: local(4 * H), tags: ['party', 'game'], imageName: 'a.jpg' },
			false
		)
		expect(out.map((r) => r.path)).toEqual(['/name', '/time', '/tags', ''])
		expect(out[1]!.body).toEqual({ form: { endTime: expect.any(String) } })
	})

	it('leaves broadcast fields out of an edit for a non-developer', () => {
		const out = editRequests(base, { ...base, broadcastBy: 'all', requestBy: 'roomowners' }, false)
		expect(out).toEqual([])
		const chat = editRequests(base, { ...base, chat: true, broadcastBy: 'all' }, false)
		expect(chat).toHaveLength(1)
		expect(chat[0]!.body).toEqual({ form: { supportsMultiInstanceRoomChat: 'True' } })
	})
})

describe('event routes', () => {
	it('opens the list, the create form and one event under Events', () => {
		expect(matchSiteRoute('/account/events')).toEqual({
			page: 'account',
			section: 'events',
			eventRef: null,
		})
		expect(matchSiteRoute('/account/events/new')).toMatchObject({ eventRef: 'new' })
		expect(matchSiteRoute('/account/events/12')).toMatchObject({ eventRef: 12 })
	})
})

const ROOMS = [
	{
		RoomId: 40,
		Name: 'Paintball',
		ImageName: 'pb.jpg',
		SubRooms: [
			{ SubRoomId: 100, Name: 'Main' },
			{ SubRoomId: 101, Name: 'Arena' },
		],
	},
	{ RoomId: 41, Name: 'Solo', ImageName: 'so.jpg', SubRooms: [{ SubRoomId: 200, Name: 'Only' }] },
]

function record(over: Record<string, unknown> = {}) {
	return {
		PlayerEventId: 12,
		CreatorPlayerId: 7,
		ImageName: '',
		RoomId: 40,
		SubRoomId: null,
		ClubId: null,
		Name: 'Paintball night',
		Description: 'Bring friends',
		StartTime: new Date(Date.now() + 2 * H).toISOString(),
		EndTime: new Date(Date.now() + 3 * H).toISOString(),
		AttendeeCount: 1,
		Accessibility: 1,
		IsMultiInstance: false,
		SupportMultiInstanceRoomChat: false,
		DefaultBroadcastPermissions: 0,
		CanRequestBroadcastPermissions: 0,
		BroadcastingRoomInstanceId: null,
		...over,
	}
}

const envelope = (over: Record<string, unknown> = {}) => ({
	PlayerEvent: { ...record(over), Tags: ['party'] },
	Result: 0,
	TagModifyResult: { Result: 0, Tags: ['party'] },
})

/** The reads the pages make, plus whatever `write` answers. */
function server(
	write?: (r: Recorded) => ReturnType<Parameters<typeof mockFetch>[0]>,
	event: Record<string, unknown> = {}
) {
	return mockFetch((req) => {
		const { url, method } = req
		if (method !== 'GET') return write?.(req) ?? { json: envelope() }
		if (url === `${HOSTS.rooms}/rooms/ownedby/me`) return { json: ROOMS }
		if (url.startsWith(`${HOSTS.rooms}/rooms/bulk?id=`)) return { json: ROOMS }
		if (url === `${API}/api/playerevents/v1/tagfilters`)
			return { json: { PinnedFilters: ['workshops', 'party'] } }
		if (url === `${API}/api/playerevents/v2/12`) return { json: envelope(event) }
		if (url === `${API}/api/playerevents/v1/all`)
			return {
				json: {
					Created: [
						record({
							PlayerEventId: 12,
							Name: 'Soon one',
							StartTime: new Date(Date.now() + 5 * H).toISOString(),
							EndTime: new Date(Date.now() + 6 * H).toISOString(),
						}),
						record({
							PlayerEventId: 13,
							Name: 'Done one',
							Accessibility: 0,
							StartTime: new Date(Date.now() - 6 * H).toISOString(),
							EndTime: new Date(Date.now() - 5 * H).toISOString(),
						}),
					],
					Responses: [],
				},
			}
		return undefined
	})
}

const writes = (calls: Recorded[]) => calls.filter((c) => c.method !== 'GET')

describe('My events', () => {
	it('lists what you host, each linking to its edit page', async () => {
		server()
		renderWith(<SiteApp />, { path: '/account/events', session: signedIn([]) })
		const soon = await screen.findByRole('link', { name: /Soon one/ })
		expect(soon).toHaveAttribute('href', '/account/events/12')
		expect(screen.getByRole('link', { name: /Done one/ })).toBeInTheDocument()
		expect(screen.getByText('Past')).toBeInTheDocument()
		expect(screen.getByRole('link', { name: /Create event/ })).toHaveAttribute(
			'href',
			'/account/events/new'
		)
	})

	it('has a Create event button on the Events page', async () => {
		mockFetch(() => ({ json: [] }))
		renderWith(<SiteApp />, { path: '/events', session: signedIn([]) })
		expect(await screen.findByRole('link', { name: /Create event/ })).toHaveAttribute(
			'href',
			'/account/events/new'
		)
	})
})

async function fillCreate(user: ReturnType<typeof userEvent.setup>) {
	await user.type(await screen.findByLabelText('Name'), 'Friday paintball')
	await user.click(await screen.findByRole('button', { name: /Paintball/ }))
	fireEvent.change(screen.getByLabelText('Starts'), { target: { value: local(2 * H) } })
	fireEvent.change(screen.getByLabelText('Ends'), { target: { value: local(3 * H) } })
}

describe('Create an event', () => {
	it('refuses a bad form without sending it', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Create event' }))
		expect(await screen.findByText('Give the event a name.')).toBeInTheDocument()
		expect(screen.getByText('Pick the room it happens in.')).toBeInTheDocument()
		fireEvent.change(screen.getByLabelText('Starts'), { target: { value: local(-H) } })
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		expect(await screen.findByText('The start has to be in the future.')).toBeInTheDocument()
		fireEvent.change(screen.getByLabelText('Starts'), { target: { value: local(2 * H) } })
		fireEvent.change(screen.getByLabelText('Ends'), { target: { value: local(H) } })
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		expect(await screen.findByText('The end has to be after the start.')).toBeInTheDocument()
		expect(writes(calls)).toEqual([])
	})

	it('posts the event the way the server reads it', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		await fillCreate(user)
		await user.type(screen.getByLabelText('Description'), 'Two teams')
		await user.click(await screen.findByRole('button', { name: 'Add tag workshops' }))
		await pickVisibility(user, 'Unlisted')
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		const post = writes(calls)[0]!
		expect(post.url).toBe(`${API}/api/playerevents/v2`)
		expect(post.method).toBe('POST')
		expect(post.body).toEqual({
			Name: 'Friday paintball',
			Description: 'Two teams',
			RoomId: 40,
			StartTime: expect.stringMatching(/Z$/),
			EndTime: expect.stringMatching(/Z$/),
			Accessibility: 2,
			Tags: ['workshops'],
			IsMultiInstance: false,
		})
		await waitFor(() => expect(window.location.pathname).toBe('/events/paintball-night-12'))
	})

	it('shows the server’s refusal inline', async () => {
		const user = userEvent.setup()
		server(() => ({ status: 400, json: { error: 'Names can be at most 64 characters.' } }))
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		await fillCreate(user)
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		expect(await screen.findByText('Names can be at most 64 characters.')).toBeInTheDocument()
		// an empty 400 still says something
		expect(screen.getByRole('button', { name: 'Create event' })).toBeEnabled()
	})

	it('chooses overflow in a select, single instance first', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, {
			path: '/account/events/new',
			session: signedIn(['multiinstanceevent']),
		})
		await fillCreate(user)
		expect(
			screen.getByText(
				'Set if your event can expand to more copies of the room if attendance is larger than room capacity'
			)
		).toBeInTheDocument()
		const select = screen.getByLabelText('Instances')
		expect(select).toHaveTextContent('Single Instance Only')
		expect(screen.queryByRole('switch', { name: 'Shared Room Chat' })).toBeNull()
		await pickOption(user, select, 'Overflow Instances Allowed')
		expect(select).toHaveTextContent('Overflow Instances Allowed')
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]!.body).toMatchObject({
			IsMultiInstance: true,
			SupportMultiInstanceRoomChat: false,
			DefaultBroadcastPermissions: 0,
			CanRequestBroadcastPermissions: 0,
		})
	})

	it('offers no overflow to an account that may not run multi-instance events', async () => {
		const user = userEvent.setup()
		const calls = server()
		// neither staff nor the guest role stands in for the role that makes these events
		for (const roles of [[], ['moderator'], ['guestbroadcaster']]) {
			const view = renderWith(<SiteApp />, {
				path: '/account/events/new',
				session: signedIn(roles),
			})
			await screen.findByLabelText('Name')
			expect(screen.queryByLabelText('Instances')).toBeNull()
			expect(screen.queryByText('Overflow Instances')).toBeNull()
			view.unmount()
		}
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		await fillCreate(user)
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]!.body).toMatchObject({ IsMultiInstance: false })
		expect(writes(calls)[0]!.body).not.toHaveProperty('DefaultBroadcastPermissions')
	})

	it('offers shared room chat once overflow is allowed', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, {
			path: '/account/events/new',
			session: signedIn(['multiinstanceevent']),
		})
		await fillCreate(user)
		await pickOption(user, await screen.findByLabelText('Instances'), 'Overflow Instances Allowed')
		expect(screen.getByText(/communicate with each other across instances/)).toBeInTheDocument()
		await user.click(screen.getByRole('switch', { name: 'Shared Room Chat' }))
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]!.body).toMatchObject({
			IsMultiInstance: true,
			SupportMultiInstanceRoomChat: true,
		})
	})

	it('picks a subroom when the room has several, and sends it', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		await fillCreate(user)
		const sub = await screen.findByLabelText('Subroom')
		expect(sub).toHaveTextContent('Main')
		await pickOption(user, sub, 'Arena')
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]!.body).toMatchObject({ RoomId: 40, SubRoomId: 101 })
	})

	it('sends no subroom for the main one, and hides the control for a one-subroom room', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		expect(screen.queryByLabelText('Subroom')).toBeNull()
		await fillCreate(user)
		await screen.findByLabelText('Subroom')
		await changeRoom(user, /Solo/)
		await waitFor(() => expect(screen.queryByLabelText('Subroom')).toBeNull())
		await changeRoom(user, /Paintball/)
		await screen.findByLabelText('Subroom')
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]!.body).toMatchObject({ RoomId: 40 })
		expect(writes(calls)[0]!.body).not.toHaveProperty('SubRoomId')
	})

	it('resets the subroom when the room changes', async () => {
		const user = userEvent.setup()
		server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn([]) })
		await fillCreate(user)
		await pickOption(user, await screen.findByLabelText('Subroom'), 'Arena')
		expect(screen.getByLabelText('Subroom')).toHaveTextContent('Arena')
		await changeRoom(user, /Solo/)
		await changeRoom(user, /Paintball/)
		expect(await screen.findByLabelText('Subroom')).toHaveTextContent('Main')
	})

	it('shows the broadcast fields to the event broadcasting role and to developers', async () => {
		const user = userEvent.setup()
		server()
		for (const roles of [['multiinstanceevent'], ['developer']]) {
			const view = renderWith(<SiteApp />, {
				path: '/account/events/new',
				session: signedIn(roles),
			})
			await screen.findByLabelText('Name')
			expect(screen.queryByLabelText('Who can Broadcast')).toBeNull()
			await pickOption(user, screen.getByLabelText('Instances'), 'Overflow Instances Allowed')
			expect(screen.getByRole('switch', { name: 'Shared Room Chat' })).toBeInTheDocument()
			expect(screen.getByLabelText('Who can Broadcast')).toHaveTextContent('Event Owner Only')
			expect(screen.getByLabelText('Who can Request to Broadcast')).toHaveTextContent('Nobody')
			view.unmount()
		}
	})

	it('lists the broadcast options as the game words them', async () => {
		const user = userEvent.setup()
		server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn(['developer']) })
		await pickOption(user, await screen.findByLabelText('Instances'), 'Overflow Instances Allowed')
		await user.click(screen.getByLabelText('Who can Broadcast'))
		expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
			'Event Owner Only',
			'Room Owners/Hosts',
			'Everyone',
		])
		await user.keyboard('{Escape}')
		await user.click(screen.getByLabelText('Who can Request to Broadcast'))
		expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual([
			'Nobody',
			'Room Owners/Hosts',
			'Everyone',
		])
		await user.keyboard('{Escape}')
	})

	it('sends a developer’s broadcast settings', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/new', session: signedIn(['developer']) })
		await fillCreate(user)
		await pickOption(user, screen.getByLabelText('Instances'), 'Overflow Instances Allowed')
		await pickOption(user, screen.getByLabelText('Who can Broadcast'), 'Everyone')
		await pickOption(
			user,
			screen.getByLabelText('Who can Request to Broadcast'),
			'Room Owners/Hosts'
		)
		await user.click(screen.getByRole('button', { name: 'Create event' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]!.body).toMatchObject({
			IsMultiInstance: true,
			SupportMultiInstanceRoomChat: false,
			DefaultBroadcastPermissions: 2147483647,
			CanRequestBroadcastPermissions: 256,
		})
	})
})

async function changeRoom(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
	await user.click(await screen.findByRole('button', { name: 'Change room' }))
	await user.click(await screen.findByRole('button', { name }))
}

async function pickOption(
	user: ReturnType<typeof userEvent.setup>,
	trigger: HTMLElement,
	name: string
) {
	await user.click(trigger)
	await user.click(await screen.findByRole('option', { name }))
}

const pickVisibility = (user: ReturnType<typeof userEvent.setup>, name: string) =>
	pickOption(user, screen.getByLabelText('Visibility'), name)

describe('Edit an event', () => {
	it('opens with the current values and Save off', async () => {
		server()
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		expect(await screen.findByLabelText('Name')).toHaveValue('Paintball night')
		expect(screen.getByLabelText('Description')).toHaveValue('Bring friends')
		expect(screen.getByRole('button', { name: 'Remove tag party' })).toBeInTheDocument()
		expect(await screen.findByText('^Paintball')).toBeInTheDocument()
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
	})

	it('is read-only for someone else’s event', async () => {
		mockFetch(({ url }) =>
			url === `${API}/api/playerevents/v2/12`
				? { json: envelope({ CreatorPlayerId: 9 }) }
				: undefined
		)
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		await screen.findByText('Only the host can edit this event')
		expect(screen.queryByLabelText('Name')).toBeNull()
	})

	it('sends only the changed fields, each to its own route', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		const name = await screen.findByLabelText('Name')
		await user.clear(name)
		await user.type(name, 'Rematch')
		await user.click(screen.getByRole('button', { name: 'Remove tag party' }))
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(2))
		const [rename, tags] = writes(calls)
		expect(rename).toMatchObject({
			url: `${API}/api/playerevents/v2/12/name`,
			method: 'PUT',
			body: { name: 'Rematch' },
		})
		expect(tags).toMatchObject({
			url: `${API}/api/playerevents/v2/12/tags`,
			method: 'PUT',
			body: [],
		})
	})

	it('keeps what the server refused and shows why', async () => {
		const user = userEvent.setup()
		const calls = server(({ url }) =>
			url.endsWith('/time') ? { status: 400, text: '' } : { json: envelope() }
		)
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		const end = await screen.findByLabelText('Ends')
		fireEvent.change(end, { target: { value: local(4 * H) } })
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		expect(await screen.findByText(/refused those times/)).toBeInTheDocument()
		expect(screen.getByLabelText('Ends')).toHaveValue(local(4 * H))
		expect(writes(calls)).toHaveLength(1)
		expect(writes(calls)[0]!.body).toEqual({ endTime: expect.stringMatching(/Z$/) })
	})

	it('sends only the changed overflow and broadcast settings for a developer', async () => {
		const user = userEvent.setup()
		const calls = server()
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn(['developer']) })
		await pickOption(user, await screen.findByLabelText('Instances'), 'Overflow Instances Allowed')
		await pickOption(
			user,
			screen.getByLabelText('Who can Request to Broadcast'),
			'Room Owners/Hosts'
		)
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]).toMatchObject({
			url: `${API}/api/playerevents/v2/12/multiinstance`,
			method: 'PUT',
			body: { isMultiInstance: 'True', canRequestBroadcastPermissions: 'RoomOwners' },
		})
	})

	it('lets an account without the role turn overflow off on its own event, and nothing more', async () => {
		const user = userEvent.setup()
		const calls = server(undefined, { IsMultiInstance: true, SupportMultiInstanceRoomChat: true })
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		const select = await screen.findByLabelText('Instances')
		await waitFor(() => expect(select).toHaveTextContent('Overflow Instances Allowed'))
		expect(screen.getByText(/You can turn overflow off/)).toBeInTheDocument()
		expect(screen.queryByRole('switch', { name: 'Shared Room Chat' })).toBeNull()
		expect(screen.queryByLabelText('Who can Broadcast')).toBeNull()
		await pickOption(user, select, 'Single Instance Only')
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]).toMatchObject({
			url: `${API}/api/playerevents/v2/12/multiinstance`,
			method: 'PUT',
			body: { isMultiInstance: 'False' },
		})
	})

	it('shows the event’s subroom and sends only a change to it', async () => {
		const user = userEvent.setup()
		const calls = server(undefined, { SubRoomId: 101 })
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		const sub = await screen.findByLabelText('Subroom')
		await waitFor(() => expect(sub).toHaveTextContent('Arena'))
		expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled()
		await pickOption(user, sub, 'Main')
		await user.click(screen.getByRole('button', { name: 'Save changes' }))
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]).toMatchObject({
			url: `${API}/api/playerevents/v2/12`,
			method: 'POST',
			body: { SubRoomId: 100 },
		})
	})

	it('asks before cancelling, then deletes', async () => {
		const user = userEvent.setup()
		const calls = server(() => ({ json: { PlayerEvent: null, Result: 0, TagModifyResult: null } }))
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Cancel event' }))
		const dialog = await screen.findByRole('alertdialog')
		expect(writes(calls)).toEqual([])
		await user.click(within(dialog).getByRole('button', { name: 'Keep it' }))
		expect(writes(calls)).toEqual([])
		await user.click(await screen.findByRole('button', { name: 'Cancel event' }))
		await user.click(
			within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel event' })
		)
		await waitFor(() => expect(writes(calls)).toHaveLength(1))
		expect(writes(calls)[0]).toMatchObject({
			url: `${API}/api/playerevents/v2/delete/12`,
			method: 'POST',
		})
		await waitFor(() => expect(window.location.pathname).toBe('/account/events'))
	})

	it('shows a refused cancel inside the dialog', async () => {
		const user = userEvent.setup()
		server(() => ({ status: 403, json: {} }))
		renderWith(<SiteApp />, { path: '/account/events/12', session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Cancel event' }))
		await user.click(
			within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel event' })
		)
		expect(await within(screen.getByRole('alertdialog')).findByText(/Request failed/)).toBeVisible()
	})
})
