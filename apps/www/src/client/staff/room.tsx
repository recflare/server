/**
 * The room page. the www worker has no room record or room moderation routes, so this is
 * the previous client's staff room tools, straight on the game services: the room from
 * `{rooms}` `GET /rooms?id=`, unlist (`PUT /rooms/:id/exclude`), unpublish
 * (`PUT /rooms/:id/accessibility`), clear instances (`{match}` `POST /room/:id/instances/clear`),
 * delete (`DELETE /rooms/:id`, developers), and the room token gift for developers.
 */
import { DoorOpen } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Facts } from '@/components/app/data'
import { EmptyState, ErrorState, Loading } from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { localDateTime, plural, roomName } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { useSignedIn } from '@/lib/session'

import { ConfirmButton, matchHostOf, PlayerLink, useStaffNames } from './common'
import {
	BackButton,
	IdChip,
	Page,
	PageHeader,
	Panel,
	SettingRow,
	SettingsList,
	SettingSwitch,
	StatusChip,
} from './kit'
import { DeleteRoomRow, RoomConsumableCard, RoomGiftCard } from './room-staff'

/** The room as `{rooms}` answers it (the fields this page reads). */
export interface StaffRoomView {
	RoomId: number
	Name: string
	Description?: string
	CreatorAccountId?: number
	ImageName?: string | null
	Accessibility: number
	CreatedAt?: string
	MaxPlayers?: number
	ExcludeFromLists?: boolean
	ExcludeFromSearch?: boolean
}

const PRIVATE = 0
const VISIBILITY: Record<number, string> = {
	0: 'Private',
	1: 'Public',
	2: 'Unlisted',
	3: 'Developers only',
	4: 'Developers only, unlisted',
}

/** `{ success, error, value }`, the envelope `rooms`' staff routes answer. */
interface Envelope {
	success?: boolean
	error?: string
	value?: StaffRoomView | null
}

function unwrap(r: Envelope, fallback: string): StaffRoomView {
	if (!r.success || !r.value) throw new Error(r.error || fallback)
	return r.value
}

/** `/rooms/<id>`. */
export function RoomPage({ id }: { id: number }) {
	const { hosts } = useConfig()
	const developer = useSignedIn().roles.developer === true
	const [deleted, setDeleted] = useState(false)
	const res = useResource(
		(signal) =>
			call<StaffRoomView | Record<string, never>>(`${hosts.rooms}/rooms?id=${id}`, {
				auth: true,
				signal,
			}).then((r) => ('RoomId' in r ? (r as StaffRoomView) : null)),
		[id, hosts.rooms]
	)
	const room = res.data
	const names = useStaffNames([room?.CreatorAccountId])
	if (deleted) {
		return (
			<EmptyState icon={DoorOpen} title="Room deleted">
				It's gone for everyone.
			</EmptyState>
		)
	}
	if (res.loading && room === undefined) return <Loading />
	if (res.error) {
		return (
			<Page>
				<BackButton fallback="/rooms" />
				<ErrorState title="Couldn't load this room" error={res.error} onRetry={res.reload} />
			</Page>
		)
	}
	if (!room) {
		return (
			<EmptyState icon={DoorOpen} title="No such room">
				There's no room #{id}.
			</EmptyState>
		)
	}
	const update = (next: Partial<StaffRoomView>) => res.set({ ...room, ...next })
	const listed = !(room.ExcludeFromLists === true || room.ExcludeFromSearch === true)
	const image = imageUrl(hosts.img, room.ImageName ?? null, 256)
	return (
		<Page>
			<PageHeader
				back={<BackButton fallback="/rooms" />}
				title={roomName(room.Name)}
				badges={<IdChip id={id} />}
				meta={
					<>
						<StatusChip tone={room.Accessibility === PRIVATE ? 'warning' : 'neutral'}>
							{VISIBILITY[room.Accessibility] ?? `Visibility ${room.Accessibility}`}
						</StatusChip>
						{listed ? null : <StatusChip tone="warning">Unlisted by staff</StatusChip>}
					</>
				}
				actions={
					hosts.www ? (
						<Button asChild variant="outline">
							<a
								href={`${hosts.www}/rooms/${encodeURIComponent(room.Name)}`}
								target="_blank"
								rel="noreferrer"
							>
								Public page
							</a>
						</Button>
					) : null
				}
			/>
			<div className="grid items-start gap-6 lg:grid-cols-2">
				<Panel title="At a glance">
					{image ? (
						<img src={image} alt="" className="mb-4 aspect-video w-full rounded-xl object-cover" />
					) : null}
					<Facts
						items={[
							[
								'Owner',
								room.CreatorAccountId ? (
									<PlayerLink
										key="owner"
										id={room.CreatorAccountId}
										person={names(room.CreatorAccountId)}
									/>
								) : (
									'—'
								),
							],
							['Created', room.CreatedAt ? localDateTime(room.CreatedAt, '—') : '—'],
							['Max players', room.MaxPlayers ?? '—'],
							['Description', room.Description || '—'],
						]}
					/>
				</Panel>
				<Panel title="Moderation" description="Each change is on the audit log.">
					<SettingsList>
						<ListingSwitch room={room} listed={listed} onChange={update} />
						<SettingRow
							title="Publishing"
							description={
								room.Accessibility === PRIVATE
									? 'Private. Only its creator and people they gave a role can get in.'
									: 'Makes it private. Nothing is deleted. The creator can publish it again.'
							}
							actions={
								room.Accessibility === PRIVATE ? null : (
									<ConfirmButton
										label="Unpublish"
										title={`Unpublish ${roomName(room.Name)}?`}
										description="It becomes private. Only its creator and people in its roles can see or join it."
										confirmLabel="Unpublish"
										pendingLabel="Unpublishing…"
										onConfirm={async () => {
											const r = await call<Envelope>(`${hosts.rooms}/rooms/${id}/accessibility`, {
												method: 'PUT',
												auth: true,
												body: { form: { accessibility: String(PRIVATE) } },
											})
											update({
												Accessibility: unwrap(r, "The room's visibility wasn't changed.")
													.Accessibility,
											})
											toast.success(`${roomName(room.Name)} is unpublished.`)
										}}
									/>
								)
							}
						/>
						<ClearInstancesRow room={room} />
					</SettingsList>
				</Panel>
				{developer ? <RoomGiftCard roomId={id} name={room.Name} /> : null}
				{developer ? <RoomConsumableCard roomId={id} name={room.Name} /> : null}
				{developer ? (
					<Panel title="Danger zone" tone="destructive">
						<DeleteRoomRow roomId={id} name={room.Name} onDeleted={() => setDeleted(true)} />
					</Panel>
				) : null}
			</div>
		</Page>
	)
}

