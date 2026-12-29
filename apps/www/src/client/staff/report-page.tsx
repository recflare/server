import { ExternalLink, Gavel, History, Puzzle } from 'lucide-react'
import { toast } from 'sonner'

import { Facts } from '@/components/app/data'
import { EmptyState, ErrorState, ListSkeleton } from '@/components/app/feedback'
import { ButtonLink, ExternalButton } from '@/components/app/links'
import { BanEndText } from '@/components/app/status'
import { ImageBox } from '@/components/media'
import { ApiError, call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { banState, imageUrl, reportKind } from '@/lib/domain'
import { utcMinute } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { categoryLabel } from '@/lib/labels'
import { Link, navigate } from '@/lib/router'
import { DeleteInventionButton, pickInvention } from '@/site/invention'

import { PlayerLink, staffCall, useStaffNames } from './common'
import { BackButton, Page, PageHeader, Panel, StatusChip } from './kit'
import { LinkedAccounts, ReportDetails, ReportedContent } from './moderation'
import { hasBanRecord, LiftBanButton, ReportRowMenu } from './report-table'

import type { ReactNode } from 'react'
import type { ReportRow } from '@/lib/domain'
import type { Tone } from './kit'

/** A report that is not there (deleted, or never was) comes back as `null`, not as an error. */
async function loadReport(id: number, signal: AbortSignal): Promise<ReportRow | null> {
	try {
		return await staffCall<ReportRow>(`/reports/${id}`, { signal })
	} catch (e) {
		if (e instanceof ApiError && e.status === 404) return null
		throw e
	}
}

const utc = (iso: string) => `${utcMinute(iso)} UTC`

function statusOf(row: ReportRow): { tone: Tone; label: string } {
	const s = banState(row)
	if (s.kind === 'banned') return { tone: 'danger', label: 'Banned' }
	if (s.kind === 'expired') return { tone: 'neutral', label: 'Ban expired' }
	if (s.kind === 'lifted') return { tone: 'warning', label: 'Ban lifted' }
	return { tone: 'neutral', label: 'Open' }
}

function RoomLink({ id }: { id: number }) {
	return <Link href={`/rooms/${id}`}>Room #{id}</Link>
}

/**
 * The reported invention, published or not, with its store page and a takedown. `api` serves an
 * unpublished one to staff tokens (moderators and developers), and leaves out a deleted one.
 */
function ReportedInvention({ id }: { id: number }) {
	const { hosts } = useConfig()
	const res = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/inventions/v2/batch?id=${id}`, { auth: true, signal }).then(
				(list) => pickInvention(list, id, true)
			),
		[id, hosts.api]
	)
	const inv = res.data
	const names = useStaffNames([inv?.CreatorPlayerId])
	if (!inv) {
		return (
			<Panel title="Reported invention">
				{res.error ? (
					<ErrorState title="Couldn't load this invention" error={res.error} onRetry={res.reload} />
				) : res.data === null ? (
					<p className="text-sm text-muted-foreground">Invention #{id} no longer exists.</p>
				) : (
					<ListSkeleton rows={2} />
				)}
			</Panel>
		)
	}
	const name = inv.Name || 'Untitled invention'
	return (
		<Panel title="Reported invention">
			<div className="grid gap-4">
				<ImageBox
					src={imageUrl(hosts.img, inv.ImageName || null, 512)}
					placeholder={Puzzle}
					className="max-w-md rounded-lg border"
				/>
				<Facts
					items={[
						['Name', name],
						['Description', inv.Description || 'No description.'],
						[
							'Creator',
							<PlayerLink
								key="creator"
								id={inv.CreatorPlayerId}
								person={names(inv.CreatorPlayerId)}
							/>,
						],
						['State', inv.IsPublished ? 'Published' : 'Unpublished'],
					]}
				/>
				<div className="flex flex-wrap gap-2">
					{hosts.www ? (
						<ExternalButton
							href={`${hosts.www}/d/store/invention/${id}`}
							variant="outline"
							size="sm"
						>
							<ExternalLink /> View invention
						</ExternalButton>
					) : null}
					<DeleteInventionButton
						invention={inv}
						onDeleted={() => {
							toast.success(`Deleted ${name}.`)
							res.set(null)
						}}
					/>
				</div>
			</div>
		</Panel>
	)
}

/** `/reports/<id>`: one report in full, with what staff can do about it. */
export function ReportPage({ reportId }: { reportId: number }) {
	const res = useResource((signal) => loadReport(reportId, signal), [reportId])
	const { hosts } = useConfig()
	const row = res.data
	const names = useStaffNames([
		row?.reporter_player_id,
		row?.reported_player_id,
		row?.banned_by_player_id,
		row?.unbanned_by_player_id,
	])
	const back = <BackButton fallback="/reports" />
	const title = `Report #${reportId}`

	if (!row) {
		return (
			<Page>
				<PageHeader back={back} title={title} />
				{res.error ? (
					<ErrorState title="Couldn't load this report" error={res.error} onRetry={res.reload} />
				) : res.data === null ? (
					<EmptyState
						title={`Report #${reportId} not found`}
						action={
							<ButtonLink href="/reports/all" variant="outline">
								All reports
							</ButtonLink>
						}
					>
						No report has that number. It may have been deleted.
					</EmptyState>
				) : (
					<Panel title="Report">
						<ListSkeleton rows={4} />
					</Panel>
				)}
			</Page>
		)
	}

	const s = banState(row)
	const status = statusOf(row)

	const facts: Array<[ReactNode, ReactNode]> = [
		['Category', categoryLabel(row.report_category)],
		['Kind', reportKind(row)],
		['Filed', utc(row.created_at)],
		[
			'Reported by',
			<PlayerLink key="by" id={row.reporter_player_id} person={names(row.reporter_player_id)} />,
		],
		[
			'Reported player',
			<PlayerLink key="who" id={row.reported_player_id} person={names(row.reported_player_id)} />,
		],
	]
	if (row.room_id) facts.push(['Filed in room', <RoomLink key="room" id={row.room_id} />])
	if (row.target_room_id)
		facts.push(['Reported room', <RoomLink key="target" id={row.target_room_id} />])
	if (row.event_id) facts.push(['Reported event', `Event #${row.event_id}`])
	if (row.invention_id) facts.push(['Reported invention', `Invention #${row.invention_id}`])
	if (row.custom_avatar_item_id)
		facts.push(['Reported avatar item', `Avatar item ${row.custom_avatar_item_id}`])
	if (row.image_id) {
		facts.push([
			'Reported photo',
			row.image_name ? (
				<a key="photo" href={`${hosts.www}/image/${row.image_id}`} target="_blank" rel="noreferrer">
					Photo #{row.image_id}
				</a>
			) : (
				`Photo #${row.image_id}`
			),
		])
	}

	const banFacts: Array<[ReactNode, ReactNode]> = []
	if (s.kind === 'banned' || s.kind === 'expired') {
		banFacts.push([
			'Ban',
			s.kind === 'expired' ? (
				'Expired'
			) : (
				<>
					Banned <BanEndText expires={s.expires} />
				</>
			),
		])
	}
	if (row.banned === 1 || row.banned_at !== null) {
		banFacts.push([
			'Banned by',
			<PlayerLink key="bb" id={row.banned_by_player_id} person={names(row.banned_by_player_id)} />,
		])
		banFacts.push([
			'Banned at',
			row.banned_at ? utc(row.banned_at) : 'Before ban times were recorded',
		])
	}
	if (row.unbanned_at !== null || row.unbanned_by_player_id !== null) {
		banFacts.push([
			'Lifted by',
			<PlayerLink
				key="lb"
				id={row.unbanned_by_player_id}
				person={names(row.unbanned_by_player_id)}
			/>,
		])
		if (row.unbanned_at) banFacts.push(['Lifted at', utc(row.unbanned_at)])
	}

	return (
		<Page>
			<PageHeader
				back={back}
				title={title}
				badges={<StatusChip tone={status.tone}>{status.label}</StatusChip>}
				description={`${categoryLabel(row.report_category)} · ${reportKind(row)}`}
				actions={
					<>
						<ButtonLink
							href={`/players/${row.reported_player_id}?tab=moderation`}
							variant="outline"
						>
							<History /> Moderation history
						</ButtonLink>
						{s.kind === 'banned' ? (
							<LiftBanButton row={row} onDone={res.reload} />
						) : (
							<ButtonLink href={`/reports/${row.id}/ban`} variant="outline">
								<Gavel /> {s.kind === 'none' ? 'Ban…' : 'Ban again…'}
							</ButtonLink>
						)}
						<ReportRowMenu row={row} names={names} onDone={() => navigate('/reports')} />
					</>
				}
			/>
			<div className="grid gap-6">
				<Panel title="Report">
					<Facts items={facts} />
				</Panel>
				<ReportDetails row={row} />
				{row.details && !row.details_markdown ? (
					<Panel title="Report details">
						<p className="max-w-prose break-words whitespace-pre-wrap">{row.details}</p>
					</Panel>
				) : null}
				<ReportedContent
					row={row}
					onPhotoDeleted={() => {
						toast.success(`Deleted photo #${row.image_id}.`)
						res.set({ ...row, image_name: null })
					}}
				/>
				{row.invention_id ? <ReportedInvention id={row.invention_id} /> : null}
				{hasBanRecord(row) ? (
					<Panel title="Ban">
						<Facts items={banFacts} />
					</Panel>
				) : null}
				<Panel title="Who a ban would also reach">
					<LinkedAccounts playerId={row.reported_player_id} />
				</Panel>
			</div>
		</Page>
	)
}
