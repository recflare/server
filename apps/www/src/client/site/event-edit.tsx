/**
 * The dashboard's Events section: the events you host, the form that makes one, and one event's
 * edit page. Every write goes to an existing `api` route (`POST /api/playerevents/v2`, the
 * single-field `PUT …/v2/<id>/<field>` edits, `POST …/v2/delete/<id>`); the server is the authority
 * and its refusals show under the field they are about.
 */
import { CalendarDays, DoorOpen, ExternalLink, ImageUp, Plus, Radio, Search, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmButton } from '@/components/app/confirm'
import { EmptyState, ErrorState, ErrorText, Loading } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { ButtonLink } from '@/components/app/links'
import { OptionSelect } from '@/components/app/option-select'
import { StatusBadge } from '@/components/app/status'
import { ImageBox } from '@/components/media'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { call, messageOf } from '@/lib/api'
import { isJpegOrPng } from '@/lib/badge'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, plural, roomName } from '@/lib/format'
import { useDebounced, useNow, useResource } from '@/lib/hooks'
import { eventHref } from '@/lib/links'
import { Link, navigate } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

import { eventState, timeRange } from './event'
import {
	BROADCAST_OPTIONS,
	createBody,
	defaultTimes,
	editRequests,
	EVENT_LIMITS,
	glyphs,
	hasErrors,
	normalizeTag,
	PERMISSION_OPTIONS,
	permissionOf,
	tagProblem,
	toLocalInput,
	validateEvent,
	VISIBILITY_HINTS,
	VISIBILITY_OPTIONS,
	visibilityOf,
} from './event-logic'
import { CropDialog } from './profile-banner'

import type { FormEvent, ReactNode } from 'react'
import type { GameEvent } from '@/components/event-card'
import type { EventDetail } from './event'
import type { EditRequest, EventErrors, EventValues } from './event-logic'
import type { Room, SubRoom } from './rooms'

const MAX_PICTURE_BYTES = 8 * 1024 * 1024
const API_ENVELOPE_FALLBACK =
	'The server refused this event. Check the name, description and times.'

/** An event as `GET /api/playerevents/v1/all` serves the caller's own. */
interface MyEvent extends GameEvent {
	State?: number
}

// ---------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------

/** The *Events* section: what you host, soonest first, and what is over. */
export function MyEvents() {
	const { hosts } = useConfig()
	const now = useNow(60_000)
	const res = useResource(
		(signal) =>
			call<{ Created?: unknown }>(`${hosts.api}/api/playerevents/v1/all`, {
				auth: true,
				signal,
			}).then((r) =>
				Array.isArray(r?.Created)
					? (r.Created as MyEvent[]).filter((e) => e && typeof e.PlayerEventId === 'number')
					: []
			),
		[hosts.api]
	)
	const create = (
		<div>
			<ButtonLink href="/account/events/new">
				<Plus /> Create event
			</ButtonLink>
		</div>
	)
	if (res.loading)
		return (
			<div role="status" aria-label="Loading" className="grid gap-2">
				{[0, 1, 2].map((i) => (
					<Skeleton key={i} className="h-24 rounded-xl" />
				))}
			</div>
		)
	if (res.error)
		return <ErrorState title="Couldn't load your events" error={res.error} onRetry={res.reload} />
	const list = res.data ?? []
	if (!list.length)
		return (
			<EmptyState icon={CalendarDays} title="No events yet" action={create}>
				Events you host show up here. Players can find public ones on the Events page.
			</EmptyState>
		)
	const open = list
		.filter((e) => eventState(e, now) !== 'ended')
		.sort((a, b) => Date.parse(a.StartTime) - Date.parse(b.StartTime))
	const past = list
		.filter((e) => eventState(e, now) === 'ended')
		.sort((a, b) => Date.parse(b.StartTime) - Date.parse(a.StartTime))
	return (
		<div className="grid gap-6">
			{create}
			<EventRows title="Upcoming and live" events={open} now={now} />
			<EventRows title="Past" events={past} now={now} />
		</div>
	)
}

