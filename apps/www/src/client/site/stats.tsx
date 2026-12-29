import { Activity, ChevronDown, TrendingUp, Users } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { EmptyState, ErrorState } from '@/components/app/feedback'
import { OptionSelect } from '@/components/app/option-select'
import { Page } from '@/components/app/page'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Skeleton } from '@/components/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { call, messageOf } from '@/lib/api'
import { cn } from '@/lib/format'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, useLocation } from '@/lib/router'
import {
	bucketLabel,
	chartTitle,
	formatAverage,
	parseRange,
	RANGE_WORDS,
	RANGES,
	segments,
	xTicks,
	yTicks,
} from '@/lib/stats'

import type { Point, Range } from '@/lib/stats'

interface OnlineStats {
	range: Range
	bucketSeconds: number
	from: number
	to: number
	online: number
	peak: number
	average: number
	points: Point[]
}

export default function StatsPage() {
	useDocumentTitle('RecFlare, Players online')
	const { query } = useLocation()
	const range = parseRange(query.get('range'))
	const [data, setData] = useState<OnlineStats | null>(null)
	const [loading, setLoading] = useState(true)
	const [error, setError] = useState<string | null>(null)
	const [refreshFailed, setRefreshFailed] = useState(false)
	const shown = useRef<OnlineStats | null>(null)
	shown.current = data

	useEffect(() => {
		let live = true
		const load = (isRefresh: boolean) => {
			if (!isRefresh) setLoading(true)
			call<OnlineStats>(`/api/stats/online?range=${range}`)
				.then((r) => {
					if (!live) return
					setData({ ...r, points: Array.isArray(r.points) ? r.points : [] })
					setError(null)
					setRefreshFailed(false)
				})
				.catch((e) => {
					if (!live) return
					if (shown.current) setRefreshFailed(true)
					else setError(messageOf(e))
				})
				.finally(() => live && setLoading(false))
		}
		load(false)
		const id = window.setInterval(() => {
			if (document.visibilityState === 'visible') load(true)
		}, 60_000)
		return () => {
			live = false
			window.clearInterval(id)
		}
	}, [range])

	const header = (
		<header className="flex flex-wrap items-end justify-between gap-4 pt-2 md:pt-6">
			<div className="grid gap-2">
				<h1 className="text-5xl leading-none font-extrabold tracking-tighter sm:text-6xl">
					Players online
				</h1>
				<p className="max-w-prose text-muted-foreground">
					How many players are on RecFlare now and lately.
				</p>
			</div>
			<OptionSelect
				aria-label="Range"
				value={range}
				onValueChange={(v) => navigate(v === '24h' ? '/stats' : `/stats?range=${v}`)}
				options={RANGES.map((r) => [r, `Last ${RANGE_WORDS[r]}`] as const)}
				className="w-44"
			/>
		</header>
	)

	if (!data && loading) return <StatsSkeleton header={header} />
	if (!data)
		return (
			<Page>
				{header}
				<ErrorState title="Couldn't load the numbers" error={error} />
			</Page>
		)

	return (
		<Page className="gap-10">
			{header}
			<div className={cn('grid gap-10 transition-opacity', loading && 'opacity-50')}>
				<dl className="grid gap-x-12 gap-y-8 px-2 sm:grid-cols-3">
					{(
						[
							[Users, data.online.toLocaleString(), 'Online now'],
							[
								TrendingUp,
								data.peak.toLocaleString(),
								`Peak, last ${RANGE_WORDS[data.range] ?? data.range}`,
							],
							[
								Activity,
								formatAverage(data.average),
								`Average, last ${RANGE_WORDS[data.range] ?? data.range}`,
							],
						] as const
					).map(([Icon, value, label]) => (
						<div key={label} className="flex items-center gap-4">
							<Icon className="size-12 shrink-0 text-primary" strokeWidth={1.5} aria-hidden />
							<div className="grid">
								<dd className="font-display text-4xl leading-none font-bold tabular-nums">
									{value}
								</dd>
								<dt className="mt-1 text-sm text-muted-foreground">{label}</dt>
							</div>
						</div>
					))}
				</dl>
				<Card className="rounded-3xl">
					<CardHeader>
						<CardTitle>{chartTitle(data.bucketSeconds)}</CardTitle>
						<CardDescription>
							Over the last {RANGE_WORDS[data.range] ?? data.range}, in your local time.
							{refreshFailed ? (
								<span className="ml-2 text-destructive">Couldn't refresh.</span>
							) : null}
						</CardDescription>
					</CardHeader>
					<CardContent>
						{data.points.length === 0 ? (
							<EmptyState icon={Activity}>Nothing recorded in this window yet.</EmptyState>
						) : (
							<Chart data={data} />
						)}
					</CardContent>
				</Card>
				{data.points.length ? <PointsTable data={data} /> : null}
			</div>
		</Page>
	)
}

/** Placeholders shaped like the page: the three figures and the chart. */
function StatsSkeleton({ header }: { header: React.ReactNode }) {
	return (
		<Page>
			{header}
			<div role="status" aria-label="Loading" className="grid gap-6">
				<div className="grid gap-4 sm:grid-cols-3">
					{[0, 1, 2].map((i) => (
						<Skeleton key={i} className="h-28 rounded-xl" />
					))}
				</div>
				<Skeleton className="h-80 rounded-xl" />
			</div>
		</Page>
	)
}

const H = 240
const PAD = { l: 40, r: 12, t: 12, b: 28 }

