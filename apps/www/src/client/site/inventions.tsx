import { Puzzle } from 'lucide-react'

import { TokenAmount } from '@/components/app/data'
import { EmptyState, ErrorState } from '@/components/app/feedback'
import { StatusBadge } from '@/components/app/status'
import { Frame } from '@/components/media'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { localDate } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { Link } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

/** An invention as `v2/mine` serves it. */
export interface Invention {
	InventionId: number
	CreatorPlayerId: number
	Name?: string
	Description?: string
	ImageName?: string
	LongDescription?: string
	IsPublished?: boolean
	/** 0 private, 1 in the store, 2 link only */
	Accessibility?: number
	Price?: number
	/** the `GeneralPermission` ladder number */
	GeneralPermission?: number
	AllowTrial?: boolean
	/** `Type` 0 is the creator's own, 2 one the game added */
	Tags?: Array<{ Tag: string; Type: number }>
	CreatedAt?: string
	ModifiedAt?: string
	FirstPublishedAt?: string | null
	NumDownloads?: number
	CheerCount?: number
	CurrentVersionNumber?: number
	ConvertedFromInventionId?: number
	CurrentVersion?: { InstantiationCost?: number }
}

/** The *My inventions* section. */
export function MyInventions() {
	const { hosts } = useConfig()
	const list = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/inventions/v2/mine`, { auth: true, signal }).then((r) =>
				Array.isArray(r)
					? [...(r as Invention[])].sort((a, b) =>
							String(b.CreatedAt ?? '').localeCompare(String(a.CreatedAt ?? ''))
						)
					: []
			),
		[]
	)
	return (
		<>
			{list.loading ? (
				<div
					role="status"
					aria-label="Loading"
					className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3"
				>
					{[0, 1, 2].map((i) => (
						<Skeleton key={i} className="aspect-video rounded-3xl" />
					))}
				</div>
			) : list.error ? (
				<ErrorState
					title="Couldn't load your inventions"
					error={list.error}
					onRetry={list.reload}
				/>
			) : !list.data?.length ? (
				<EmptyState icon={Puzzle} title="No inventions yet">
					Inventions you save in game appear here.
				</EmptyState>
			) : (
				<InventionList inventions={list.data} />
			)}
		</>
	)
}

function InventionList({ inventions }: { inventions: Invention[] }) {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	return (
		<ul className="grid gap-x-5 gap-y-8 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
			{inventions.map((inv) => (
				<li key={inv.InventionId}>
					<Link
						href={`/account/inventions/${inv.InventionId}`}
						className="group grid content-start gap-3 rounded-3xl text-foreground no-underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
					>
						<div className="relative overflow-hidden rounded-3xl ring-1 ring-border transition group-hover:ring-2 group-hover:ring-primary">
							<Frame
								src={imageUrl(hosts.img, inv.ImageName || null, 512)}
								placeholder={Puzzle}
								className="rounded-none transition-transform duration-300 group-hover:scale-105"
							/>
							<span className="absolute top-3 left-3 flex gap-1.5">
								<StatusBadge tone={inv.IsPublished ? 'success' : 'neutral'}>
									{inv.IsPublished ? 'Published' : 'Private'}
								</StatusBadge>
								{inv.CreatorPlayerId !== account.accountId ? (
									<StatusBadge tone="info">Acquired</StatusBadge>
								) : null}
							</span>
						</div>
						<span className="grid min-w-0 gap-1 px-1">
							<span className="truncate font-display text-lg font-bold">
								{inv.Name || 'Untitled'}
							</span>
							{inv.Description ? (
								<span className="line-clamp-2 text-sm text-muted-foreground">
									{inv.Description}
								</span>
							) : null}
							<span className="text-xs text-muted-foreground tabular-nums">
								{inv.CurrentVersion?.InstantiationCost ?? 0} ink · made{' '}
								{localDate(inv.CreatedAt, ', ')}
							</span>
							<span className="text-sm font-medium tabular-nums">
								{(inv.Price ?? 0) > 0 ? <TokenAmount value={inv.Price ?? 0} unit /> : 'Free'}
							</span>
						</span>
					</Link>
				</li>
			))}
		</ul>
	)
}