function EventRows({ title, events, now }: { title: string; events: MyEvent[]; now: number }) {
	const { hosts } = useConfig()
	if (!events.length) return null
	return (
		<section aria-label={title} className="grid gap-2">
			<h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
			<ul className="grid gap-2">
				{events.map((e) => {
					const state = eventState(e, now)
					return (
						<li key={e.PlayerEventId}>
							<Link
								href={`/account/events/${e.PlayerEventId}`}
								className="flex items-center gap-4 rounded-xl border bg-card p-2 text-foreground no-underline transition-colors hover:border-foreground/20 hover:bg-accent/50"
							>
								<ImageBox
									src={imageUrl(hosts.img, e.ImageName || null, 256)}
									placeholder={CalendarDays}
									className="w-32 shrink-0"
								/>
								<span className="grid min-w-0 gap-1">
									<span className="flex min-w-0 flex-wrap items-center gap-2">
										<span className="truncate font-semibold">{e.Name}</span>
										{state === 'live' ? (
											<StatusBadge tone="success" pulse>
												Live
											</StatusBadge>
										) : null}
										{visibilityOf(e.Accessibility) !== 'public' ? (
											<StatusBadge>
												{visibilityOf(e.Accessibility) === 'unlisted' ? 'Unlisted' : 'Private'}
											</StatusBadge>
										) : null}
									</span>
									<span className="text-sm text-muted-foreground">
										{timeRange(e.StartTime, e.EndTime)}
									</span>
									<span className="text-xs text-muted-foreground">
										{plural(e.AttendeeCount ?? 0, 'player')} going
									</span>
								</span>
							</Link>
						</li>
					)
				})}
			</ul>
		</section>
	)
}

// ---------------------------------------------------------------------------------------------
// Create and edit pages
// ---------------------------------------------------------------------------------------------

/** `/account/events/new`. */
export function NewEvent() {
	const [initial] = useState<EventValues>(() => ({
		name: '',
		description: '',
		roomId: null,
		subRoomId: null,
		...defaultTimes(),
		visibility: 'public',
		tags: [],
		multiInstance: false,
		imageName: null,
		chat: false,
		broadcastBy: 'none',
		requestBy: 'none',
	}))
	return <EventForm mode="create" initial={initial} />
}

interface Envelope {
	PlayerEvent?: (EventDetail & Record<string, unknown>) | null
	TagModifyResult?: { Tags?: unknown } | null
}

function valuesOf(e: EventDetail & Record<string, unknown>, tags: string[]): EventValues {
	return {
		name: e.Name,
		description: e.Description ?? '',
		roomId: e.RoomId > 0 ? e.RoomId : null,
		subRoomId: typeof e.SubRoomId === 'number' ? e.SubRoomId : null,
		start: toLocalInput(Date.parse(e.StartTime)),
		end: toLocalInput(Date.parse(e.EndTime)),
		visibility: visibilityOf(e.Accessibility),
		tags,
		multiInstance: e.IsMultiInstance === true,
		imageName: e.ImageName || null,
		chat: e.SupportMultiInstanceRoomChat === true,
		broadcastBy: permissionOf(e.DefaultBroadcastPermissions),
		requestBy: permissionOf(e.CanRequestBroadcastPermissions),
	}
}

/** `/account/events/<id>`: one event of yours, open for editing. */
export function EditEvent({ id }: { id: number }) {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const res = useResource(
		(signal) =>
			call<Envelope>(`${hosts.api}/api/playerevents/v2/${id}`, { signal })
				.then((r) => {
					const event = r?.PlayerEvent
					if (!event || typeof event.PlayerEventId !== 'number') return null
					const tags = Array.isArray(r.TagModifyResult?.Tags)
						? (r.TagModifyResult.Tags as unknown[]).filter(
								(t): t is string => typeof t === 'string'
							)
						: []
					return { event, tags }
				})
				.catch((e: unknown) => {
					if (e instanceof Error && 'status' in e && (e as { status: number }).status === 404)
						return null
					throw e
				}),
		[id]
	)
	if (res.loading) return <Loading />
	if (res.error)
		return <ErrorState title="Couldn't load this event" error={res.error} onRetry={res.reload} />
	const found = res.data
	if (!found)
		return (
			<EmptyState icon={CalendarDays} title="Event not found">
				It was cancelled, or it isn't on your list.
			</EmptyState>
		)
	const { event, tags } = found
	if (event.CreatorPlayerId !== account.accountId)
		return (
			<EmptyState
				icon={CalendarDays}
				title="Only the host can edit this event"
				action={
					<ButtonLink href={eventHref(id, event.Name)} variant="outline">
						View the event
					</ButtonLink>
				}
			>
				This one belongs to another player.
			</EmptyState>
		)
	return <EventForm key={id} mode="edit" initial={valuesOf(event, tags)} event={event} />
}

