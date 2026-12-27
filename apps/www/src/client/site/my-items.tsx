import { ChevronLeft, Layers, Plus, Search, Shirt, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmButton } from '@/components/app/confirm'
import { TokenAmount } from '@/components/app/data'
import { EmptyState, ErrorState, ErrorText } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { ButtonLink } from '@/components/app/links'
import { StatusBadge } from '@/components/app/status'
import { StateTabs } from '@/components/layout'
import { ImageBox } from '@/components/media'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ApiError, call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, plural } from '@/lib/format'
import { useAction, useResource } from '@/lib/hooks'
import { outfitTypeLabel } from '@/lib/labels'
import { Link } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

import { itemThumbnail } from './item'

import type { FormEvent, ReactNode } from 'react'
import type { Resource } from '@/lib/hooks'
import type { CustomAvatarItem } from './item'

/** The server's limits (`custom-avatar-item-sets-db.ts`). */
const MIN_SET = 2
const MAX_SET = 20
const MAX_NAME = 64
/** Fewer items than this fit on screen without a search box. */
const SEARCH_FROM = 12

export interface ItemSet {
	Id: number
	Name: string
	ItemIds: string[]
}

const setsUrl = (api: string) => `${api}/api/customAvatarItems/v1/itemsets`
const idOf = (it: CustomAvatarItem) => it.CustomAvatarItemId.toLowerCase()
const nameOf = (it: CustomAvatarItem) => it.Name || 'Untitled item'

/**
 * The signed-in creator's item sets, or null when the account has no Avatar Studio permission.
 * The server's own refusal decides, so the menu entry and the page can't disagree with it.
 */
export function useItemSets(accountId: number | null): Resource<ItemSet[] | null> {
	const { hosts } = useConfig()
	return useResource(
		(signal) =>
			call<{ value?: ItemSet[] }>(setsUrl(hosts.api), { auth: true, signal }).then(
				(r) => r.value ?? null,
				(e: unknown) => {
					if (e instanceof ApiError && e.status === 403) return null
					throw e
				}
			),
		[hosts.api, accountId],
		accountId !== null
	)
}

/** `/account/my-items`: every avatar item the account made, and the sets they are shown in. */
export function MyItems({ sets }: { sets: Resource<ItemSet[] | null> }) {
	if (sets.data === undefined) {
		return sets.error ? (
			<ErrorState title="Couldn't load your items" error={sets.error} onRetry={sets.reload} />
		) : (
			<ItemsSkeleton />
		)
	}
	if (sets.data === null) {
		return (
			<EmptyState
				icon={Shirt}
				title="Avatar Studio permission needed"
				action={<ButtonLink href="/account/studio">Check your access</ButtonLink>}
			>
				This page is for creators with Avatar Studio permission. If staff just gave it to you, sign
				out and back in.
			</EmptyState>
		)
	}
	return <Items sets={sets.data} source={sets} />
}

interface Draft {
	/** null while the set is new */
	id: number | null
	name: string
	/** in the order they were picked, which is the order the store shows them */
	picked: string[]
}

type Tab = 'items' | 'sets'

