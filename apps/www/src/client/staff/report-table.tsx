import { Gavel, MoreHorizontal, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { ConfirmDialog } from '@/components/app/confirm'
import { Tip } from '@/components/app/data'
import { ButtonLink } from '@/components/app/links'
import { BanEndBadge } from '@/components/app/status'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { useConfig } from '@/lib/config'
import { banState, imageUrl, reportDetailsText, reportKind } from '@/lib/domain'
import { utcMinute } from '@/lib/format'
import { categoryLabel } from '@/lib/labels'
import { isPlainLeftClick, Link, navigate } from '@/lib/router'

import { ActionButton, PlayerLink, staffCall, useStaffNames } from './common'
import { StatusChip } from './kit'

import type { MouseEvent } from 'react'
import type { ReportRow } from '@/lib/domain'

/* ---------- Ban state ---------- */

export function BanBadge({
	row,
	names,
}: {
	row: ReportRow
	names: ReturnType<typeof useStaffNames>
}) {
	const s = banState(row)
	if (s.kind === 'banned' || s.kind === 'expired') return <BanEndBadge expires={s.expires} />
	if (s.kind === 'lifted') {
		const who =
			s.by === null ? 'staff' : names(s.by)?.username ? `@${names(s.by)!.username}` : `#${s.by}`
		return <StatusChip tone="warning">Lifted by {who}</StatusChip>
	}
	return null
}

export function LiftBanButton({ row, onDone }: { row: ReportRow; onDone: () => void }) {
	return (
		<ActionButton
			label="Lift ban"
			title="Lift this ban?"
			description="They can play again at once. The report stays, marked as lifted by you."
			confirmLabel="Lift ban"
			confirmVariant="default"
			run={async () => {
				await staffCall(`/reports/${row.id}/ban`, { json: { banned: false } })
				toast.success(`Lifted the ban on report #${row.id}.`)
				onDone()
			}}
		/>
	)
}

/** The report carries ban data (in force, expired or lifted). */
export function hasBanRecord(r: ReportRow) {
	return r.banned === 1 || r.banned_at !== null || r.unbanned_at !== null
}

/** Copy for a report deletion. */
export const DELETE_FOR_GOOD = "It's removed from their history for good."

const handle = (id: number | null, names?: ReturnType<typeof useStaffNames>) => {
	if (id === null) return 'unknown'
	const n = names?.(id)?.username
	return n ? `@${n}` : `#${id}`
}

/** A report's row menu: *Delete report…* removes the report, and any ban it carries, for good. */
export function ReportRowMenu({
	row,
	onDone,
	names,
}: {
	row: ReportRow
	onDone: () => void
	names?: ReturnType<typeof useStaffNames>
}) {
	const [deleteOpen, setDeleteOpen] = useState(false)
	const banned = hasBanRecord(row)
	const inForce = banState(row).kind === 'banned'
	return (
		<>
			<DropdownMenu>
				<Tip content="More actions">
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label={`More actions for report #${row.id}`}
						>
							<MoreHorizontal />
						</Button>
					</DropdownMenuTrigger>
				</Tip>
				<DropdownMenuContent align="end">
					<DropdownMenuLabel className="text-xs text-muted-foreground">
						Report #{row.id}
					</DropdownMenuLabel>
					<DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
						<Trash2 /> Delete report…
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<ConfirmDialog
				open={deleteOpen}
				onOpenChange={setDeleteOpen}
				title="Delete this report?"
				description={
					<>
						<p>
							Report #{row.id} by {handle(row.reporter_player_id, names)} against{' '}
							{handle(row.reported_player_id, names)}, {categoryLabel(row.report_category)},{' '}
							{utcMinute(row.created_at)} UTC
							{banned
								? inForce
									? ', and its ban (in force: they can play again at once).'
									: ', and its ban.'
								: '.'}
						</p>
						<p className="mt-2">{DELETE_FOR_GOOD}</p>
					</>
				}
				confirmLabel="Delete report"
				pendingLabel="Deleting…"
				onConfirm={async () => {
					const r = await staffCall<{ deleted: boolean; hadBan: boolean }>(`/reports/${row.id}`, {
						method: 'DELETE',
					})
					toast.success(
						r.hadBan ? `Deleted report #${row.id} and its ban.` : `Deleted report #${row.id}.`
					)
					onDone()
				}}
			/>
		</>
	)
}

/* ---------- Clickable rows ---------- */

/** Things inside a row that act on their own: a click that starts on one is not a click on the row. */
const OWN_CLICK =
	'a, button, input, select, textarea, label, summary, [role=button], [role=link], [role=menu], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=checkbox], [role=switch], [role=dialog], [role=alertdialog]'

/**
 * A click on a report row opens the report. It stays out of the way of everything else: a click on
 * a link, button or menu inside the row, one that ends a text selection, one from a portal (a menu
 * or dialog opened from the row still bubbles to it through React), and any click with a modifier
 * key or a non-left button, which is left to the number link beside it.
 */
function openReportFromRow(e: MouseEvent<HTMLTableRowElement>, id: number) {
	if (!isPlainLeftClick(e)) return
	const row = e.currentTarget
	const target = e.target
	if (!(target instanceof Element) || !row.contains(target)) return
	const own = target.closest(OWN_CLICK)
	if (own && row.contains(own)) return
	if (window.getSelection()?.toString()) return
	navigate(`/reports/${id}`)
}

/** Props for the `TableRow` of a report: a pointer, a hover tint and the click that opens it. */
export function reportRowProps(id: number) {
	return {
		className: 'cursor-pointer hover:bg-muted/70',
		onClick: (e: MouseEvent<HTMLTableRowElement>) => openReportFromRow(e, id),
	}
}

/** A report's number as a real link to its page (keyboard, middle click, copy address). */
export function ReportNumberLink({ id }: { id: number }) {
	return (
		<Link href={`/reports/${id}`} aria-label={`Open report #${id}`} className="hover:underline">
			#{id}
		</Link>
	)
}

/* ---------- Report table ---------- */

/**
 * The Details column: the reported photo as a thumbnail (linking to the full image), then the
 * reported chat message and the reporter's note on two lines, whole in the tooltip.
 */
function ReportDetailsCell({ row }: { row: ReportRow }) {
	const { hosts } = useConfig()
	const text = reportDetailsText(row)
	const thumb = imageUrl(hosts.img, row.image_name ?? null, 128)
	return (
		<div className="flex items-center gap-2">
			{thumb ? (
				<a
					href={imageUrl(hosts.img, row.image_name ?? null) ?? undefined}
					target="_blank"
					rel="noreferrer"
					className="shrink-0"
					aria-label={`Reported photo #${row.image_id}`}
				>
					<img
						src={thumb}
						alt=""
						loading="lazy"
						className="size-10 rounded-md border object-cover"
					/>
				</a>
			) : null}
			{text ? (
				<Tip content={text}>
					<span className="line-clamp-2 whitespace-normal">{text}</span>
				</Tip>
			) : (
				<span className="text-muted-foreground">none given</span>
			)}
		</div>
	)
}

export function ReportTable({
	rows,
	onChanged,
	showPlayer = true,
}: {
	rows: ReportRow[]
	onChanged: () => void
	showPlayer?: boolean
}) {
	const names = useStaffNames(
		rows.flatMap((r) => [r.reported_player_id, r.reporter_player_id, r.unbanned_by_player_id])
	)
	return (
		<Table>
			<TableHeader>
				<TableRow>
					<TableHead>Report</TableHead>
					<TableHead>Filed (UTC)</TableHead>
					{showPlayer ? <TableHead>Against</TableHead> : null}
					<TableHead>By</TableHead>
					<TableHead>Category</TableHead>
					<TableHead>Details</TableHead>
					<TableHead className="text-right">Ban</TableHead>
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((r) => {
					const s = banState(r)
					return (
						<TableRow key={r.id} {...reportRowProps(r.id)}>
							<TableCell className="font-mono text-xs text-muted-foreground">
								<ReportNumberLink id={r.id} />
							</TableCell>
							<TableCell className="text-xs whitespace-nowrap tabular-nums">
								{utcMinute(r.created_at)}
							</TableCell>
							{showPlayer ? (
								<TableCell className="font-medium">
									<PlayerLink id={r.reported_player_id} person={names(r.reported_player_id)} />
								</TableCell>
							) : null}
							<TableCell>
								<PlayerLink id={r.reporter_player_id} person={names(r.reporter_player_id)} />
							</TableCell>
							<TableCell>
								<div className="grid">
									<span>{categoryLabel(r.report_category)}</span>
									<span className="text-xs text-muted-foreground">{reportKind(r)}</span>
								</div>
							</TableCell>
							<TableCell className="max-w-xs min-w-40">
								<ReportDetailsCell row={r} />
							</TableCell>
							<TableCell>
								<div className="flex items-center justify-end gap-2 whitespace-nowrap">
									<BanBadge row={r} names={names} />
									{s.kind === 'banned' ? (
										<LiftBanButton row={r} onDone={onChanged} />
									) : (
										<ButtonLink href={`/reports/${r.id}/ban`} size="sm" variant="outline">
											<Gavel /> {s.kind === 'none' ? 'Ban…' : 'Ban again…'}
										</ButtonLink>
									)}
									<ReportRowMenu row={r} onDone={onChanged} names={names} />
								</div>
							</TableCell>
						</TableRow>
					)
				})}
			</TableBody>
		</Table>
	)
}
