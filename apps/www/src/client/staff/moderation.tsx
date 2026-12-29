import {
	Flag,
	History,
	Inbox,
	MessageSquareWarning,
	Search,
	SearchX,
	ShieldCheck,
	UserX,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { PlatformType } from '@repo/domain/src/enums'

import { Tip } from '@/components/app/data'
import { Callout, ErrorState, ListSkeleton, Loading } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { ButtonLink, ExternalButton } from '@/components/app/links'
import { OptionSelect } from '@/components/app/option-select'
import { BanEndBadge, BanEndText } from '@/components/app/status'
import { Markdown } from '@/components/markdown'
import { StaffDeletePhotoButton } from '@/components/photo-actions'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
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
import { messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import {
	BAN_PRESETS,
	BAN_UNITS,
	banRequest,
	banState,
	imageUrl,
	localMidnightIso,
} from '@/lib/domain'
import { localDate, localDateTime, utcMinute } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { categoryLabel, REPORT_CATEGORIES } from '@/lib/labels'
import { resolvePlayerId } from '@/lib/names'
import { goBack, Link, navigate, qs, useLocation } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

import { bansFiltered, filterBans, NO_BAN_FILTERS } from './bans-filter'
import { PlayerLink, staffCall, useStaffNames } from './common'
import {
	BackButton,
	BackLink,
	FilterPanel,
	FormPanel,
	Page,
	PageHeader,
	Panel,
	PanelBody,
	PanelEmpty,
	StatusChip,
} from './kit'
import {
	LiftBanButton,
	ReportNumberLink,
	ReportRowMenu,
	reportRowProps,
	ReportTable,
} from './report-table'
import { FileReport, REPORT_KIND_OPTIONS, ReportsByKind, TopReportedPanel } from './reports'

import type { FormEvent } from 'react'
import type { BanPreset, BanUnit, ReportRow } from '@/lib/domain'
import type { BanFilters, BanLength, BanSort } from './bans-filter'

/** `/reports`: what players reported, who is reported most, and every report on file. */
export function ReportsPage({ view }: { view: 'players' | 'rooms' | 'all' | 'new' }) {
	const { account } = useSignedIn()
	if (view === 'new')
		return (
			<Page narrow>
				<PageHeader
					back={<BackLink href="/reports" label="Reports" />}
					title="File a report"
					description="For something no player reported. You're recorded as the reporter."
				/>
				<FileReport />
			</Page>
		)
	return (
		<Page>
			<PageHeader
				title="Reports"
				description={
					view === 'all'
						? 'Every report, decided or not.'
						: `Who's being reported, and the newest reports. Your actions are logged as @${account.username}.`
				}
				actions={
					<ButtonLink href="/reports/new" variant="outline">
						<Flag /> File a report
					</ButtonLink>
				}
			/>
			{view === 'players' ? (
				<>
					<TopReportedPanel />
					<ReportsByKind fixed="player" title="Newest player reports" />
				</>
			) : null}
			{view === 'rooms' ? (
				<ReportsByKind
					kinds={REPORT_KIND_OPTIONS.filter(([k]) => k !== 'player')}
					title="Newest reports"
				/>
			) : null}
			{view === 'all' ? <SearchReports /> : null}
		</Page>
	)
}

/** `/bans`: who is banned now. */
export function BansPage() {
	return (
		<Page>
			<PageHeader title="Bans" description="Who can't play right now. Ended bans aren't listed." />
			<StandingBans />
		</Page>
	)
}

/** `/reports/<id>/ban`: decide one report. */
export function BanPage({ reportId }: { reportId: number }) {
	return <BanDialog key={reportId} reportId={reportId} />
}

/** A table placeholder while the first load runs. */
function TableSkeleton({ rows = 5 }: { rows?: number }) {
	return (
		<PanelBody>
			<ListSkeleton rows={rows} />
		</PanelBody>
	)
}

/** URL → the report search request. */
export function reportSearchRequest(query: URLSearchParams): string {
	const p = new URLSearchParams()
	p.set('take', '25')
	p.set('skip', String(Math.max(0, Number(query.get('skip')) || 0)))
	for (const k of ['reportedPlayerId', 'reporterPlayerId', 'reportCategory', 'banned'] as const) {
		const v = query.get(k)
		if (v) p.set(k, v)
	}
	const from = query.get('from')
	const to = query.get('to')
	const fromIso = from ? localMidnightIso(from) : null
	const toIso = to ? localMidnightIso(to, true) : null
	if (fromIso) p.set('from', fromIso)
	if (toIso) p.set('to', toIso)
	return `/reports?${p.toString()}`
}

function SearchReports() {
	const { hosts } = useConfig()
	const { query, search } = useLocation()
	const [form, setForm] = useState(() => formFromQuery(query))
	const [error, setError] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	useEffect(() => setForm(formFromQuery(new URLSearchParams(search))), [search])
	const skip = Math.max(0, Number(query.get('skip')) || 0)
	const res = useResource(
		(signal) =>
			staffCall<{ reports?: ReportRow[]; total?: number }>(
				reportSearchRequest(new URLSearchParams(search)),
				{ signal }
			),
		[search]
	)
	const rows = res.data?.reports ?? []
	const total = res.data?.total ?? 0

	const submit = async () => {
		setError(null)
		setPending(true)
		try {
			const reportedPlayerId = form.reported.trim()
				? await resolvePlayerId(hosts.accounts, form.reported)
				: null
			const reporterPlayerId = form.reporter.trim()
				? await resolvePlayerId(hosts.accounts, form.reporter)
				: null
			navigate(
				`/reports/all${qs({
					reportedPlayerId,
					reporterPlayerId,
					reportCategory: form.category,
					banned: form.banned,
					from: form.from,
					to: form.to,
				})}`
			)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}
	const page = (s: number) => {
		const p = new URLSearchParams(search)
		if (s > 0) p.set('skip', String(s))
		else p.delete('skip')
		const str = p.toString()
		navigate(`/reports/all${str ? `?${str}` : ''}`)
	}

	return (
		<>
			<FilterPanel
				active={[...new URLSearchParams(search)].some(([k]) => k !== 'skip')}
				description="Players as @name or id. Dates are whole days in your time zone."
				onSubmit={() => void submit()}
				error={error}
				contentClassName="sm:grid-cols-2 lg:grid-cols-3"
				submit={
					<>
						<Button variant="outline" type="button" onClick={() => navigate('/reports/all')}>
							Clear
						</Button>
						<Button type="submit" disabled={pending}>
							{pending ? <Spinner /> : null}
							{pending ? 'Searching…' : 'Search'}
						</Button>
					</>
				}
			>
				<LabeledField label="Reported player" htmlFor="s-reported">
					<Input
						id="s-reported"
						placeholder="@name or id"
						value={form.reported}
						onChange={(e) => setForm({ ...form, reported: e.target.value })}
					/>
				</LabeledField>
				<LabeledField label="Reported by" htmlFor="s-reporter">
					<Input
						id="s-reporter"
						placeholder="@name or id"
						value={form.reporter}
						onChange={(e) => setForm({ ...form, reporter: e.target.value })}
					/>
				</LabeledField>
				<LabeledField label="Category" htmlFor="s-cat">
					<OptionSelect
						id="s-cat"
						value={form.category || 'any'}
						onValueChange={(v) => setForm({ ...form, category: v === 'any' ? '' : v })}
						options={[
							['any', 'Any'],
							...REPORT_CATEGORIES.map(([v, l]) => [String(v), l] as const),
						]}
					/>
				</LabeledField>
				<LabeledField label="Ban state" htmlFor="s-banned">
					<OptionSelect
						id="s-banned"
						value={form.banned || 'any'}
						onValueChange={(v) => setForm({ ...form, banned: v === 'any' ? '' : v })}
						options={[
							['any', 'Any'],
							['true', 'Actioned'],
							['false', 'Not actioned'],
						]}
					/>
				</LabeledField>
				<LabeledField label="From" htmlFor="s-from">
					<Input
						id="s-from"
						type="date"
						value={form.from}
						onChange={(e) => setForm({ ...form, from: e.target.value })}
					/>
				</LabeledField>
				<LabeledField label="To" htmlFor="s-to">
					<Input
						id="s-to"
						type="date"
						value={form.to}
						onChange={(e) => setForm({ ...form, to: e.target.value })}
					/>
				</LabeledField>
			</FilterPanel>
			<Panel
				flush
				title="Reports"
				description={res.data ? `${total.toLocaleString()} found, newest first.` : undefined}
				footer={
					rows.length ? (
						<>
							<span className="mr-auto text-sm text-muted-foreground tabular-nums">
								{skip + 1}–{skip + rows.length} of {total}
							</span>
							<ButtonGroup>
								<Button
									size="sm"
									variant="outline"
									disabled={skip === 0}
									onClick={() => page(Math.max(0, skip - 25))}
								>
									Previous
								</Button>
								<Button
									size="sm"
									variant="outline"
									disabled={skip + rows.length >= total}
									onClick={() => page(skip + 25)}
								>
									Next
								</Button>
							</ButtonGroup>
						</>
					) : null
				}
			>
				{res.loading && !res.data ? (
					<TableSkeleton />
				) : res.error ? (
					<PanelBody>
						<ErrorState title="Couldn't search reports" error={res.error} onRetry={res.reload} />
					</PanelBody>
				) : rows.length === 0 ? (
					<PanelEmpty icon={SearchX}>No reports match.</PanelEmpty>
				) : (
					<ReportTable rows={rows} onChanged={res.reload} />
				)}
			</Panel>
		</>
	)
}

function formFromQuery(q: URLSearchParams) {
	return {
		reported: q.get('reportedPlayerId') ?? '',
		reporter: q.get('reporterPlayerId') ?? '',
		category: q.get('reportCategory') ?? '',
		banned: q.get('banned') ?? '',
		from: q.get('from') ?? '',
		to: q.get('to') ?? '',
	}
}

function StandingBans() {
	const res = useResource((signal) => staffCall<ReportRow[]>('/bans', { signal }), [])
	const rows = Array.isArray(res.data) ? res.data : []
	const names = useStaffNames(rows.flatMap((r) => [r.reported_player_id, r.banned_by_player_id]))
	const [filters, setFilters] = useState<BanFilters>(NO_BAN_FILTERS)
	const set = <K extends keyof BanFilters>(k: K, v: BanFilters[K]) =>
		setFilters((f) => ({ ...f, [k]: v }))
	const nameOf = (id: number | null) => {
		const p = id === null ? undefined : names(id)
		return `${p?.username ?? ''} ${p?.displayName ?? ''}`
	}
	const shown = filterBans(rows, filters, nameOf)
	const categories = [...new Set(rows.map((r) => r.report_category))].sort((a, b) => a - b)
	const moderators = [
		...new Set(
			rows.flatMap((r) => (r.banned_by_player_id === null ? [] : [r.banned_by_player_id]))
		),
	]
	const active = bansFiltered(filters)
	return (
		<Panel
			flush
			title="Active bans"
			description="Times are UTC."
			action={
				res.data ? (
					<Badge variant="secondary">
						{active ? `${shown.length} of ${rows.length}` : rows.length} banned
					</Badge>
				) : null
			}
		>
			{rows.length > 0 ? (
				<PanelBody className="flex flex-wrap items-center gap-2 border-b">
					<div className="relative min-w-52 flex-1">
						<Search
							aria-hidden
							className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							type="search"
							aria-label="Search bans"
							placeholder="Search player, moderator or report #"
							className="pl-9"
							value={filters.q}
							onChange={(e) => set('q', e.target.value)}
						/>
					</div>
					<OptionSelect<string>
						aria-label="Reason"
						className="w-44"
						value={filters.category}
						onValueChange={(v) => set('category', v)}
						options={[
							['all', 'All reasons'],
							...categories.map((c) => [String(c), categoryLabel(c)] as const),
						]}
					/>
					<OptionSelect<BanLength>
						aria-label="Length"
						className="w-40"
						value={filters.length}
						onValueChange={(v) => set('length', v)}
						options={[
							['all', 'Any length'],
							['permanent', 'Permanent'],
							['timed', 'Has an end date'],
							['soon', 'Ends within a day'],
						]}
					/>
					{moderators.length > 1 ? (
						<OptionSelect<string>
							aria-label="Banned by"
							className="w-44"
							value={filters.by}
							onValueChange={(v) => set('by', v)}
							options={[
								['all', 'Anyone'],
								...moderators.map(
									(id) =>
										[
											String(id),
											names(id)?.username ? `@${names(id)!.username}` : `#${id}`,
										] as const
								),
							]}
						/>
					) : null}
					<OptionSelect<BanSort>
						aria-label="Sort"
						className="w-44"
						value={filters.sort}
						onValueChange={(v) => set('sort', v)}
						options={[
							['newest', 'Newest first'],
							['oldest', 'Oldest first'],
							['ends', 'Ends soonest'],
						]}
					/>
					{active ? (
						<Button variant="ghost" onClick={() => setFilters(NO_BAN_FILTERS)}>
							Clear
						</Button>
					) : null}
				</PanelBody>
			) : null}
			{res.loading && !res.data ? (
				<TableSkeleton />
			) : res.error ? (
				<PanelBody>
					<ErrorState title="Couldn't load the bans" error={res.error} onRetry={res.reload} />
				</PanelBody>
			) : rows.length === 0 ? (
				<PanelEmpty icon={ShieldCheck}>Nobody is banned right now.</PanelEmpty>
			) : shown.length === 0 ? (
				<PanelEmpty icon={SearchX}>
					No bans match.{' '}
					<Button variant="link" className="h-auto p-0" onClick={() => setFilters(NO_BAN_FILTERS)}>
						Clear the filters
					</Button>
				</PanelEmpty>
			) : (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead>Player</TableHead>
							<TableHead>Report</TableHead>
							<TableHead>Reason</TableHead>
							<TableHead>Banned at</TableHead>
							<TableHead>By</TableHead>
							<TableHead>Ends</TableHead>
							<TableHead />
						</TableRow>
					</TableHeader>
					<TableBody>
						{shown.map((r) => (
							<TableRow key={r.id} {...reportRowProps(r.id)}>
								<TableCell className="font-medium">
									<PlayerLink id={r.reported_player_id} person={names(r.reported_player_id)} />
								</TableCell>
								<TableCell className="font-mono text-xs text-muted-foreground">
									<ReportNumberLink id={r.id} />
								</TableCell>
								<TableCell>{categoryLabel(r.report_category)}</TableCell>
								<TableCell className="text-xs whitespace-nowrap tabular-nums">
									{r.banned_at ? (
										utcMinute(r.banned_at)
									) : (
										<Tip content="This ban predates ban timestamps; this is when the report was filed.">
											<span>{utcMinute(r.created_at)} ?</span>
										</Tip>
									)}
								</TableCell>
								<TableCell>
									{r.banned_by_player_id === null ? (
										<span className="text-muted-foreground">unknown</span>
									) : (
										<PlayerLink id={r.banned_by_player_id} person={names(r.banned_by_player_id)} />
									)}
								</TableCell>
								<TableCell className="whitespace-nowrap">
									<BanEndBadge expires={r.ban_expires} />
								</TableCell>
								<TableCell>
									<div className="flex items-center justify-end gap-2">
										<LiftBanButton row={r} onDone={res.reload} />
										<ReportRowMenu row={r} onDone={res.reload} names={names} />
									</div>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}
		</Panel>
	)
}

interface Warning {
	id: number
	moderator_player_id: number
	warned_player_id: number
	report_category: number
	display_reason: string | null
	moderator_note: string | null
	created_at: string
}

interface History {
	playerId: number
	reports: ReportRow[]
	warnings: Warning[]
	/** The ban on this account itself. */
	activeBan: ReportRow | null
	/** The ban sign-in and matchmaking enforce, which may be a linked account's. */
	blockedBy: BanMatch | null
}

/** A ban that blocks a player, and which arm of `resolveBan` it reached them by. */
interface BanMatch {
	ban: ReportRow
	via: 'account' | 'platform' | 'ip'
	bannedAccountId: number
}

/**
 * The ban blocking a player whose own account has none: whose it is, the report it is on, and what
 * links the two. Nothing when their own account is banned (that has its own callout) or none is.
 */
function LinkedBanCallout({ history }: { history: History }) {
	const match = history.activeBan ? null : history.blockedBy
	const names = useStaffNames(match ? [match.bannedAccountId] : [])
	if (!match) return null
	return (
		<Callout
			variant="destructive"
			title={
				<>
					Banned via <PlayerLink id={match.bannedAccountId} person={names(match.bannedAccountId)} />
				</>
			}
		>
			<div className="flex flex-wrap items-center gap-1">
				<Badge variant="outline">
					<Link href={`/reports/${match.ban.id}`} className="hover:underline">
						View report
					</Link>
				</Badge>
				<Badge variant="outline">{categoryLabel(match.ban.report_category)}</Badge>
				<BanEndBadge expires={match.ban.ban_expires} />
				<Badge variant="secondary">{match.via === 'platform' ? 'Same platform' : 'Same IP'}</Badge>
			</div>
		</Callout>
	)
}

/**
 * The player page's Overview card of their standing: banned or not, how many reports and warnings
 * are on file, and a way to the Moderation tab.
 */
export function PlayerStandingCard({ id, onOpen }: { id: number; onOpen: () => void }) {
	const res = useResource((signal) => staffCall<History>(`/players/${id}`, { signal }), [id])
	const h = res.data
	return (
		<Panel
			title="Standing"
			description="Bans, reports and warnings on file. The Moderation tab has the details."
			action={
				<Button variant="outline" size="sm" onClick={onOpen}>
					Open moderation
				</Button>
			}
		>
			{res.loading && !h ? (
				<ListSkeleton rows={2} />
			) : res.error || !h ? (
				<ErrorState title="Couldn't load their standing" error={res.error} onRetry={res.reload} />
			) : (
				<div className="grid gap-3">
					{h.activeBan ? (
						<Callout variant="destructive" title="Banned">
							For {categoryLabel(h.activeBan.report_category)},{' '}
							<BanEndText expires={h.activeBan.ban_expires} />.
						</Callout>
					) : h.blockedBy ? (
						<LinkedBanCallout history={h} />
					) : (
						<p className="text-sm">Not banned.</p>
					)}
					<p className="text-sm text-muted-foreground">
						{h.reports.length} report{h.reports.length === 1 ? '' : 's'} and {h.warnings.length}{' '}
						warning{h.warnings.length === 1 ? '' : 's'} on file.
					</p>
				</div>
			)}
		</Panel>
	)
}

/**
 * The player page's Moderation tab: the ban callouts, staff notes, who a ban would reach, the
 * reports against them and their warnings (on the player page).
 */
export function PlayerModerationTab({ id }: { id: number }) {
	const res = useResource((signal) => staffCall<History>(`/players/${id}`, { signal }), [id])
	const h = res.data
	const reports = h?.reports ?? []
	const warnings = h?.warnings ?? []
	const names = useStaffNames([
		id,
		...reports.flatMap((r) => [r.reporter_player_id, r.unbanned_by_player_id]),
		...warnings.map((w) => w.moderator_player_id),
	])
	const me = names(id)
	if (res.loading && !h) return <Loading />
	if (res.error || !h) {
		return (
			<ErrorState
				title="Couldn't load this player's moderation history"
				error={res.error}
				onRetry={res.reload}
			/>
		)
	}
	const lifted = reports
		.filter((r) => r.banned !== 1 && r.unbanned_at)
		.sort((a, b) => String(b.unbanned_at).localeCompare(String(a.unbanned_at)))[0]
	return (
		<>
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className="text-sm text-muted-foreground">
					{reports.length} report{reports.length === 1 ? '' : 's'} on file, {warnings.length}{' '}
					warning{warnings.length === 1 ? '' : 's'}
				</p>
				<ButtonLink
					href={`/reports/new?player=${me?.username ? `%40${encodeURIComponent(me.username)}` : id}`}
					variant="outline"
				>
					<Flag /> File a report
				</ButtonLink>
			</div>
			{h.activeBan ? (
				<Callout variant="destructive" title="Banned">
					On report #{h.activeBan.id} for {categoryLabel(h.activeBan.report_category)},{' '}
					<BanEndText expires={h.activeBan.ban_expires} />.
				</Callout>
			) : null}
			<LinkedBanCallout history={h} />
			{!h.activeBan && lifted ? (
				<Callout variant="warning" title="A ban was lifted before">
					{lifted.unbanned_by_player_id === null ? (
						'Staff'
					) : (
						<PlayerLink
							id={lifted.unbanned_by_player_id}
							person={names(lifted.unbanned_by_player_id)}
						/>
					)}{' '}
					lifted the ban on report #{lifted.id} ({categoryLabel(lifted.report_category)}). Check
					with them before banning again.
				</Callout>
			) : null}
			<Panel title="Who a ban would also reach">
				<LinkedAccounts playerId={id} />
			</Panel>
			<Panel
				flush
				title="Reports"
				description={`Reports filed against ${me?.username ? `@${me.username}` : `#${id}`}.`}
			>
				{reports.length ? (
					<ReportTable rows={reports} onChanged={res.reload} showPlayer={false} />
				) : (
					<PanelEmpty icon={Inbox}>Nobody has reported this player.</PanelEmpty>
				)}
			</Panel>
			<Panel
				flush
				title="Warnings"
				description="Warnings come from the game. Nothing here sends them."
			>
				{warnings.length === 0 ? (
					<PanelEmpty icon={MessageSquareWarning}>No warnings.</PanelEmpty>
				) : (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>When (UTC)</TableHead>
								<TableHead>By</TableHead>
								<TableHead>Category</TableHead>
								<TableHead>Shown to the player</TableHead>
								<TableHead>Internal note</TableHead>
							</TableRow>
						</TableHeader>
						<TableBody>
							{warnings.map((w) => (
								<TableRow key={w.id}>
									<TableCell className="text-xs whitespace-nowrap tabular-nums">
										{utcMinute(w.created_at)}
									</TableCell>
									<TableCell>
										<PlayerLink id={w.moderator_player_id} person={names(w.moderator_player_id)} />
									</TableCell>
									<TableCell>{categoryLabel(w.report_category)}</TableCell>
									<TableCell className="whitespace-normal">{w.display_reason ?? '—'}</TableCell>
									<TableCell className="whitespace-normal">{w.moderator_note ?? '—'}</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</Panel>
		</>
	)
}

/** One address an account has been seen from. */
interface SeenIp {
	ip: string
	/** ISO 3166-1 alpha-2 (`T1` = Tor), or null when unknown. */
	country: string | null
	firstSeen: string
	lastSeen: string
	hits: number
}

/**
 * An account linked to the open one. RecFlare answers `via` as a list (both arms can match) with
 * every address the account was seen from; older servers answer one `via` and the shared `value`.
 */
interface LinkedAccount {
	accountId: number
	username: string | null
	via: Array<'platform' | 'ip'> | 'platform' | 'ip'
	value?: string
	/** Every platform identity on the account, not only a shared one. */
	platforms?: PlatformLogin[]
	ips?: SeenIp[]
}

/** One platform identity an account signs in with (or, for Discord, has linked). */
interface PlatformLogin {
	platform: number
	platformId: string
}

interface Linked {
	arms: { ip: boolean; platform: boolean }
	/** the open account's own record, whose addresses mark which of the others' are shared */
	self?: LinkedAccount | null
	linked: LinkedAccount[]
}

/** A platform's name, or its bare number when this build doesn't know it. */
function platformName(platform: number): string {
	const entry = Object.entries(PlatformType).find(([, value]) => value === platform)
	return entry ? entry[0] : `Platform ${platform}`
}

/** An account's platform identities: which platform, and the id on it. */
function PlatformLogins({ logins }: { logins: PlatformLogin[] }) {
	return (
		<ul className="grid w-full gap-1 text-xs text-muted-foreground">
			{logins.map((l) => (
				<li key={`${l.platform}-${l.platformId}`} className="flex flex-wrap items-center gap-x-2">
					<span>{platformName(l.platform)}</span>
					<code className="font-mono break-all text-foreground">{l.platformId}</code>
				</li>
			))}
		</ul>
	)
}

/** The player's own platform logins, which `.../linked` answers whatever the ban matching is set to. */
export function PlayerPlatformLogins({ playerId }: { playerId: number }) {
	const res = useResource(
		(signal) => staffCall<Linked>(`/players/${playerId}/linked`, { signal }),
		[playerId]
	)
	if (res.loading) return <span className="text-muted-foreground">…</span>
	if (res.error || !res.data)
		return (
			<ErrorState
				title="Couldn't load platform logins"
				error={res.error ?? undefined}
				onRetry={res.reload}
			/>
		)
	const logins = res.data.self?.platforms ?? []
	return logins.length ? <PlatformLogins logins={logins} /> : <>None</>
}

/** How many of an account's addresses show before the rest fold away. */
const SEEN_IPS_SHOWN = 3

/**
 * Every address an account has been seen on, folded to the first few: a long-lived account
 * collects dozens. The fold counts the hidden addresses the open account shares, so a match is
 * never folded away unannounced.
 */
export function SeenIps({ ips, sharedWith }: { ips: SeenIp[]; sharedWith: Set<string> }) {
	const [expanded, setExpanded] = useState(false)
	if (ips.length === 0) return null
	const foldable = ips.length > SEEN_IPS_SHOWN + 1
	const shown = foldable && !expanded ? ips.slice(0, SEEN_IPS_SHOWN) : ips
	const hidden = ips.length - shown.length
	const hiddenShared = ips.slice(shown.length).filter((e) => sharedWith.has(e.ip)).length
	return (
		<ul className="grid w-full gap-1 text-xs text-muted-foreground">
			{shown.map((e) => (
				<li key={e.ip} className="flex flex-wrap items-center gap-x-2">
					<code className="font-mono text-foreground">{e.ip}</code>
					{e.country ? <span>{e.country === 'T1' ? 'Tor' : e.country}</span> : null}
					{sharedWith.has(e.ip) ? <Badge variant="outline">Shared</Badge> : null}
					<span>
						seen {e.hits.toLocaleString()} {e.hits === 1 ? 'time' : 'times'}, last{' '}
						{localDate(e.lastSeen)}
					</span>
				</li>
			))}
			{foldable ? (
				<li>
					<button
						type="button"
						aria-expanded={expanded}
						onClick={() => setExpanded(!expanded)}
						className="font-medium text-foreground underline-offset-4 hover:underline"
					>
						{expanded
							? 'Show fewer'
							: `Show ${hidden} more${hiddenShared > 0 ? ` (${hiddenShared} shared)` : ''}`}
					</button>
				</li>
			) : null}
		</ul>
	)
}

export function LinkedAccounts({ playerId }: { playerId: number }) {
	const res = useResource(
		(signal) => staffCall<Linked>(`/players/${playerId}/linked`, { signal }),
		[playerId]
	)
	if (res.loading) return <ListSkeleton rows={2} />
	if (res.error || !res.data)
		return (
			<ErrorState
				title="Couldn't load linked accounts"
				error={res.error ?? undefined}
				onRetry={res.reload}
			/>
		)
	const { arms, linked, self } = res.data
	if (!arms.ip && !arms.platform) {
		return (
			<p className="text-sm text-muted-foreground">
				Ban-evasion matching is off: a ban reaches only this account.
			</p>
		)
	}
	const what = [arms.platform ? 'shared platform identity' : null, arms.ip ? 'shared IP' : null]
		.filter(Boolean)
		.join(' or ')
	const mine = new Set((self?.ips ?? []).map((e) => e.ip))
	return (
		<div className="grid gap-3 text-sm">
			{linked.length === 0 ? (
				<p className="text-muted-foreground">No other account has a {what} with this player.</p>
			) : (
				<>
					<p>These accounts would be blocked too:</p>
					<ul className="grid gap-2">
						{linked.map((l) => {
							const via = Array.isArray(l.via) ? l.via : [l.via]
							return (
								<li
									key={l.accountId}
									className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 px-3 py-2"
								>
									<UserX className="size-4 text-muted-foreground" aria-hidden />
									<PlayerLink id={l.accountId} person={{ username: l.username }} />
									<span className="font-mono text-xs text-muted-foreground">
										#{l.accountId}
										{l.value ? ` ${l.value}` : ''}
									</span>
									<span className="ml-auto flex flex-wrap gap-1">
										{via.includes('platform') ? (
											<Badge variant="secondary">Same platform</Badge>
										) : null}
										{via.includes('ip') ? <Badge variant="outline">Same IP</Badge> : null}
									</span>
									{l.platforms?.length ? <PlatformLogins logins={l.platforms} /> : null}
									{l.ips?.length ? <SeenIps ips={l.ips} sharedWith={mine} /> : null}
								</li>
							)
						})}
					</ul>
				</>
			)}
			{arms.ip ? (
				<p className="text-xs text-muted-foreground">
					An IP match is not proof that it is the same person.
				</p>
			) : null}
		</div>
	)
}

/**
 * What a chat or photo report is against: the reported message (plain text, as stored, after
 * chat's profanity mask) and the reported photo, linking to its page. Nothing for other kinds
 * of report. With `onPhotoDeleted`, staff can delete the photo here.
 */
export function ReportedContent({
	row,
	onPhotoDeleted,
}: {
	row: ReportRow
	onPhotoDeleted?: () => void
}) {
	const { hosts } = useConfig()
	const photo = imageUrl(hosts.img, row.image_name ?? null, 512)
	const hasChat = row.chat_message_id !== null && row.chat_message_id !== undefined
	if (!hasChat && !row.image_id) return null
	return (
		<Panel title={hasChat ? 'Reported message' : 'Reported photo'}>
			<div className="grid gap-3">
				{hasChat ? (
					row.chat_message ? (
						<>
							<blockquote className="border-l-2 pl-3 whitespace-pre-wrap break-words">
								{row.chat_message.text}
							</blockquote>
							<p className="text-xs text-muted-foreground">
								Sent {localDateTime(row.chat_message.time_sent)} in chat thread #
								{row.chat_message.chat_thread_id} (message #{row.chat_message_id}). Shown as stored,
								with any filtered words already masked.
							</p>
						</>
					) : (
						<p className="text-sm text-muted-foreground">
							Message #{row.chat_message_id} no longer exists.
						</p>
					)
				) : null}
				{photo ? (
					<>
						<a href={`${hosts.www}/image/${row.image_id}`} target="_blank" rel="noreferrer">
							<img
								src={photo}
								alt={`Reported photo #${row.image_id}`}
								className="w-full rounded-lg border object-contain"
							/>
						</a>
						<div className="flex flex-wrap items-center gap-2">
							{/* the photo's page can't show one made invisible, so keep a way to the file */}
							<ExternalButton
								href={imageUrl(hosts.img, row.image_name ?? null) ?? undefined}
								variant="outline"
								size="sm"
							>
								Full-size image
							</ExternalButton>
							{onPhotoDeleted && row.image_name ? (
								<StaffDeletePhotoButton imageName={row.image_name} onDeleted={onPhotoDeleted} />
							) : null}
						</div>
					</>
				) : row.image_id ? (
					<p className="text-sm text-muted-foreground">Photo #{row.image_id} no longer exists.</p>
				) : null}
			</div>
		</Panel>
	)
}

/**
 * The AI moderation bot's report details, formatted. The bot writes markdown and the server
 * flags only its reports (`details_markdown`); a player's own text is never rendered as
 * markdown, so a stray `*` or `#` of theirs is not mangled (it stays in the page header).
 * The renderer builds elements only: raw HTML shows as text, only http, https and mailto links
 * are linked, and an image is a link to its address, never loaded.
 */
export function ReportDetails({ row }: { row: ReportRow }) {
	if (!row.details || !row.details_markdown) return null
	return (
		<Panel title="Report details">
			<div role="region" aria-label="Report details" className="max-w-prose min-w-0">
				<Markdown text={row.details} />
			</div>
		</Panel>
	)
}

function BanDialog({ reportId }: { reportId: number }) {
	const res = useResource(
		(signal) => staffCall<ReportRow>(`/reports/${reportId}`, { signal }),
		[reportId]
	)
	const row = res.data
	const names = useStaffNames([row?.reported_player_id, row?.unbanned_by_player_id])
	const [preset, setPreset] = useState<BanPreset>('7d')
	const [amount, setAmount] = useState('')
	const [unit, setUnit] = useState<BanUnit>('hours')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)

	if (res.loading) return <Loading />
	if (res.error || !row) {
		return (
			<Page>
				<PageHeader back={<BackButton fallback="/reports" />} title={`Report #${reportId}`} />
				<ErrorState
					title="Couldn't load this report"
					error={res.error ?? 'No such report.'}
					onRetry={res.reload}
				/>
			</Page>
		)
	}
	const who = names(row.reported_player_id)
	const label = who?.username ? `@${who.username}` : `#${row.reported_player_id}`
	const s = banState(row)

	if (s.kind === 'banned') {
		return (
			<Page>
				<PageHeader
					back={<BackButton fallback="/reports" />}
					title={`${label} is already banned`}
					badges={<StatusChip tone="danger">Banned</StatusChip>}
					description={
						<>
							On report #{row.id}, <BanEndText expires={s.expires} />. Banning again restarts the
							clock.
						</>
					}
					actions={
						<ButtonLink
							href={`/players/${row.reported_player_id}?tab=moderation`}
							variant="outline"
						>
							<History /> See their history
						</ButtonLink>
					}
				/>
			</Page>
		)
	}

	const submit = async (e?: FormEvent) => {
		e?.preventDefault()
		if (pending) return
		const req = banRequest(preset, amount, unit)
		if (!req.ok) {
			setError(req.error)
			return
		}
		setPending(true)
		setError(null)
		try {
			await staffCall(`/reports/${row.id}/ban`, { json: req.body })
			toast.success(`Banned ${label}.`)
			navigate(`/players/${row.reported_player_id}?tab=moderation`)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<Page>
			<PageHeader
				back={<BackButton fallback="/reports" />}
				title={`Ban ${label}`}
				description={
					<>
						On report #{row.id}, {categoryLabel(row.report_category)}
						{row.details && !row.details_markdown ? <>: “{row.details}”</> : null}
					</>
				}
			/>
			<div className="grid gap-6">
				<ReportDetails row={row} />
				<ReportedContent row={row} />
				<FormPanel
					title="Ban length"
					description="Kicks the player from their room now and blocks matchmaking until it ends. You can lift it later."
					onSubmit={() => void submit()}
					error={error}
					submit={
						<>
							<Button variant="outline" type="button" onClick={() => goBack('/reports')}>
								Cancel
							</Button>
							<Button type="submit" variant="destructive" disabled={pending}>
								{pending ? <Spinner /> : null}
								{pending ? 'Banning…' : s.kind === 'lifted' ? 'Ban again' : 'Apply ban'}
							</Button>
						</>
					}
				>
					{s.kind === 'lifted' ? (
						<Callout variant="warning" title="This report's ban was lifted before">
							{s.by === null ? 'Staff' : <PlayerLink id={s.by} person={names(s.by)} />} lifted it.
							Banning again overrides that.
						</Callout>
					) : null}
					<BanLengthFields
						preset={preset}
						amount={amount}
						unit={unit}
						onPreset={setPreset}
						onAmount={setAmount}
						onUnit={setUnit}
					/>
				</FormPanel>
				<Panel title="Who a ban would also reach">
					<LinkedAccounts playerId={row.reported_player_id} />
				</Panel>
			</div>
		</Page>
	)
}

export function BanLengthFields({
	preset,
	amount,
	unit,
	onPreset,
	onAmount,
	onUnit,
}: {
	preset: BanPreset
	amount: string
	unit: BanUnit
	onPreset: (p: BanPreset) => void
	onAmount: (a: string) => void
	onUnit: (u: BanUnit) => void
}) {
	return (
		<div className="flex flex-wrap items-start gap-4">
			<LabeledField label="Length" htmlFor="ban-length">
				<OptionSelect
					id="ban-length"
					value={preset}
					onValueChange={onPreset}
					options={BAN_PRESETS}
					className="w-44"
				/>
			</LabeledField>
			{preset === 'custom' ? (
				<>
					<LabeledField label="Amount" htmlFor="ban-amount">
						<Input
							id="ban-amount"
							type="number"
							step="any"
							min="0"
							inputMode="decimal"
							value={amount}
							onChange={(e) => onAmount(e.target.value)}
							className="w-32"
						/>
					</LabeledField>
					<LabeledField label="Unit" htmlFor="ban-unit">
						<OptionSelect
							id="ban-unit"
							value={unit}
							onValueChange={onUnit}
							options={BAN_UNITS}
							className="w-32"
						/>
					</LabeledField>
				</>
			) : null}
		</div>
	)
}