// ---------------------------------------------------------------------------------------------
// The form
// ---------------------------------------------------------------------------------------------

function EventForm({
	mode,
	initial,
	event,
}: {
	mode: 'create' | 'edit'
	initial: EventValues
	event?: EventDetail
}) {
	const { hosts } = useConfig()
	const { roles } = useSignedIn()
	// Only these accounts may make an event multi-instance or change its settings; `api` refuses
	// the write from anyone else, so the controls are not drawn for them.
	const host = roles.broadcaster === true
	const editing = mode === 'edit'
	const [saved, setSaved] = useState(initial)
	const [draft, setDraft] = useState(initial)
	const [errors, setErrors] = useState<EventErrors>({})
	const [saving, setSaving] = useState(false)
	const [tagText, setTagText] = useState('')
	const [tagError, setTagError] = useState<string | null>(null)
	const [uploading, setUploading] = useState(false)
	const [cropping, setCropping] = useState<File | null>(null)
	const picker = useRef<HTMLInputElement>(null)

	const set = <K extends keyof EventValues>(key: K, value: EventValues[K]) => {
		setDraft((d) => ({ ...d, [key]: value }))
		setErrors({})
	}
	const dirty = JSON.stringify(draft) !== JSON.stringify(saved)

	useEffect(() => {
		if (!dirty || !editing) return
		const warn = (e: BeforeUnloadEvent) => e.preventDefault()
		window.addEventListener('beforeunload', warn)
		return () => window.removeEventListener('beforeunload', warn)
	}, [dirty, editing])

	// the site's suggestions for tags, the same chips the game offers; the form works without them
	const suggestions = useResource(
		(signal) =>
			call<{ PinnedFilters?: unknown }>(`${hosts.api}/api/playerevents/v1/tagfilters`, {
				auth: true,
				signal,
			})
				.then((r) =>
					Array.isArray(r?.PinnedFilters)
						? (r.PinnedFilters as unknown[]).filter((t): t is string => typeof t === 'string')
						: []
				)
				.catch(() => [] as string[]),
		[hosts.api]
	)

	const addTag = (raw: string) => {
		const tag = normalizeTag(raw)
		if (!tag) return
		const problem = tagProblem(tag)
		if (problem) return setTagError(problem)
		if (draft.tags.includes(tag)) {
			setTagText('')
			return setTagError(null)
		}
		if (draft.tags.length >= EVENT_LIMITS.tags)
			return setTagError(`Use ${EVENT_LIMITS.tags} tags at most.`)
		set('tags', [...draft.tags, tag])
		setTagText('')
		setTagError(null)
	}

	const uploadPicture = async (blob: Blob) => {
		setCropping(null)
		setUploading(true)
		setErrors((e) => ({ ...e, image: undefined }))
		try {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 4 }))
			fd.append('image', blob, 'event.jpg')
			const up = await call<{ ImageName?: unknown }>(`${hosts.api}/api/images/v4/uploadsaved`, {
				auth: true,
				body: { multipart: fd },
			})
			if (typeof up.ImageName !== 'string' || !up.ImageName)
				throw new Error("The upload didn't return an image name.")
			setDraft((d) => ({ ...d, imageName: up.ImageName as string }))
		} catch (e) {
			setErrors((x) => ({ ...x, image: messageOf(e) }))
		} finally {
			setUploading(false)
		}
	}

	const choosePicture = (el: HTMLInputElement) => {
		const file = el.files?.[0]
		el.value = ''
		if (!file) return
		if (!isJpegOrPng(file))
			return setErrors((e) => ({ ...e, image: 'Pick a JPEG or PNG picture.' }))
		if (file.size > MAX_PICTURE_BYTES)
			return setErrors((e) => ({ ...e, image: 'Pick a picture of 8 MB or less.' }))
		setCropping(file)
	}

	const create = async () => {
		const found = validateEvent(draft)
		if (hasErrors(found)) return setErrors(found)
		setSaving(true)
		setErrors({})
		try {
			const r = await call<Envelope>(`${hosts.api}/api/playerevents/v2`, {
				auth: true,
				body: { json: createBody(draft, host) },
				emptyBadRequest: API_ENVELOPE_FALLBACK,
			})
			const made = r?.PlayerEvent
			toast.success('Event created.')
			navigate(made ? eventHref(made.PlayerEventId, made.Name) : '/account/events')
		} catch (e) {
			setErrors({ form: messageOf(e) })
			setSaving(false)
		}
	}

	const update = async () => {
		const found = validateEvent(draft, { saved })
		if (hasErrors(found)) return setErrors(found)
		const requests = editRequests(saved, draft, host)
		if (!requests.length) return
		setSaving(true)
		setErrors({})
		let next = saved
		const errs: EventErrors = {}
		for (const req of requests) {
			try {
				await call(`${hosts.api}/api/playerevents/v2/${event!.PlayerEventId}${req.path}`, {
					method: req.method,
					auth: true,
					body: req.body,
					emptyBadRequest: req.refusal,
				})
				next = applied(next, draft, req)
			} catch (e) {
				const message = messageOf(e)
				for (const f of req.fields) errs[f] = message
			}
		}
		setSaved(next)
		// what was refused stays as typed, so it can be fixed and sent again
		setErrors(errs)
		setSaving(false)
		if (!hasErrors(errs)) toast.success('Saved.')
	}

	const submit = (e: FormEvent) => {
		e.preventDefault()
		if (saving || uploading) return
		void (editing ? update() : create())
	}

	const remove = async () => {
		const r = await call<{ Result?: unknown }>(
			`${hosts.api}/api/playerevents/v2/delete/${event!.PlayerEventId}`,
			{ method: 'POST', auth: true }
		)
		if (r?.Result !== 0) throw new Error("Couldn't cancel the event.")
		toast.success(`${saved.name} was cancelled.`)
		navigate('/account/events')
	}

	const busy = saving || uploading
	const broadcasting =
		event?.BroadcastingRoomInstanceId !== null && event?.BroadcastingRoomInstanceId !== undefined
	const state = event ? eventState(event) : null

	return (
		<div className="grid max-w-3xl gap-6">
			{editing && event ? (
				<div className="flex flex-wrap items-center gap-2">
					{state === 'live' ? (
						<StatusBadge tone="success" pulse>
							Live
						</StatusBadge>
					) : state === 'ended' ? (
						<StatusBadge>Ended</StatusBadge>
					) : (
						<StatusBadge tone="info">Upcoming</StatusBadge>
					)}
					{broadcasting ? (
						<StatusBadge tone="success">
							<Radio className="size-3" aria-hidden /> Broadcasting
						</StatusBadge>
					) : null}
					<ButtonLink href={eventHref(event.PlayerEventId, saved.name)} variant="outline" size="sm">
						<ExternalLink /> View event page
					</ButtonLink>
				</div>
			) : null}

			<form onSubmit={submit} className="grid gap-6" noValidate>
				<SettingsCard title="Details" description="What players see on the event page.">
					<LabeledField
						label="Name"
						htmlFor="ev-name"
						hint={`${glyphs(draft.name.trim())} of ${EVENT_LIMITS.name}`}
					>
						<Input
							id="ev-name"
							value={draft.name}
							maxLength={EVENT_LIMITS.name + 10}
							disabled={saving}
							aria-invalid={errors.name ? true : undefined}
							onChange={(e) => set('name', e.target.value)}
						/>
						<ErrorText>{errors.name}</ErrorText>
					</LabeledField>
					<LabeledField
						label="Description"
						htmlFor="ev-description"
						hint={`${glyphs(draft.description)} of ${EVENT_LIMITS.description}`}
					>
						<Textarea
							id="ev-description"
							rows={4}
							value={draft.description}
							disabled={saving}
							aria-invalid={errors.description ? true : undefined}
							onChange={(e) => set('description', e.target.value)}
						/>
						<ErrorText>{errors.description}</ErrorText>
					</LabeledField>
					<div className="grid gap-2">
						<span className="text-sm leading-none font-medium">Picture</span>
						<ImageBox
							src={imageUrl(hosts.img, draft.imageName, 512)}
							placeholder={CalendarDays}
							alt={draft.imageName ? 'The event picture' : ''}
							className="max-w-sm rounded-2xl ring-1 ring-border"
						/>
						<div className="flex flex-wrap gap-2">
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy}
								onClick={() => picker.current?.click()}
							>
								{uploading ? <Spinner /> : <ImageUp />}
								{uploading ? 'Uploading…' : draft.imageName ? 'Change picture' : 'Add a picture'}
							</Button>
							{draft.imageName ? (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={busy}
									onClick={() => set('imageName', null)}
								>
									Remove picture
								</Button>
							) : null}
						</div>
						<input
							ref={picker}
							type="file"
							accept="image/jpeg,image/png"
							className="hidden"
							aria-label="Choose an event picture"
							onChange={(e) => choosePicture(e.currentTarget)}
						/>
						<p className="text-xs text-muted-foreground">
							JPEG or PNG, up to 8 MB. You crop it to 16:9 first.
						</p>
						<ErrorText>{errors.image}</ErrorText>
					</div>
				</SettingsCard>

				<SettingsCard title="When and where" description="The room it happens in, and when.">
					<RoomField
						value={draft.roomId}
						onChange={(id) => {
							// another room has other subrooms: back to its main one
							if (id === draft.roomId) return
							setDraft((d) => ({ ...d, roomId: id, subRoomId: null }))
							setErrors({})
						}}
						error={errors.room}
						disabled={saving}
					/>
					<SubroomField
						roomId={draft.roomId}
						value={draft.subRoomId}
						onChange={(id) => set('subRoomId', id)}
						disabled={saving}
					/>
					<div className="grid gap-5 sm:grid-cols-2">
						<LabeledField label="Starts" htmlFor="ev-start">
							<Input
								id="ev-start"
								type="datetime-local"
								value={draft.start}
								disabled={saving}
								aria-invalid={errors.start ? true : undefined}
								onChange={(e) => set('start', e.target.value)}
							/>
							<ErrorText>{errors.start}</ErrorText>
						</LabeledField>
						<LabeledField label="Ends" htmlFor="ev-end">
							<Input
								id="ev-end"
								type="datetime-local"
								value={draft.end}
								disabled={saving}
								aria-invalid={errors.end ? true : undefined}
								onChange={(e) => set('end', e.target.value)}
							/>
							<ErrorText>{errors.end}</ErrorText>
						</LabeledField>
					</div>
					<p className="text-xs text-muted-foreground">
						Times are in your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone}). An
						event can run for 24 hours at most.
					</p>
				</SettingsCard>

				<SettingsCard title="Who can see it" description="Choose where the event shows up.">
					<LabeledField
						label="Visibility"
						htmlFor="ev-visibility"
						hint={VISIBILITY_HINTS[draft.visibility]}
					>
						<OptionSelect
							id="ev-visibility"
							value={draft.visibility}
							onValueChange={(v) => set('visibility', v)}
							options={VISIBILITY_OPTIONS}
							disabled={saving}
							className="sm:w-60"
						/>
						<ErrorText>{errors.access}</ErrorText>
					</LabeledField>
				</SettingsCard>

				<SettingsCard
					title="Tags"
					description={`Up to ${EVENT_LIMITS.tags}. Players can filter events by tag.`}
				>
					<LabeledField label="Tags" htmlFor="ev-tag" hint="Press Enter to add one.">
						{draft.tags.length > 0 ? (
							<ul className="flex flex-wrap gap-2" aria-label="Current tags">
								{draft.tags.map((t) => (
									<li
										key={t}
										className="inline-flex items-center gap-1 rounded-full bg-muted py-1 pr-1 pl-3 text-sm"
									>
										#{t}
										<button
											type="button"
											aria-label={`Remove tag ${t}`}
											disabled={saving}
											onClick={() =>
												set(
													'tags',
													draft.tags.filter((x) => x !== t)
												)
											}
											className="inline-flex size-6 items-center justify-center rounded-full outline-none hover:bg-foreground/10 focus-visible:ring-[3px] focus-visible:ring-ring/50"
										>
											<X className="size-3.5" aria-hidden />
										</button>
									</li>
								))}
							</ul>
						) : null}
						<div className="flex gap-2">
							<Input
								id="ev-tag"
								value={tagText}
								disabled={saving}
								placeholder="Add a tag"
								onChange={(e) => {
									setTagText(e.target.value)
									setTagError(null)
								}}
								onKeyDown={(e) => {
									if (e.key !== 'Enter') return
									e.preventDefault()
									addTag(tagText)
								}}
							/>
							<Button
								type="button"
								variant="outline"
								disabled={saving || !tagText.trim()}
								onClick={() => addTag(tagText)}
							>
								<Plus /> Add
							</Button>
						</div>
						{(suggestions.data ?? []).filter((t) => !draft.tags.includes(t)).length ? (
							<ul className="flex flex-wrap gap-2" aria-label="Suggested tags">
								{(suggestions.data ?? [])
									.filter((t) => !draft.tags.includes(t))
									.map((t) => (
										<li key={t}>
											<button
												type="button"
												aria-label={`Add tag ${t}`}
												disabled={saving}
												onClick={() => addTag(t)}
												className="rounded-full border px-3 py-1 text-sm text-muted-foreground outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
											>
												#{t}
											</button>
										</li>
									))}
							</ul>
						) : null}
						<ErrorText>{tagError ?? errors.tags}</ErrorText>
					</LabeledField>
				</SettingsCard>

				{/* An event made multi-instance before its creator needed access can still be turned back. */}
				{host || saved.multiInstance ? (
					<SettingsCard
						title="Overflow Instances"
						description="Set if your event can expand to more copies of the room if attendance is larger than room capacity"
					>
						<LabeledField
							label="Instances"
							htmlFor="ev-overflow"
							hint={
								host
									? undefined
									: 'You can turn overflow off. Turning it on or changing it needs event broadcasting access.'
							}
						>
							<OptionSelect
								id="ev-overflow"
								value={draft.multiInstance ? 'multi' : 'single'}
								onValueChange={(v) => set('multiInstance', v === 'multi')}
								options={OVERFLOW_OPTIONS}
								disabled={saving}
								className="sm:w-60"
							/>
						</LabeledField>
						<ErrorText>{errors.multi}</ErrorText>
						{host && draft.multiInstance ? (
							<>
								<div className="grid gap-1">
									<div className="flex items-center justify-between gap-6">
										<label htmlFor="ev-chat" className="text-sm font-medium">
											Shared Room Chat
										</label>
										<Switch
											id="ev-chat"
											checked={draft.chat}
											onCheckedChange={(v) => set('chat', v)}
											disabled={saving}
											aria-describedby="ev-chat-hint"
										/>
									</div>
									<p id="ev-chat-hint" className="text-xs text-muted-foreground">
										Attendees are able to communicate with each other across instances using room
										chat.
									</p>
								</div>
								<LabeledField
									label="Who can Broadcast"
									htmlFor="ev-broadcast-by"
									hint={broadcasting ? 'This event is broadcasting now.' : undefined}
								>
									<OptionSelect
										id="ev-broadcast-by"
										value={draft.broadcastBy}
										onValueChange={(v) => set('broadcastBy', v)}
										options={BROADCAST_OPTIONS}
										disabled={saving}
										className="sm:w-60"
									/>
								</LabeledField>
								<LabeledField label="Who can Request to Broadcast" htmlFor="ev-request-by">
									<OptionSelect
										id="ev-request-by"
										value={draft.requestBy}
										onValueChange={(v) => set('requestBy', v)}
										options={REQUEST_OPTIONS}
										disabled={saving}
										className="sm:w-60"
									/>
								</LabeledField>
							</>
						) : null}
					</SettingsCard>
				) : null}

				<ErrorText>{errors.form}</ErrorText>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" disabled={busy || (editing && !dirty)}>
						{saving ? <Spinner /> : null}
						{editing
							? saving
								? 'Saving…'
								: 'Save changes'
							: saving
								? 'Creating…'
								: 'Create event'}
					</Button>
					{editing && dirty ? (
						<Button
							type="button"
							variant="ghost"
							disabled={busy}
							onClick={() => {
								setDraft(saved)
								setErrors({})
								setTagError(null)
							}}
						>
							Discard changes
						</Button>
					) : null}
					{!editing ? (
						<ButtonLink href="/account/events" variant="ghost">
							Cancel
						</ButtonLink>
					) : null}
					{editing && dirty && !busy ? (
						<span className="text-sm text-muted-foreground">You have unsaved changes.</span>
					) : null}
				</div>
			</form>

			{editing && event ? (
				<section className="grid gap-3 rounded-3xl border border-dashed p-6">
					<h2 className="font-display text-lg font-bold">Cancel event</h2>
					<p className="text-sm text-muted-foreground">
						It's removed for everyone and the players who were going are told. This can't be undone.
					</p>
					<div>
						<ConfirmButton
							label="Cancel event"
							title={`Cancel ${saved.name}?`}
							description="The event is deleted along with its RSVPs. Players who were going see it disappear."
							confirmLabel="Cancel event"
							pendingLabel="Cancelling…"
							dismissLabel="Keep it"
							onConfirm={remove}
						/>
					</div>
				</section>
			) : null}

			{cropping ? (
				<CropDialog
					file={cropping}
					noun="event picture"
					onCancel={() => setCropping(null)}
					onCrop={(blob) => void uploadPicture(blob)}
				/>
			) : null}
		</div>
	)
}