/** Listed in the feeds and search, or not: both flags move together. */
function ListingSwitch({
	room,
	listed,
	onChange,
}: {
	room: StaffRoomView
	listed: boolean
	onChange: (next: Partial<StaffRoomView>) => void
}) {
	const { hosts } = useConfig()
	const [busy, setBusy] = useState(false)
	return (
		<SettingSwitch
			title="Listed"
			description="Off hides it from room feeds and search. The room and its link still work."
			checked={listed}
			disabled={busy}
			onCheckedChange={(v) => {
				setBusy(true)
				call<Envelope>(`${hosts.rooms}/rooms/${room.RoomId}/exclude`, {
					method: 'PUT',
					auth: true,
					body: { form: { excluded: String(!v) } },
				})
					.then((r) => {
						const next = unwrap(r, "The room's listing wasn't changed.")
						onChange({
							ExcludeFromLists: next.ExcludeFromLists,
							ExcludeFromSearch: next.ExcludeFromSearch,
						})
						toast.success(v ? 'Listed again.' : 'Unlisted.')
					})
					.catch((e: unknown) => toast.error(messageOf(e)))
					.finally(() => setBusy(false))
			}}
		/>
	)
}

/** Close every instance of the room; the players in them are moved out. */
function ClearInstancesRow({ room }: { room: StaffRoomView }) {
	const { hosts } = useConfig()
	return (
		<SettingRow
			title="Instances"
			description="Closes every open instance and moves its players elsewhere."
			actions={
				<ConfirmButton
					label="Clear instances"
					title={`Clear every instance of ${roomName(room.Name)}?`}
					description="Everyone is moved out and every open instance closes."
					confirmLabel="Clear instances"
					pendingLabel="Clearing…"
					onConfirm={async () => {
						const match = matchHostOf(hosts)
						const r = await call<{
							deleted?: number[]
							players?: Array<{ playerId: number; roomInstanceId?: number }>
						}>(`${match}/room/${room.RoomId}/instances/clear`, { method: 'POST', auth: true })
						const n = r.deleted?.length ?? 0
						const players = r.players ?? []
						const moved = players.filter((p) => p.roomInstanceId !== undefined).length
						toast.success(
							n === 0
								? 'It had no instances.'
								: `Cleared ${plural(n, 'instance')}. Moved ${plural(moved, 'player')}${
										players.length > moved ? `, ${players.length - moved} couldn't be moved` : ''
									}.`
						)
					}}
				/>
			}
		/>
	)
}
