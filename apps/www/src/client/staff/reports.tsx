/**
 * Reports, from what the www worker serves: the players with the most reports lately
 * (`GET /api/staff/reports/top-reported`), reports by kind (`GET /api/staff/reports`) and filing a
 * report by hand through the game's own endpoint (`{api}` `POST /api/PlayerReporting/v3/create`),
 * as RecFlare's `/moderation` does.
 */
import { Gavel, Inbox, SearchX } from 'lucide-react'
import { useState } from 'react'

import { ErrorState, ListSkeleton } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { OptionSelect } from '@/components/app/option-select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { Textarea } from '@/components/ui/textarea'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { localDateTime, relativeTime } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { FILE_REPORT_CATEGORIES } from '@/lib/labels'
import { resolvePlayerId } from '@/lib/names'
import { Link, navigate, qs, useLocation } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

import { PlayerLink, staffCall, useStaffNames } from './common'
import { FormPanel, Panel, PanelBody, PanelEmpty, StatusChip } from './kit'
import { ReportTable } from './report-table'

import type { ReportRow } from '@/lib/domain'

/** One row of `GET /api/staff/reports/top-reported` (RecFlare's `getTopReported`). */
export interface ReportedPlayerTally {
	playerId: number
	reports: number
	distinctReporters: number
	lastReportAt: string
	bannedNow: boolean
}

const WINDOWS = [
	['3', 'Last 3 days'],
	['7', 'Last 7 days'],
	['30', 'Last 30 days'],
	['90', 'Last 90 days'],
	['0', 'All time'],
] as const
type Window = (typeof WINDOWS)[number][0]

const MIN_REPORTS = [
	['1', '1 or more'],
	['3', '3 or more'],
	['5', '5 or more'],
	['10', '10 or more'],
] as const
type MinReports = (typeof MIN_REPORTS)[number][0]

const pick = <V extends string>(
	v: string | null,
	list: ReadonlyArray<readonly [V, string]>,
	d: V
) => (list.some(([k]) => k === v) ? (v as V) : d)