function Items({ sets, source }: { sets: ItemSet[]; source: Resource<ItemSet[] | null> }) {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const [tab, setTab] = useState<Tab>('items')
	const [draft, setDraft] = useState<Draft | null>(null)
	const [query, setQuery] = useState('')
	const region = useRef<HTMLDivElement>(null)
	// saving one set can move items out of another, so nothing is editable on an old list
	const stale = source.loading || source.error !== null
	const res = useResource(
		(signal) =>
			call<{ Results?: CustomAvatarItem[] }>(
				`${hosts.api}/api/customAvatarItems/v2/fromCreator/${account.accountId}`,
				{ auth: true, signal }
			).then((r) => r.Results ?? []),
		[hosts.api, account.accountId]
	)
	if (res.error)
		return <ErrorState title="Couldn't load your items" error={res.error} onRetry={res.reload} />
	if (!res.data) return <ItemsSkeleton />
	const items = res.data
	if (items.length === 0 && sets.length === 0) {
		return (
			<EmptyState
				icon={Shirt}
				title="No items yet"
				action={<ButtonLink href="/account/shirt">Make a shirt</ButtonLink>}
			>
				Shirts you make here and items you upload from RecFlare Studio appear here.
			</EmptyState>
		)
	}

	const byId = new Map(items.map((it) => [idOf(it), it]))
	const setOf = new Map(sets.flatMap((g) => g.ItemIds.map((id) => [id, g] as const)))
	const wanted = query.trim().toLowerCase()
	const shown = wanted ? items.filter((it) => nameOf(it).toLowerCase().includes(wanted)) : items

	const edit = (next: Draft) => {
		setQuery('')
		setDraft(next)
	}
	const toggle = (id: string) =>
		setDraft(
			(d) =>
				d && {
					...d,
					picked: d.picked.includes(id) ? d.picked.filter((x) => x !== id) : [...d.picked, id],
				}
		)
	/** Back to the sets. The button that had focus is gone, so focus moves to the list. */
	const close = () => {
		setDraft(null)
		setQuery('')
		setTab('sets')
		region.current?.focus()
	}
	const done = (message: string) => {
		close()
		toast.success(message)
		source.reload()
	}

	const search =
		items.length >= SEARCH_FROM ? (
			<InputGroup className="h-10 w-full rounded-full border-transparent bg-muted/70 shadow-none sm:w-64 dark:bg-muted/70">
				<InputGroupAddon>
					<Search aria-hidden />
				</InputGroupAddon>
				<InputGroupInput
					type="search"
					aria-label="Search your items"
					placeholder="Search your items"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
				/>
			</InputGroup>
		) : null
	const noMatch = <EmptyState icon={Shirt}>No items match that search.</EmptyState>

	return (
		<div
			ref={region}
			role="region"
			aria-label="Your items"
			tabIndex={-1}
			className="grid gap-6 outline-none"
		>
			{draft ? (
				<SetEditor
					draft={draft}
					items={draft.picked.flatMap((id) => byId.get(id) ?? [])}
					search={search}
					onName={(name) => setDraft((d) => d && { ...d, name })}
					onCancel={close}
					onSaved={done}
				>
					{shown.length === 0 ? (
						noMatch
					) : (
						<ul className={GRID}>
							{shown.map((it) => {
								const id = idOf(it)
								const set = setOf.get(id)
								return (
									<li key={id}>
										<PickCard
											item={it}
											place={draft.picked.indexOf(id) + 1}
											full={draft.picked.length >= MAX_SET}
											movesFrom={set && set.Id !== draft.id ? set.Name : undefined}
											onToggle={() => toggle(id)}
										/>
									</li>
								)
							})}
						</ul>
					)}
				</SetEditor>
			) : (
				<>
					<div className="flex min-h-10 flex-wrap items-center justify-between gap-4">
						<StateTabs<Tab>
							active={tab}
							onChange={setTab}
							tabs={[
								['items', `Items (${items.length.toLocaleString()})`],
								['sets', `Item sets (${sets.length.toLocaleString()})`],
							]}
						/>
						{tab === 'items' ? (
							search
						) : (
							<Button
								disabled={stale || items.length < MIN_SET}
								onClick={() => edit({ id: null, name: '', picked: [] })}
							>
								<Plus /> New item set
							</Button>
						)}
					</div>
					{tab === 'items' ? (
						shown.length === 0 ? (
							noMatch
						) : (
							<ul className={GRID}>
								{shown.map((it) => (
									<li key={idOf(it)}>
										<Link href={`/d/store/customavataritem/${idOf(it)}`} className={CARD}>
											<ItemFace item={it} set={setOf.get(idOf(it))?.Name} />
										</Link>
									</li>
								))}
							</ul>
						)
					) : source.error ? (
						<ErrorState
							title="Couldn't refresh your item sets"
							error={source.error}
							onRetry={source.reload}
						/>
					) : sets.length === 0 ? (
						<EmptyState icon={Layers} title="No item sets yet">
							{items.length < MIN_SET
								? 'You need at least two items to make an item set.'
								: 'Put recolors and matching pieces in a set. Each one then shows the others on its store page in the game.'}
						</EmptyState>
					) : (
						<ul className="grid gap-x-5 gap-y-8 sm:grid-cols-2 2xl:grid-cols-3">
							{sets.map((g) => (
								<SetCard
									key={g.Id}
									set={g}
									disabled={stale}
									items={g.ItemIds.flatMap((id) => byId.get(id) ?? [])}
									onEdit={() => edit({ id: g.Id, name: g.Name, picked: g.ItemIds })}
									onDeleted={() => done(`Deleted "${g.Name}". Its items are still here.`)}
								/>
							))}
						</ul>
					)}
				</>
			)}
		</div>
	)
}

const GRID = 'grid grid-cols-2 gap-x-5 gap-y-8 md:grid-cols-3 2xl:grid-cols-4'
const CARD =
	'group grid w-full content-start gap-3 rounded-3xl text-left text-foreground no-underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