function Chart({ data }: { data: OnlineStats }) {
	const box = useRef<HTMLDivElement>(null)
	const [width, setWidth] = useState(720)
	const [hover, setHover] = useState<Point | null>(null)
	useEffect(() => {
		const el = box.current
		if (!el) return
		if (el.clientWidth) setWidth(Math.max(240, el.clientWidth))
		if (typeof ResizeObserver === 'undefined') return
		const ro = new ResizeObserver(([e]) => e && setWidth(Math.max(240, e.contentRect.width)))
		ro.observe(el)
		return () => ro.disconnect()
	}, [])

	const innerW = width - PAD.l - PAD.r
	const innerH = H - PAD.t - PAD.b
	const maxY = Math.max(1, ...data.points.map((p) => p.players))
	const yt = yTicks(maxY)
	const top = yt[yt.length - 1] ?? 1
	const span = Math.max(1, data.to - data.from)
	const x = (t: number) => PAD.l + ((t - data.from) / span) * innerW
	const y = (v: number) => PAD.t + innerH - (v / top) * innerH
	const xt = xTicks(data.from, data.to, innerW)
	const segs = segments(data.points, data.bucketSeconds)
	const sorted = [...data.points].sort((a, b) => a.t - b.t)

	const pick = (clientX: number) => {
		const rect = box.current?.getBoundingClientRect()
		if (!rect) return
		const t = data.from + ((clientX - rect.left - PAD.l) / innerW) * span
		let best: Point | null = null
		for (const p of sorted) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p
		setHover(best)
	}

	return (
		<div ref={box} className="relative w-full">
			<svg
				width={width}
				height={H}
				role="img"
				aria-label={chartTitle(data.bucketSeconds)}
				tabIndex={0}
				className="overflow-visible outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
				onPointerMove={(e) => pick(e.clientX)}
				onPointerLeave={() => setHover(null)}
				onKeyDown={(e) => {
					if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
					e.preventDefault()
					const i = hover ? sorted.indexOf(hover) : sorted.length
					const n = e.key === 'ArrowLeft' ? Math.max(0, i - 1) : Math.min(sorted.length - 1, i + 1)
					setHover(sorted[n] ?? null)
				}}
			>
				{yt.map((v) => (
					<g key={v}>
						<line
							x1={PAD.l}
							x2={width - PAD.r}
							y1={y(v)}
							y2={y(v)}
							className="stroke-border"
							strokeDasharray={v ? '3 3' : undefined}
						/>
						<text
							x={PAD.l - 6}
							y={y(v)}
							dy="0.32em"
							textAnchor="end"
							className="fill-muted-foreground text-xs"
						>
							{v}
						</text>
					</g>
				))}
				{xt.ticks.map((t) => (
					<text
						key={t}
						x={x(t)}
						y={H - 8}
						textAnchor="middle"
						className="fill-muted-foreground text-xs"
					>
						{xt.unit === 'hour'
							? new Date(t * 1000).toLocaleTimeString(undefined, {
									hour: '2-digit',
									minute: '2-digit',
								})
							: new Date(t * 1000).toLocaleDateString(undefined, {
									month: 'short',
									day: 'numeric',
								})}
					</text>
				))}
				{segs.map((s, i) =>
					s.length === 1 ? (
						<circle key={i} cx={x(s[0]!.t)} cy={y(s[0]!.players)} r={3} className="fill-viz" />
					) : (
						<g key={i}>
							<path
								d={`M${x(s[0]!.t)},${y(0)} ${s.map((p) => `L${x(p.t)},${y(p.players)}`).join(' ')} L${x(s[s.length - 1]!.t)},${y(0)} Z`}
								className="fill-viz/15"
							/>
							<path
								d={s.map((p, j) => `${j ? 'L' : 'M'}${x(p.t)},${y(p.players)}`).join(' ')}
								className="fill-none stroke-viz"
								strokeWidth={2}
								strokeLinejoin="round"
							/>
						</g>
					)
				)}
				{hover ? (
					<g>
						<line
							x1={x(hover.t)}
							x2={x(hover.t)}
							y1={PAD.t}
							y2={PAD.t + innerH}
							className="stroke-muted-foreground/50"
						/>
						<circle
							cx={x(hover.t)}
							cy={y(hover.players)}
							r={4}
							className="fill-viz stroke-background"
							strokeWidth={2}
						/>
					</g>
				) : null}
			</svg>
			{hover ? (
				<div
					role="status"
					className="pointer-events-none absolute top-0 rounded-lg border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
					style={{ left: Math.min(Math.max(0, x(hover.t) - 60), width - 140) }} // style-ok: follows the hovered point
				>
					<div className="font-medium">{hover.players.toLocaleString()} players</div>
					<div className="text-muted-foreground">{bucketLabel(hover.t, data.bucketSeconds)}</div>
				</div>
			) : null}
		</div>
	)
}

function PointsTable({ data }: { data: OnlineStats }) {
	const [open, setOpen] = useState(false)
	const rows = [...data.points].sort((a, b) => b.t - a.t)
	return (
		<Card>
			<Collapsible open={open} onOpenChange={setOpen} className="grid gap-6">
				<CardHeader>
					<CollapsibleTrigger asChild>
						<Button variant="ghost" size="sm" className="w-fit">
							<ChevronDown className={cn('transition-transform', !open && '-rotate-90')} /> View as
							a table
						</Button>
					</CollapsibleTrigger>
				</CardHeader>
				<CollapsibleContent>
					<CardContent>
						<div className="overflow-hidden rounded-xl border">
							<Table>
								<TableHeader className="bg-muted/50">
									<TableRow>
										<TableHead>When</TableHead>
										<TableHead className="text-right">Players</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{rows.map((p) => (
										<TableRow key={p.t}>
											<TableCell>{bucketLabel(p.t, data.bucketSeconds)}</TableCell>
											<TableCell className="text-right tabular-nums">
												{p.players.toLocaleString()}
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						</div>
					</CardContent>
				</CollapsibleContent>
			</Collapsible>
		</Card>
	)
}
