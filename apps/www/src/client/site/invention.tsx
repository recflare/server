import { Puzzle, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { ConfirmButton } from '@/components/app/confirm'
import { Facts, PlayerAvatar, TokenAmount } from '@/components/app/data'
import { EmptyState, ErrorState, SuccessText } from '@/components/app/feedback'
import { Page } from '@/components/app/page'
import { StatusBadge } from '@/components/app/status'
import { ImageBox } from '@/components/media'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDate } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'
import { useSession } from '@/lib/session'

/** An invention as `GET {api}/api/inventions/v2/batch` serves it, as much as this page reads. */
export interface StoreInvention {
	InventionId: number
	CreatorPlayerId: number
	Name?: string
	Description?: string
	ImageName?: string | null
	Price?: number
	IsPublished?: boolean
	IsFeatured?: boolean
	IsCertifiedInvention?: boolean
	NumDownloads?: number
	CheerCount?: number
	Tags?: Array<{ Tag: string }>
	CreatedAt?: string
	ModifiedAt?: string
	FirstPublishedAt?: string | null
}

/** The invention with this id from a batch answer: published ones only, unless `staff`. */
export function pickInvention(list: unknown, id: number, staff: boolean): StoreInvention | null {
	if (!Array.isArray(list)) return null
	return (
		(list as StoreInvention[]).find(
			(i) => !!i && i.InventionId === id && (i.IsPublished === true || staff)
		) ?? null
	)
}

/**
 * `/d/store/invention/<id>` (ported from RecFlare): an invention's store share page. Public for a
 * published invention. Staff also see an unpublished one (the batch read is sent with their token,
 * and the API checks the role), so a report's link still opens it, and may delete it.
 */
export function InventionPage({ id }: { id: number }) {
	const { session } = useSession()
	if (session.status === 'unknown') return <InventionSkeleton />
	const staff = session.status === 'signedIn' && session.roles.staff
	return <Invention key={String(staff)} id={id} staff={staff} />
}