const PICTURE =
	'relative overflow-hidden rounded-3xl bg-muted ring-1 ring-border transition group-hover:ring-2 group-hover:ring-primary'

function ItemFace({
	item,
	set,
	place = 0,
	note,
}: {
	item: CustomAvatarItem
	/** the set it is in */
	set?: string
	/** where it sits in the set being edited, from 1; 0 when it isn't picked */
	place?: number
	note?: string
}) {
	const { hosts } = useConfig()
	return (
		<>
			<span className={cn(PICTURE, place > 0 && 'ring-2 ring-primary')}>
				<ImageBox
					src={imageUrl(hosts.img, itemThumbnail(item), 512)}
					ratio="1/1"
					fit="contain"
					placeholder={Shirt}
					className="rounded-none transition-transform duration-300 group-hover:scale-105"
				/>
				{item.Accessibility === 0 ? (
					<span className="absolute top-3 left-3">
						<StatusBadge>Unpublished</StatusBadge>
					</span>
				) : null}
				{place > 0 ? (
					<span
						aria-hidden
						className="absolute top-3 right-3 flex size-7 items-center justify-center rounded-full bg-primary text-sm font-bold text-primary-foreground tabular-nums"
					>
						{place}
					</span>
				) : null}
			</span>
			<span className="grid min-w-0 gap-1 px-1">
				<span className="truncate font-display text-lg font-bold">{nameOf(item)}</span>
				<span className="truncate text-xs text-muted-foreground">
					{note ?? [outfitTypeLabel(item.OutfitType), set].filter(Boolean).join(' · ')}
				</span>
				<span className="text-sm font-medium tabular-nums">
					{(item.Price ?? 0) > 0 ? <TokenAmount value={item.Price ?? 0} unit /> : 'Free'}
				</span>
			</span>
		</>
	)
}

function PickCard({
	item,
	place,
	full,
	movesFrom,
	onToggle,
}: {
	item: CustomAvatarItem
	/** where it sits in the set, from 1; 0 when it isn't picked */
	place: number
	full: boolean
	/** the other set it would leave */
	movesFrom?: string
	onToggle: () => void
}) {
	const picked = place > 0
	return (
		<button
			type="button"
			aria-pressed={picked}
			disabled={full && !picked}
			onClick={onToggle}
			className={cn(CARD, 'cursor-pointer disabled:cursor-default disabled:opacity-50')}
		>
			<ItemFace
				item={item}
				place={place}
				note={movesFrom ? `Moves here from ${movesFrom}` : undefined}
			/>
			{picked ? <span className="sr-only">Position {place} in the set</span> : null}
		</button>
	)
}

function SetEditor({
	draft,
	items,
	search,
	children,
	onName,
	onCancel,
	onSaved,
}: {
	draft: Draft
	/** the picked items, in order */
	items: CustomAvatarItem[]
	search: ReactNode
	/** the items to pick from */
	children: ReactNode
	onName: (name: string) => void
	onCancel: () => void
	onSaved: (message: string) => void
}) {
	const { hosts } = useConfig()
	const name = draft.name.trim()
	const title = draft.id === null ? 'New item set' : 'Edit item set'
	const input = useRef<HTMLInputElement>(null)
	useEffect(() => input.current?.focus(), [])
	const save = useAction(async () => {
		const url = setsUrl(hosts.api)
		await call(draft.id === null ? url : `${url}/${draft.id}`, {
			method: draft.id === null ? 'POST' : 'PUT',
			auth: true,
			body: { json: { Name: name, ItemIds: draft.picked } },
		})
		onSaved(`Saved "${name}".`)
	})
	const submit = (e: FormEvent) => {
		e.preventDefault()
		void save.run()
	}
	return (
		<>
			<div className="grid gap-3">
				<button
					type="button"
					disabled={save.pending}
					onClick={onCancel}
					className="-ml-1 inline-flex w-fit cursor-pointer items-center gap-1 rounded-full text-sm font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					<ChevronLeft className="size-4" aria-hidden /> Item sets
				</button>
				<h2 className="text-2xl font-bold tracking-tight">{title}</h2>
			</div>
			{/* stays in view, so Save is at hand however far down the last item is */}
			<Card className="z-10 py-5 lg:sticky lg:top-24">
				<CardContent className="px-5">
					<form onSubmit={submit} aria-label={title} className="grid gap-4">
						<LabeledField label="Item set name" htmlFor="item-set-name">
							<Input
								ref={input}
								id="item-set-name"
								value={draft.name}
								maxLength={MAX_NAME}
								onChange={(e) => onName(e.target.value)}
								placeholder="Winter jacket colors"
							/>
						</LabeledField>
						<ErrorText>{save.error}</ErrorText>
						<div className="flex flex-wrap items-center justify-between gap-3">
							<div className="flex min-w-0 items-center gap-3">
								{items.length ? <Stack items={items} /> : null}
								<span className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
									{draft.picked.length} of {MAX_SET} picked
								</span>
							</div>
							<div className="flex gap-2">
								<Button type="button" variant="outline" disabled={save.pending} onClick={onCancel}>
									Cancel
								</Button>
								<Button
									type="submit"
									disabled={!name || draft.picked.length < MIN_SET || save.pending}
								>
									{save.pending ? <Spinner /> : null} Save item set
								</Button>
							</div>
						</div>
					</form>
				</CardContent>
			</Card>
			<div className="flex flex-wrap items-center justify-between gap-4">
				<p className="max-w-prose text-sm text-muted-foreground">
					Pick at least {MIN_SET} items. The store shows them in the order you pick them, and leaves
					out unpublished ones.
				</p>
				{search}
			</div>
			{children}
		</>
	)
}