/** The saved values after one write went through: that request's fields take the draft's. */
function applied(saved: EventValues, draft: EventValues, req: EditRequest): EventValues {
	switch (req.path) {
		case '/name':
			return { ...saved, name: draft.name }
		case '/description':
			return { ...saved, description: draft.description }
		case '/time':
			return { ...saved, start: draft.start, end: draft.end }
		case '/accessibility':
			return { ...saved, visibility: draft.visibility }
		case '/tags':
			return { ...saved, tags: draft.tags }
		case '/multiinstance':
			return {
				...saved,
				multiInstance: draft.multiInstance,
				chat: draft.chat,
				broadcastBy: draft.broadcastBy,
				requestBy: draft.requestBy,
			}
		default:
			return {
				...saved,
				roomId: draft.roomId,
				subRoomId: draft.subRoomId,
				imageName: draft.imageName,
			}
	}
}

// ---------------------------------------------------------------------------------------------
// Settings pieces
// ---------------------------------------------------------------------------------------------

/** Who can request to broadcast: the same wire enum as who can broadcast, with `None` as "Nobody". */
const REQUEST_OPTIONS = PERMISSION_OPTIONS

const OVERFLOW_OPTIONS: ReadonlyArray<readonly ['single' | 'multi', string]> = [
	['single', 'Single Instance Only'],
	['multi', 'Overflow Instances Allowed'],
]