function Invention({ id, staff }: { id: number; staff: boolean }) {
	const { hosts } = useConfig()
	const [deleted, setDeleted] = useState<string | null>(null)
	const res = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/inventions/v2/batch?id=${id}`, {
				auth: staff || undefined,
				signal,
			}).then((list) => pickInvention(list, id, staff)),
		[id, staff]
	)
	const inv = res.data ?? null
	const names = useNames(hosts.accounts, [inv?.CreatorPlayerId])

	if (deleted !== null)
		return (
			<Page>
				<SuccessText>{deleted} was deleted.</SuccessText>
			</Page>
		)
	if (res.loading) return <InventionSkeleton />
	if (res.error)
		return (
			<ErrorState title="Couldn't load this invention" error={res.error} onRetry={res.reload} />
		)
	if (!inv)
		return <EmptyState icon={Puzzle}>This invention isn't published or doesn't exist.</EmptyState>

	const creator = names(inv.CreatorPlayerId)
	const price = inv.Price ?? 0
	const name = inv.Name || 'Untitled invention'
	const tags = (inv.Tags ?? []).map((t) => `#${t.Tag}`)
	const published = inv.FirstPublishedAt || inv.IsPublished
	return (
		<Page className="gap-10">
			<section className="grid items-center gap-8 pt-2 md:pt-6 lg:grid-cols-[minmax(0,32rem)_minmax(0,1fr)] lg:gap-14">
				<ImageBox
					src={imageUrl(hosts.img, inv.ImageName || null, 512)}
					placeholder={Puzzle}
					className="rounded-3xl ring-1 ring-border"
				/>
				<div className="grid min-w-0 content-center justify-items-start gap-5">
					<div className="flex flex-wrap items-center gap-2">
						<StatusBadge tone={inv.IsPublished ? 'success' : 'neutral'}>
							{inv.IsPublished ? 'Published' : 'Unpublished'}
						</StatusBadge>
						{inv.IsFeatured ? <StatusBadge tone="info">Featured</StatusBadge> : null}
						{inv.IsCertifiedInvention ? <StatusBadge tone="success">Certified</StatusBadge> : null}
					</div>
					<h1 className="max-w-full text-5xl leading-none font-extrabold tracking-tighter break-words sm:text-6xl">
						{name}
					</h1>
					{creator ? (
						<Link
							href={`/u/${encodeURIComponent(creator.username)}`}
							className="inline-flex items-center gap-2 rounded-full bg-muted py-1 pr-3 pl-1 text-sm font-medium text-foreground no-underline hover:bg-muted/70"
						>
							<PlayerAvatar
								src={imageUrl(hosts.img, creator.profileImage, 48)}
								name={creator.displayName || creator.username}
								className="size-6"
							/>
							by {creator.displayName || creator.username}
						</Link>
					) : null}
					<p className="font-display text-4xl font-extrabold tracking-tight text-primary tabular-nums">
						{price > 0 ? <TokenAmount value={price} unit /> : 'Free'}
					</p>
					<p
						className={cn(
							'max-w-prose text-base whitespace-pre-line md:text-lg',
							!inv.Description && 'text-muted-foreground'
						)}
					>
						{inv.Description || 'No description.'}
					</p>
				</div>
			</section>
			<Card>
				<CardHeader>
					<CardTitle>About this invention</CardTitle>
					{!inv.IsPublished ? (
						<CardDescription>Unpublished. Only staff can see it.</CardDescription>
					) : null}
				</CardHeader>
				<CardContent>
					<Facts
						items={[
							['Price', price > 0 ? `${price.toLocaleString()} tokens` : 'Free'],
							['Downloads', (inv.NumDownloads ?? 0).toLocaleString()],
							['Cheers', (inv.CheerCount ?? 0).toLocaleString()],
							['Tags', tags.length ? tags.join(' ') : 'None'],
							[
								'Published',
								published ? localDate(inv.FirstPublishedAt ?? inv.CreatedAt, ', ') : 'Never',
							],
							['Updated', localDate(inv.ModifiedAt, ', ')],
							[
								'Invention id',
								<code key="id" className="font-mono text-xs">
									{inv.InventionId}
								</code>,
							],
						]}
					/>
				</CardContent>
			</Card>
			{/* cosmetic: `api` checks the token's role on the delete itself */}
			{staff ? (
				<Card className="border-dashed">
					<CardHeader>
						<CardTitle>Delete invention</CardTitle>
						<CardDescription>Staff only.</CardDescription>
					</CardHeader>
					<CardContent>
						<DeleteInventionButton invention={inv} onDeleted={() => setDeleted(name)} />
					</CardContent>
				</Card>
			) : null}
		</Page>
	)
}

/** Staff takedown of an invention, after a confirm. `api` checks the token's role and audits it. */
export function DeleteInventionButton({
	invention,
	onDeleted,
}: {
	invention: StoreInvention
	onDeleted: () => void
}) {
	const { hosts } = useConfig()
	return (
		<ConfirmButton
			label={
				<>
					<Trash2 /> Delete invention
				</>
			}
			title={`Delete ${invention.Name || 'Untitled invention'}?`}
			description="This deletes the invention for everyone, including its creator, and takes it out of the store. Players who bought it lose it from their lists. This can't be undone."
			confirmLabel="Delete invention"
			pendingLabel="Deleting…"
			onConfirm={async () => {
				const r = await call<{ Success?: unknown; Error?: unknown }>(
					`${hosts.api}/api/inventions/v2/delete`,
					{ auth: true, body: { json: { InventionId: invention.InventionId } } }
				)
				// the route refuses in-band: `Success: false` with a message
				if (r.Success !== true)
					throw new Error(
						typeof r.Error === 'string' && r.Error ? r.Error : "Couldn't delete the invention."
					)
				onDeleted()
			}}
		/>
	)
}

/** A placeholder shaped like the invention page. */
function InventionSkeleton() {
	return (
		<div
			role="status"
			aria-label="Loading"
			className="grid gap-8 lg:grid-cols-[32rem_minmax(0,1fr)]"
		>
			<Skeleton className="aspect-video w-full rounded-3xl" />
			<div className="grid content-center gap-4">
				<Skeleton className="h-14 w-80 max-w-full" />
				<Skeleton className="h-10 w-40" />
			</div>
		</div>
	)
}