/** The first few picked items, overlapping. */
function Stack({ items }: { items: CustomAvatarItem[] }) {
	const { hosts } = useConfig()
	return (
		<span className="flex shrink-0 -space-x-3" aria-hidden>
			{items.slice(0, 5).map((it) => (
				<ImageBox
					key={idOf(it)}
					src={imageUrl(hosts.img, itemThumbnail(it), 128)}
					ratio="1/1"
					fit="contain"
					placeholder={Shirt}
					className="size-10 rounded-xl ring-2 ring-card"
				/>
			))}
		</span>
	)
}

function SetCard({
	set,
	items,
	disabled,
	onEdit,
	onDeleted,
}: {
	set: ItemSet
	items: CustomAvatarItem[]
	disabled: boolean
	onEdit: () => void
	onDeleted: () => void
}) {
	const { hosts } = useConfig()
	const hidden = items.filter((it) => it.Accessibility === 0).length
	const live = items.length - hidden
	const faces = items.slice(0, 4)
	const more = items.length - faces.length
	return (
		<li className="grid content-start gap-3">
			<button
				type="button"
				disabled={disabled}
				onClick={onEdit}
				aria-label={`Edit ${set.Name}`}
				className={cn(CARD, 'cursor-pointer disabled:cursor-default')}
			>
				<span
					className={cn(
						PICTURE,
						'grid aspect-video gap-px',
						faces.length === 3 ? 'grid-cols-3' : 'grid-cols-2',
						faces.length === 4 && 'grid-rows-2'
					)}
				>
					{faces.map((it) => (
						<ImageBox
							key={idOf(it)}
							src={imageUrl(hosts.img, itemThumbnail(it), 256)}
							ratio="1/1"
							fit="contain"
							placeholder={Shirt}
							className="aspect-auto h-full min-h-0 rounded-none"
						/>
					))}
					{more > 0 ? (
						<span className="absolute right-3 bottom-3 rounded-full bg-background/80 px-2 py-0.5 text-xs font-semibold tabular-nums">
							+{more}
						</span>
					) : null}
					{live < MIN_SET ? (
						<span className="absolute top-3 left-3">
							<StatusBadge>Not in the store</StatusBadge>
						</span>
					) : null}
				</span>
			</button>
			<div className="flex items-start justify-between gap-2 px-1">
				<div className="grid min-w-0 gap-1">
					<h3 className="truncate font-display text-lg font-bold">{set.Name}</h3>
					<p className="text-xs text-muted-foreground tabular-nums">
						{plural(items.length, 'item')}
						{hidden ? ` · ${hidden} unpublished` : ''}
						{live < MIN_SET ? ' · needs two published items' : ''}
					</p>
				</div>
				<ConfirmButton
					label={<Trash2 />}
					disabled={disabled}
					aria-label={`Delete ${set.Name}`}
					tooltip="Delete item set"
					title={`Delete "${set.Name}"?`}
					description="The items stay in the store. Their pages stop showing each other."
					confirmLabel="Delete item set"
					onConfirm={async () => {
						await call(`${setsUrl(hosts.api)}/${set.Id}`, { method: 'DELETE', auth: true })
						onDeleted()
					}}
				/>
			</div>
		</li>
	)
}

function ItemsSkeleton() {
	return (
		<div role="status" aria-label="Loading" className={GRID}>
			{[0, 1, 2, 3].map((i) => (
				<Skeleton key={i} className="aspect-square rounded-3xl" />
			))}
		</div>
	)
}
