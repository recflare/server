/**
 * The rules and request bodies of the event form: what the server accepts
 * (`apps/api/src/routes/events.ts`, `events-db.ts`, `packages/domain/src/validation.ts`) and what the
 * site adds on top. Pure, so the form's tests can check them without a page.
 */

/** What the server holds an event to, plus the site's own cap on tags. */
export const EVENT_LIMITS = {
	name: 64,
	description: 512,
	/** an event runs at most a day, and ends after it starts */
	durationMs: 24 * 60 * 60 * 1000,
	/** the server stores any number; the site stops at ten so a card stays readable */
	tags: 10,
	/** the same rule the `?tag=` filter on /events reads */
	tagLength: 40,
} as const

export type Visibility = 'public' | 'unlisted' | 'private'
export type Permission = 'none' | 'roomowners' | 'all'

export const VISIBILITY_OPTIONS: ReadonlyArray<readonly [Visibility, string]> = [
	['public', 'Public'],
	['unlisted', 'Unlisted'],
	['private', 'Private'],
]

export const VISIBILITY_HINTS: Record<Visibility, string> = {
	public: 'Anyone can find it on the Events page.',
	unlisted: 'Only people with the link can open it.',
	private: 'Only you and the players you invite in game can see it.',
}

export const PERMISSION_OPTIONS: ReadonlyArray<readonly [Permission, string]> = [
	['none', 'Nobody'],
	['roomowners', 'Room Owners/Hosts'],
	['all', 'Everyone'],
]

/**
 * The same enum, worded as the game words each of its two pickers: "Event Owner Only" is `None` for
 * who can broadcast, "Nobody" is `None` for who can ask. Both fields share one wire enum.
 */
export const BROADCAST_OPTIONS: ReadonlyArray<readonly [Permission, string]> = [
	['none', 'Event Owner Only'],
	['roomowners', 'Room Owners/Hosts'],
	['all', 'Everyone'],
]

/** The ordinals the JSON writes carry, and the names the form PUTs carry. */
const ACCESS_ORDINAL: Record<Visibility, number> = { private: 0, public: 1, unlisted: 2 }
const ACCESS_NAME: Record<Visibility, string> = {
	public: 'Public',
	unlisted: 'Unlisted',
	private: 'Private',
}
/** The broadcast-permission enum: these are values, not 0/1/2. */
const PERMISSION_VALUE: Record<Permission, number> = { none: 0, roomowners: 256, all: 2147483647 }
const PERMISSION_NAME: Record<Permission, string> = {
	none: 'None',
	roomowners: 'RoomOwners',
	all: 'All',
}

export function visibilityOf(n: unknown): Visibility {
	return n === 1 ? 'public' : n === 2 ? 'unlisted' : 'private'
}

export function permissionOf(n: unknown): Permission {
	return n === PERMISSION_VALUE.all
		? 'all'
		: n === PERMISSION_VALUE.roomowners
			? 'roomowners'
			: 'none'
}

/** The editable values, as the form holds them. Times are `datetime-local` strings, in local time. */
export interface EventValues {
	name: string
	description: string
	roomId: number | null
	/** the subroom the event opens in; null is the room's main (first) subroom */
	subRoomId: number | null
	start: string
	end: string
	visibility: Visibility
	tags: string[]
	multiInstance: boolean
	imageName: string | null
	/** shared room chat across overflow instances */
	chat: boolean
	/** broadcast settings: only for accounts that may run multi-instance events */
	broadcastBy: Permission
	requestBy: Permission
}

export type ErrorField =
	'name' | 'description' | 'room' | 'start' | 'end' | 'tags' | 'access' | 'multi' | 'image' | 'form'
export type EventErrors = Partial<Record<ErrorField, string>>

const pad = (n: number) => String(n).padStart(2, '0')

