import { Shirt, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { ConfirmButton } from '@/components/app/confirm'
import { Facts, PlayerAvatar, TokenAmount } from '@/components/app/data'
import { EmptyState, ErrorState, ErrorText, SuccessText } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Page } from '@/components/app/page'
import { StatusBadge } from '@/components/app/status'
import { ImageBox } from '@/components/media'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDateTime } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { outfitTypeLabel } from '@/lib/labels'
import { useNames } from '@/lib/names'
import { Link, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'

export interface CustomAvatarItem {
	CustomAvatarItemId: string
	CreatorAccountId?: number
	Name?: string
	Description?: string
	Price?: number
	Accessibility?: number
	IsFeatured?: boolean
	IsRecRoomApproved?: boolean
	ForceCannotPublish?: boolean
	ThumbnailImageFilename?: string | null
	DesignFilename?: string | null
	BaseAvatarItemColor?: string | null
	OutfitType?: number
	Tags?: Array<{ Value: string }>
	CreatedAt?: string
	ModifiedAt?: string
	CurrentSaves?: Array<{
		CustomAvatarItemSaveId: number
		ThumbnailFileName?: string
		BodyType?: number
		AdditionalConfiguration?: string
		UnityAsset?: string
		UnityAsset2?: string | null
		UnityAssetId?: string
		CreatedAt?: string
		Description?: string
	}>
	CustomBadgeMetadata?: { RoomId?: string | number; TextColor?: string } | null
	[k: string]: unknown
}

export function itemThumbnail(it: CustomAvatarItem): string | null {
	if (it.ThumbnailImageFilename) return it.ThumbnailImageFilename
	return (it.CurrentSaves ?? []).find((s) => s.ThumbnailFileName)?.ThumbnailFileName ?? null
}

/** The game's own account: its items are first-party and `api` refuses to delete them. */
const COACH_ACCOUNT_ID = 1

/** `/d/store/customavataritem/<uuid>`. */
export function ItemPage({ id }: { id: string }) {
	const { session } = useSession()
	const { pathname } = useLocation()
	if (session.status === 'unknown') return <ItemSkeleton />
	if (session.status === 'signedOut') {
		return (
			<EmptyState
				icon={Shirt}
				title="Sign in to see this item"
				action={
					<ButtonLink href={`/login?next=${encodeURIComponent(pathname)}`}>Sign in</ButtonLink>
				}
			>
				Store items are shown to signed-in players.
			</EmptyState>
		)
	}
	return <Item id={id} />
}

function Item({ id }: { id: string }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const [deleted, setDeleted] = useState<string | null>(null)
	const res = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/customAvatarItems/v1/bulk`, {
				auth: true,
				signal,
				body: { form: { customAvatarItemIds: id } },
			}).then((list) =>
				Array.isArray(list)
					? ((list as CustomAvatarItem[]).find(
							(x) =>
								typeof x?.CustomAvatarItemId === 'string' &&
								x.CustomAvatarItemId.toLowerCase() === id
						) ?? null)
					: null
			),
		[id]
	)
	const it = res.data ?? null
	const names = useNames(hosts.accounts, [it?.CreatorAccountId])
	if (deleted !== null)
		return (
			<Page>
				<SuccessText>{deleted} was deleted.</SuccessText>
			</Page>
		)
	if (res.loading) return <ItemSkeleton />
	if (res.error)
		return <ErrorState title="Couldn't load this item" error={res.error} onRetry={res.reload} />
	if (!it) return <EmptyState icon={Shirt}>This item isn't published or doesn't exist.</EmptyState>

	const creator = names(it.CreatorAccountId)
	const price = (it.Price ?? 0) > 0 ? `${(it.Price ?? 0).toLocaleString()} tokens` : 'Free'
	const official = (it.CurrentSaves ?? []).length > 0 && !it.DesignFilename
	const tags = (it.Tags ?? []).map((t) => `#${t.Value}`)
	const thumb = imageUrl(hosts.img, itemThumbnail(it), 512)
	return (
		<Page className="gap-10">
			<section className="grid items-center gap-8 pt-2 md:pt-6 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:gap-14">
				<div className="relative isolate overflow-hidden rounded-3xl bg-muted ring-1 ring-border">
					{thumb ? (
						<img
							aria-hidden
							alt=""
							src={thumb}
							className="absolute inset-0 -z-10 size-full scale-125 object-cover opacity-40 blur-3xl"
						/>
					) : null}
					<div className="absolute inset-0 -z-10 bg-radial from-primary/25 via-transparent to-transparent" />
					<ImageBox
						src={thumb}
						ratio="1/1"
						fit="contain"
						placeholder={Shirt}
						className="rounded-none bg-transparent p-6"
					/>
				</div>
				<div className="grid min-w-0 content-center justify-items-start gap-5">
					<div className="flex flex-wrap items-center gap-2">
						<StatusBadge tone={it.Accessibility !== 0 ? 'success' : 'neutral'}>
							{it.Accessibility !== 0 ? 'Published' : 'Unpublished'}
						</StatusBadge>
						{it.IsFeatured ? <StatusBadge tone="info">Featured</StatusBadge> : null}
						{it.IsRecRoomApproved ? <StatusBadge tone="success">Approved</StatusBadge> : null}
						<Badge variant="secondary">{outfitTypeLabel(it.OutfitType)}</Badge>
					</div>
					<h1 className="max-w-full text-5xl leading-none font-extrabold tracking-tighter break-words sm:text-6xl">
						{it.Name || 'Untitled item'}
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
						{(it.Price ?? 0) > 0 ? <TokenAmount value={it.Price ?? 0} unit /> : 'Free'}
					</p>
					<p
						className={cn(
							'max-w-prose text-base whitespace-pre-line md:text-lg',
							!it.Description && 'text-muted-foreground'
						)}
					>
						{it.Description || 'No description.'}
					</p>
					{tags.length ? (
						<ul className="flex flex-wrap gap-2">
							{tags.map((t) => (
								<li key={t} className="rounded-full bg-muted px-3 py-1 text-sm font-medium">
									{t}
								</li>
							))}
						</ul>
					) : null}
				</div>
			</section>
			{/* the creator's own player-made item: `api` checks it is theirs; a first-party item has none */}
			{!official &&
			session.status === 'signedIn' &&
			it.CreatorAccountId === session.account.accountId ? (
				<PublishCard item={it} onItem={res.set} />
			) : null}
			<Card>
				<CardHeader>
					<CardTitle>About this item</CardTitle>
				</CardHeader>
				<CardContent>
					<Facts
						items={[
							['Price', price],
							['Type', `${outfitTypeLabel(it.OutfitType)}${official ? ' · official item' : ''}`],
							...(it.BaseAvatarItemColor
								? ([
										[
											'Base colour',
											<span className="inline-flex items-center gap-2" key="c">
												<span
													className="inline-block size-4 rounded-md border"
													style={{ background: it.BaseAvatarItemColor }} // style-ok: the item's own colour
												/>
												{it.BaseAvatarItemColor}
											</span>,
										],
									] as Array<[string, React.ReactNode]>)
								: []),
							['Created', localDateTime(it.CreatedAt, ', ')],
							['Updated', localDateTime(it.ModifiedAt, ', ')],
							[
								'Item id',
								<code key="id" className="font-mono text-xs break-all">
									{it.CustomAvatarItemId}
								</code>,
							],
						]}
					/>
				</CardContent>
			</Card>
			{/* cosmetic: `api` checks the token's role on the delete itself, and refuses a first-party item */}
			{session.status === 'signedIn' &&
			session.roles.staff &&
			it.CreatorAccountId !== COACH_ACCOUNT_ID ? (
				<Card className="border-dashed">
					<CardHeader>
						<CardTitle>Delete item</CardTitle>
						<CardDescription>Staff only.</CardDescription>
					</CardHeader>
					<CardContent>
						<ConfirmButton
							label={
								<>
									<Trash2 /> Delete item
								</>
							}
							title={`Delete ${it.Name || 'this item'}?`}
							description="This deletes the item for everyone, including its creator, and takes it out of the store. Players who bought it lose it. This can't be undone."
							confirmLabel="Delete item"
							pendingLabel="Deleting…"
							onConfirm={async () => {
								await call(`${hosts.api}/api/customAvatarItems/v1/${it.CustomAvatarItemId}`, {
									method: 'DELETE',
									auth: true,
								})
								setDeleted(it.Name || 'The item')
							}}
						/>
					</CardContent>
				</Card>
			) : null}
		</Page>
	)
}

/**
 * Publish or unpublish the creator's own item: `PUT {api}/api/customAvatarItems/v1/<id>`, the
 * game's edit, which leaves the null fields alone, so only `Accessibility` changes (1 is what
 * published shirts carry). Answers `{Value, Error}`.
 */
function PublishCard({
	item,
	onItem,
}: {
	item: CustomAvatarItem
	onItem: (item: CustomAvatarItem) => void
}) {
	const { hosts } = useConfig()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const published = item.Accessibility !== 0

	const toggle = async () => {
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			const res = await call<{ Value?: CustomAvatarItem | null; Error?: string | null }>(
				`${hosts.api}/api/customAvatarItems/v1/${item.CustomAvatarItemId}`,
				{
					method: 'PUT',
					auth: true,
					body: {
						json: { Name: null, Description: null, Price: null, Accessibility: published ? 0 : 1 },
					},
				}
			)
			if (!res.Value) throw new Error(res.Error || "That didn't work. Try again.")
			onItem({ ...item, ...res.Value })
			setDone(res.Value.Accessibility !== 0 ? 'Published.' : 'Unpublished.')
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle>{published ? 'Published' : 'Not published yet'}</CardTitle>
				<CardDescription>
					{published
						? 'Anyone can find this item in the store. Unpublish it to take it out. Players who have it keep it.'
						: 'Only you can see this item. Publish it to put it in the store.'}
				</CardDescription>
			</CardHeader>
			<CardContent className="grid gap-3">
				<ErrorText>{error}</ErrorText>
				<SuccessText>{done}</SuccessText>
				<div>
					<Button
						type="button"
						variant={published ? 'outline' : 'default'}
						disabled={pending}
						onClick={() => void toggle()}
					>
						{pending ? <Spinner aria-hidden /> : null}
						{pending ? 'Saving…' : published ? 'Unpublish' : 'Publish'}
					</Button>
				</div>
			</CardContent>
		</Card>
	)
}

/** A placeholder shaped like the item page. */
function ItemSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-6">
			<div className="grid gap-2">
				<Skeleton className="h-8 w-64 max-w-full" />
				<Skeleton className="h-4 w-40" />
			</div>
			<div className="grid gap-8 lg:grid-cols-[26rem_minmax(0,1fr)]">
				<Skeleton className="aspect-square w-full rounded-3xl" />
				<div className="grid content-center gap-4">
					<Skeleton className="h-14 w-80 max-w-full" />
					<Skeleton className="h-10 w-40" />
				</div>
			</div>
		</div>
	)
}