/** A titled card with a one-line description, the way the game groups its event settings. */
function SettingsCard({
	title,
	description,
	children,
}: {
	title: string
	description: string
	children: ReactNode
}) {
	return (
		<Card>
			<CardHeader>
				<CardTitle>{title}</CardTitle>
				<CardDescription>{description}</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-5">{children}</CardContent>
		</Card>
	)
}

// ---------------------------------------------------------------------------------------------
// The room picker
// ---------------------------------------------------------------------------------------------

function RoomField({
	value,
	onChange,
	error,
	disabled,
}: {
	value: number | null
	onChange: (id: number) => void
	error?: string
	disabled?: boolean
}) {
	const { hosts } = useConfig()
	const [picked, setPicked] = useState<Room | null>(null)
	const [open, setOpen] = useState(value === null)
	const known = picked?.RoomId === value ? picked : null
	const lookup = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/bulk?id=${value}`, { signal })
				.then((r) =>
					Array.isArray(r) ? ((r as Room[]).find((x) => x?.RoomId === value) ?? null) : null
				)
				.catch(() => null),
		[value],
		value !== null && known === null
	)
	const room = known ?? lookup.data ?? null
	return (
		<div className="grid content-start gap-2" role="group" aria-labelledby="ev-room-label">
			<span id="ev-room-label" className="text-sm leading-none font-medium">
				Room
			</span>
			{value !== null ? (
				<div className="flex items-center gap-3 rounded-xl border p-2">
					<ImageBox
						src={imageUrl(hosts.img, room?.ImageName || null, 128)}
						placeholder={DoorOpen}
						className="w-20 shrink-0"
					/>
					<span className="min-w-0 flex-1 truncate font-medium">
						{room ? roomName(room.Name) : `Room #${value}`}
					</span>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={disabled}
						aria-expanded={open}
						onClick={() => setOpen((o) => !o)}
					>
						Change room
					</Button>
				</div>
			) : null}
			{open ? (
				<RoomPicker
					disabled={disabled}
					onPick={(r) => {
						setPicked(r)
						onChange(r.RoomId)
						setOpen(false)
					}}
				/>
			) : null}
			<ErrorText>{error}</ErrorText>
		</div>
	)
}