/** The players with the most reports lately, ranked by how many people reported them. */
export function TopReportedPanel() {
	const { pathname, query } = useLocation()
	const sinceDays = pick<Window>(query.get('sinceDays'), WINDOWS, '3')
	const minReports = pick<MinReports>(query.get('minReports'), MIN_REPORTS, '3')
	const res = useResource(
		(signal) =>
			staffCall<ReportedPlayerTally[]>(
				`/reports/top-reported?sinceDays=${sinceDays}&minReports=${minReports}`,
				{ signal }
			),
		[sinceDays, minReports]
	)
	const rows = Array.isArray(res.data) ? res.data : []
	const names = useStaffNames(rows.map((r) => r.playerId))
	const go = (next: Record<string, string>) =>
		navigate(`${pathname}${qs({ sinceDays, minReports, ...next })}`, { replace: true })
	return (
		<Panel
			flush
			title="Most reported"
			description="Ranked by how many different people reported them. Banned players stay listed."
			action={
				<>
					<OptionSelect
						aria-label="Window"
						size="sm"
						className="w-36"
						value={sinceDays}
						onValueChange={(v) => go({ sinceDays: v })}
						options={WINDOWS}
					/>
					<OptionSelect
						aria-label="Fewest reports"
						size="sm"
						className="w-36"
						value={minReports}
						onValueChange={(v) => go({ minReports: v })}
						options={MIN_REPORTS}
					/>
				</>
			}
		>
			{res.loading && !res.data ? (
				<PanelBody>
					<ListSkeleton />
				</PanelBody>
			) : res.error ? (
				<PanelBody>
					<ErrorState title="Couldn't load the list" error={res.error} onRetry={res.reload} />
				</PanelBody>
			) : rows.length === 0 ? (
				<PanelEmpty icon={Inbox}>Nobody has that many reports in this window.</PanelEmpty>
			) : (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Player</TableHead>
							<TableHead className="text-right">Reporters</TableHead>
							<TableHead className="text-right">Reports</TableHead>
							<TableHead>Last report</TableHead>
							<TableHead>Status</TableHead>
							<TableHead className="text-right">
								<span className="sr-only">Actions</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{rows.map((r) => (
							<TableRow key={r.playerId}>
								<TableCell>
									<PlayerLink id={r.playerId} person={names(r.playerId)} />
								</TableCell>
								<TableCell className="text-right tabular-nums">{r.distinctReporters}</TableCell>
								<TableCell className="text-right tabular-nums">{r.reports}</TableCell>
								<TableCell title={localDateTime(r.lastReportAt)}>
									{relativeTime(r.lastReportAt) || localDateTime(r.lastReportAt)}
								</TableCell>
								<TableCell>
									{r.bannedNow ? <StatusChip tone="danger">Banned</StatusChip> : null}
								</TableCell>
								<TableCell className="text-right">
									<Link href={`/reports/all?reportedPlayerId=${r.playerId}`}>Reports</Link>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</Panel>
	)
}

/** What a report can be against (RecFlare's `REPORT_KINDS`), as the `kind` filter takes it. */
export const REPORT_KIND_OPTIONS = [
	['room', 'Rooms'],
	['photo', 'Photos'],
	['event', 'Events'],
	['invention', 'Inventions'],
	['avatarItem', 'Avatar items'],
	['chat', 'Chat'],
	['player', 'Players'],
] as const
type Kind = (typeof REPORT_KIND_OPTIONS)[number][0]

const PAGE = 25

/**
 * The newest reports of one kind. With `kinds` the kind is a picker kept in `?kind=`; without, it
 * is `fixed`.
 */
export function ReportsByKind({
	fixed,
	kinds,
	title,
}: {
	fixed?: Kind
	kinds?: ReadonlyArray<readonly [Kind, string]>
	title: string
}) {
	const { pathname, query } = useLocation()
	const kind = fixed ?? pick<Kind>(query.get('kind'), kinds ?? REPORT_KIND_OPTIONS, 'room')
	const skip = Math.max(0, Number(query.get('skip')) || 0)
	const res = useResource(
		(signal) =>
			staffCall<{ reports?: ReportRow[]; total?: number }>(
				`/reports?kind=${kind}&take=${PAGE}&skip=${skip}`,
				{ signal }
			),
		[kind, skip]
	)
	const rows = res.data?.reports ?? []
	const total = res.data?.total ?? 0
	const go = (next: Record<string, string | null>) =>
		navigate(`${pathname}${qs({ kind: fixed ? null : kind, skip: null, ...next })}`, {
			replace: true,
		})
	return (
		<Panel
			flush
			title={title}
			description={res.data ? `${total.toLocaleString()} in all, newest first.` : undefined}
			action={
				kinds ? (
					<OptionSelect
						aria-label="Kind"
						size="sm"
						className="w-36"
						value={kind}
						onValueChange={(v) => go({ kind: v })}
						options={kinds}
					/>
				) : null
			}
			footer={
				rows.length && total > PAGE ? (
					<>
						<span className="mr-auto text-sm text-muted-foreground tabular-nums">
							{skip + 1}–{skip + rows.length} of {total}
						</span>
						<Button
							size="sm"
							variant="outline"
							disabled={skip === 0}
							onClick={() => go({ skip: skip - PAGE > 0 ? String(skip - PAGE) : null })}
						>
							Previous
						</Button>
						<Button
							size="sm"
							variant="outline"
							disabled={skip + rows.length >= total}
							onClick={() => go({ skip: String(skip + PAGE) })}
						>
							Next
						</Button>
					</>
				) : null
			}
		>
			{res.loading && !res.data ? (
				<PanelBody>
					<ListSkeleton />
				</PanelBody>
			) : res.error ? (
				<PanelBody>
					<ErrorState title="Couldn't load reports" error={res.error} onRetry={res.reload} />
				</PanelBody>
			) : rows.length === 0 ? (
				<PanelEmpty icon={SearchX}>No reports.</PanelEmpty>
			) : (
				<ReportTable rows={rows} onChanged={res.reload} />
			)}
		</Panel>
	)
}

/**
 * File a report by hand, through the game's own report endpoint, so it is the same row by the same
 * path as a player's. You are the reporter. The new report opens on its ban page.
 */
export function FileReport() {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const { query } = useLocation()
	const [player, setPlayer] = useState(query.get('player') ?? '')
	const [category, setCategory] = useState('6')
	const [details, setDetails] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const submit = async () => {
		if (pending) return
		setPending(true)
		setError(null)
		try {
			const reportedPlayerId = await resolvePlayerId(hosts.accounts, player)
			if (reportedPlayerId === account.accountId) throw new Error("You can't report yourself.")
			const r = await call<{ value?: ReportRow | null }>(
				`${hosts.api}/api/PlayerReporting/v3/create`,
				{
					method: 'POST',
					auth: true,
					body: {
						form: {
							PlayerIdReported: String(reportedPlayerId),
							ReportCategory: category,
							...(details.trim() ? { Details: details.trim() } : {}),
						},
					},
				}
			)
			if (!r.value || typeof r.value.id !== 'number')
				throw new Error('The report was not filed. Try again.')
			navigate(`/reports/${r.value.id}/ban`)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}
	return (
		<FormPanel
			onSubmit={() => void submit()}
			error={error}
			submit={
				<Button type="submit" disabled={pending || player.trim() === ''}>
					{pending ? <Spinner /> : <Gavel />} {pending ? 'Filing…' : 'File and continue to ban'}
				</Button>
			}
		>
			<div className="grid gap-4 sm:grid-cols-2">
				<LabeledField label="Player" htmlFor="fr-player">
					<Input
						id="fr-player"
						placeholder="@name or id"
						required
						value={player}
						onChange={(e) => setPlayer(e.target.value)}
					/>
				</LabeledField>
				<LabeledField label="Category" htmlFor="fr-cat">
					<OptionSelect
						id="fr-cat"
						value={category}
						onValueChange={setCategory}
						options={FILE_REPORT_CATEGORIES.map(([v, l]) => [String(v), l] as const)}
					/>
				</LabeledField>
			</div>
			<LabeledField
				label="What happened"
				htmlFor="fr-details"
				hint="Optional. Where it happened and what you saw. The player can't see this."
			>
				<Textarea
					id="fr-details"
					rows={4}
					value={details}
					onChange={(e) => setDetails(e.target.value)}
				/>
			</LabeledField>
		</FormPanel>
	)
}