/** A moment as a `datetime-local` value in the viewer's time zone, to the minute. */
export function toLocalInput(ms: number): string {
	const d = new Date(ms)
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** A `datetime-local` value (local time) as a moment; NaN when it isn't a date. */
export function fromLocalInput(value: string): number {
	return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) ? new Date(value).getTime() : Number.NaN
}

/** A new event starts on the next half hour at least ten minutes away, and runs an hour. */
export function defaultTimes(now = Date.now()): { start: string; end: string } {
	const half = 30 * 60_000
	const start = Math.ceil((now + 10 * 60_000) / half) * half
	return { start: toLocalInput(start), end: toLocalInput(start + 60 * 60_000) }
}

export const glyphs = (s: string) => Array.from(s).length

/** A tag as the server stores it: lowercase, no leading `#`. */
export function normalizeTag(raw: string): string {
	return raw.trim().replace(/^#/, '').toLowerCase()
}

/** Why a tag is no good, or null. */
export function tagProblem(tag: string): string | null {
	if (!/^[\p{L}\p{N}_-]+$/u.test(tag)) return 'Tags are letters, numbers, dashes and underscores.'
	if (glyphs(tag) > EVENT_LIMITS.tagLength)
		return `Tags are ${EVENT_LIMITS.tagLength} characters at most.`
	return null
}

/**
 * What stops a draft from being sent, by field. The server's own rules (lengths, a window that
 * ends after it starts and runs at most a day) plus the site's: a name, a room and a start in
 * the future. On an edit the start is only held to the future when it was moved.
 */
export function validateEvent(
	v: EventValues,
	opts: { now?: number; saved?: EventValues } = {}
): EventErrors {
	const now = opts.now ?? Date.now()
	const errors: EventErrors = {}
	if (!v.name.trim()) errors.name = 'Give the event a name.'
	else if (glyphs(v.name.trim()) > EVENT_LIMITS.name)
		errors.name = `Names are ${EVENT_LIMITS.name} characters at most.`
	if (glyphs(v.description) > EVENT_LIMITS.description)
		errors.description = `Descriptions are ${EVENT_LIMITS.description} characters at most.`
	if (v.roomId === null) errors.room = 'Pick the room it happens in.'

	const start = fromLocalInput(v.start)
	const end = fromLocalInput(v.end)
	if (Number.isNaN(start)) errors.start = 'Pick a start time.'
	else if ((!opts.saved || opts.saved.start !== v.start) && start <= now)
		errors.start = 'The start has to be in the future.'
	if (Number.isNaN(end)) errors.end = 'Pick an end time.'
	else if (!Number.isNaN(start)) {
		if (end <= start) errors.end = 'The end has to be after the start.'
		else if (end - start > EVENT_LIMITS.durationMs)
			errors.end = 'An event can run for 24 hours at most.'
	}
	if (v.tags.length > EVENT_LIMITS.tags) errors.tags = `Use ${EVENT_LIMITS.tags} tags at most.`
	return errors
}

export const hasErrors = (e: EventErrors) => Object.values(e).some(Boolean)

const iso = (local: string) => new Date(fromLocalInput(local)).toISOString()

/**
 * The JSON body of `POST /api/playerevents/v2`. Shared chat goes with overflow; broadcast settings
 * only from an account that may run multi-instance events (`host`, the session's `broadcaster`).
 */
export function createBody(v: EventValues, host: boolean): Record<string, unknown> {
	const body: Record<string, unknown> = {
		Name: v.name.trim(),
		Description: v.description,
		RoomId: v.roomId,
		StartTime: iso(v.start),
		EndTime: iso(v.end),
		Accessibility: ACCESS_ORDINAL[v.visibility],
		Tags: v.tags,
		IsMultiInstance: v.multiInstance,
	}
	if (v.imageName) body.ImageName = v.imageName
	if (v.subRoomId !== null) body.SubRoomId = v.subRoomId
	if (v.multiInstance) body.SupportMultiInstanceRoomChat = v.chat
	if (host && v.multiInstance) {
		body.DefaultBroadcastPermissions = PERMISSION_VALUE[v.broadcastBy]
		body.CanRequestBroadcastPermissions = PERMISSION_VALUE[v.requestBy]
	}
	return body
}

/** One write of an edit: where it goes, what it carries, and what to say if the server refuses it. */
export interface EditRequest {
	/** the fields whose error line shows a refusal */
	fields: ErrorField[]
	method: 'PUT' | 'POST'
	/** the part after `/api/playerevents/v2/<id>` */
	path: string
	body: { form: Record<string, string> } | { json: unknown }
	refusal: string
}

/**
 * The writes an edit needs: one per group of fields that changed, to the single-field route for it
 * (the room and the picture have none, so they go to the whole-event update, alone). Nothing changed,
 * nothing sent.
 */
export function editRequests(saved: EventValues, d: EventValues, host: boolean): EditRequest[] {
	const out: EditRequest[] = []
	const name = d.name.trim()
	if (name !== saved.name.trim())
		out.push({
			fields: ['name'],
			method: 'PUT',
			path: '/name',
			body: { form: { name } },
			refusal: `The server refused that name. Use 1 to ${EVENT_LIMITS.name} characters.`,
		})
	if (d.description !== saved.description)
		out.push({
			fields: ['description'],
			method: 'PUT',
			path: '/description',
			body: { form: { description: d.description } },
			refusal: `The server refused that description. Use ${EVENT_LIMITS.description} characters at most.`,
		})
	const time: Record<string, string> = {}
	if (d.start !== saved.start) time.startTime = iso(d.start)
	if (d.end !== saved.end) time.endTime = iso(d.end)
	if (Object.keys(time).length)
		out.push({
			fields: ['end'],
			method: 'PUT',
			path: '/time',
			body: { form: time },
			refusal: 'The server refused those times. The end must be after the start, within 24 hours.',
		})
	if (d.visibility !== saved.visibility)
		out.push({
			fields: ['access'],
			method: 'PUT',
			path: '/accessibility',
			body: { form: { accessibility: ACCESS_NAME[d.visibility] } },
			refusal: 'The server refused that visibility.',
		})
	if (JSON.stringify(d.tags) !== JSON.stringify(saved.tags))
		out.push({
			fields: ['tags'],
			method: 'PUT',
			path: '/tags',
			body: { json: d.tags },
			refusal: 'The server refused those tags.',
		})
	const multi: Record<string, string> = {}
	if (d.multiInstance !== saved.multiInstance)
		multi.isMultiInstance = d.multiInstance ? 'True' : 'False'
	if (d.chat !== saved.chat) multi.supportsMultiInstanceRoomChat = d.chat ? 'True' : 'False'
	if (host) {
		if (d.broadcastBy !== saved.broadcastBy)
			multi.defaultBroadcastPermissions = PERMISSION_NAME[d.broadcastBy]
		if (d.requestBy !== saved.requestBy)
			multi.canRequestBroadcastPermissions = PERMISSION_NAME[d.requestBy]
	}
	if (Object.keys(multi).length)
		out.push({
			fields: ['multi'],
			method: 'PUT',
			path: '/multiinstance',
			body: { form: multi },
			refusal: 'The server refused those multi-instance settings.',
		})
	const whole: Record<string, unknown> = {}
	const fields: ErrorField[] = []
	if (d.roomId !== saved.roomId) {
		whole.RoomId = d.roomId
		fields.push('room')
	}
	if (d.subRoomId !== saved.subRoomId) {
		whole.SubRoomId = d.subRoomId
		fields.push('room')
	}
	if (d.imageName !== saved.imageName) {
		whole.ImageName = d.imageName
		fields.push('image')
	}
	if (fields.length)
		out.push({
			fields,
			method: 'POST',
			path: '',
			body: { json: whole },
			refusal: 'The server refused that change.',
		})
	return out
}