/** The subroom the event opens in. Hidden until the room has more than one; the first is the main one. */
function SubroomField({
	roomId,
	value,
	onChange,
	disabled,
}: {
	roomId: number | null
	value: number | null
	onChange: (id: number) => void
	disabled?: boolean
}) {
	const { hosts } = useConfig()
	const lookup = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/bulk?id=${roomId}`, { signal })
				.then((r) =>
					Array.isArray(r) ? ((r as Room[]).find((x) => x?.RoomId === roomId)?.SubRooms ?? []) : []
				)
				.catch(() => [] as SubRoom[]),
		[roomId],
		roomId !== null
	)
	const subs = roomId === null ? [] : (lookup.data ?? [])
	if (subs.length < 2) return null
	const options: Array<readonly [string, string]> = subs.map((s) => [
		String(s.SubRoomId),
		s.Name || `Subroom ${s.SubRoomId}`,
	])
	const current = value ?? subs[0]!.SubRoomId
	// a pinned subroom the room no longer lists still shows, rather than a blank select
	if (!subs.some((s) => s.SubRoomId === current))
		options.push([String(current), `Subroom ${current}`])
	return (
		<LabeledField
			label="Subroom"
			htmlFor="ev-subroom"
			hint="Where in the room the event starts. The first one is the main subroom."
		>
			<OptionSelect
				id="ev-subroom"
				value={String(current)}
				onValueChange={(v) => onChange(Number(v))}
				options={options}
				disabled={disabled}
				className="sm:w-60"
			/>
		</LabeledField>
	)
}

/** Your rooms, or public rooms matching what is typed. */
function RoomPicker({ onPick, disabled }: { onPick: (room: Room) => void; disabled?: boolean }) {
	const { hosts } = useConfig()
	const [text, setText] = useState('')
	const query = useDebounced(text.trim(), 250)
	const res = useResource(
		(signal) =>
			query
				? call<unknown>(
						`${hosts.rooms}/rooms/search/name?query=${encodeURIComponent(query)}&take=8`,
						{
							signal,
						}
					).then((r) =>
						Array.isArray(r)
							? (r as Room[])
							: Array.isArray((r as { Results?: unknown })?.Results)
								? (r as { Results: Room[] }).Results
								: []
					)
				: call<unknown>(`${hosts.rooms}/rooms/ownedby/me`, { auth: true, signal }).then((r) =>
						Array.isArray(r) ? (r as Room[]) : []
					),
		[query]
	)
	const rooms = res.data ?? []
	return (
		<div className="grid gap-2 rounded-xl border p-3">
			<div className="relative">
				<Search
					className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
					aria-hidden
				/>
				<Input
					type="search"
					aria-label="Search public rooms"
					placeholder="Search public rooms by name"
					className="pl-9"
					value={text}
					disabled={disabled}
					onChange={(e) => setText(e.target.value)}
				/>
			</div>
			<p className="text-xs font-medium text-muted-foreground">
				{query ? `Public rooms matching “${query}”` : 'Your rooms'}
			</p>
			{res.loading && !rooms.length ? (
				<div role="status" aria-label="Loading rooms" className="grid gap-2">
					<Skeleton className="h-12 rounded-lg" />
					<Skeleton className="h-12 rounded-lg" />
				</div>
			) : res.error ? (
				<ErrorText>{res.error}</ErrorText>
			) : !rooms.length ? (
				<p className="py-2 text-sm text-muted-foreground">
					{query
						? 'No public rooms match that.'
						: 'You have no rooms yet. Search for a public one.'}
				</p>
			) : (
				<ul aria-label="Rooms" className="grid max-h-64 gap-1 overflow-y-auto">
					{rooms.map((r) => (
						<li key={r.RoomId}>
							<button
								type="button"
								disabled={disabled}
								onClick={() => onPick(r)}
								className={cn(
									'flex w-full items-center gap-3 rounded-lg p-1.5 text-left outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50'
								)}
							>
								<ImageBox
									src={imageUrl(hosts.img, r.ImageName || null, 128)}
									placeholder={DoorOpen}
									className="w-16 shrink-0"
								/>
								<span className="min-w-0 truncate text-sm font-medium">{roomName(r.Name)}</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</div>
	)
}
