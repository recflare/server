import { ExternalLink, Plus, Puzzle, Trash2, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { ConfirmButton } from '@/components/app/confirm'
import { Facts, TokenAmount } from '@/components/app/data'
import { EmptyState, ErrorState, ErrorText, Loading } from '@/components/app/feedback'
import { CheckRow, LabeledField } from '@/components/app/fields'
import { ButtonLink } from '@/components/app/links'
import { OptionSelect } from '@/components/app/option-select'
import { StatusBadge } from '@/components/app/status'
import { ImageBox } from '@/components/media'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { localDate } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { navigate } from '@/lib/router'
import { useSignedIn } from '@/lib/session'

import type { FormEvent } from 'react'
import type { Invention } from './inventions'

/** What the server holds the fields to (`packages/domain/src/validation.ts`, `inventions-db.ts`). */
export const LIMITS = {
	nameMin: 3,
	nameMax: 40,
	description: 512,
	longDescription: 4096,
	tag: 15,
	price: 1000,
} as const

/** The `GeneralPermission` levels the game's picker offers; the number is what the API stores. */
const PERMISSIONS: ReadonlyArray<readonly [string, string]> = [
	['20', 'Use only'],
	['40', 'Use, edit and save'],
	['60', 'Use, edit, save and publish'],
]

const VISIBILITY: ReadonlyArray<readonly [string, string]> = [
	['1', 'In the store'],
	['2', 'Link only'],
]

/** Where the server reads a name/description rule from: its refusal says which field broke. */
type Field = 'name' | 'description' | 'longDescription' | 'tags' | 'access' | 'price' | 'form'
type Errors = Partial<Record<Field, string>>

/** The editable values, as the form holds them. */
interface Values {
	name: string
	description: string
	longDescription: string
	customTags: string[]
	permission: number
	allowTrial: boolean
	price: string
}

/** Which error line a value's edit clears. */
const FIELD_OF: Record<keyof Values, Field> = {
	name: 'name',
	description: 'description',
	longDescription: 'longDescription',
	customTags: 'tags',
	permission: 'access',
	allowTrial: 'access',
	price: 'price',
}

interface Envelope {
	Success?: unknown
	Error?: unknown
	Value?: { TagsResponse?: { Result?: unknown } | null } | null
}

/** The field a refusal from `v2/metadata` is about. */
export function fieldOfRefusal(message: string): Field {
	if (/long descriptions/i.test(message)) return 'longDescription'
	if (/descriptions/i.test(message)) return 'description'
	if (/names/i.test(message)) return 'name'
	return 'form'
}

/** Why a tag is no good, or null. Same rule as the server's: letters only, up to 15. */
export function tagProblem(tag: string): string | null {
	if (!/^[a-z]+$/.test(tag)) return 'Tags are letters only.'
	if (tag.length > LIMITS.tag) return `Tags are ${LIMITS.tag} letters at most.`
	return null
}

/** Why a price is no good, or null. */
export function priceProblem(price: string): string | null {
	const n = Number(price)
	if (price.trim() === '' || !Number.isInteger(n) || n < 0 || n > LIMITS.price)
		return `Price is a whole number from 0 to ${LIMITS.price.toLocaleString()}.`
	return null
}

/** A `{ Success, Error }` answer that says no is thrown as its own message. */
async function expectSuccess(request: Promise<Envelope>, fallback: string): Promise<Envelope> {
	const r = await request
	if (r.Success !== true)
		throw new Error(typeof r.Error === 'string' && r.Error ? r.Error : fallback)
	return r
}

function valuesOf(inv: Invention): Values {
	return {
		name: inv.Name ?? '',
		description: inv.Description ?? '',
		longDescription: inv.LongDescription ?? '',
		customTags: (inv.Tags ?? []).filter((t) => t.Type === 0).map((t) => t.Tag),
		permission: inv.GeneralPermission ?? 20,
		allowTrial: inv.AllowTrial === true,
		price: String(inv.Price ?? 0),
	}
}

/** `/account/inventions/<id>`: one invention of yours, open for editing. */
export function InventionEdit({ id }: { id: number }) {
	const { hosts } = useConfig()
	const { account, roles } = useSignedIn()
	const res = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/inventions/v2/mine`, { auth: true, signal }).then(
				(list) =>
					(Array.isArray(list) ? (list as Invention[]) : []).find((i) => i.InventionId === id) ??
					null
			),
		[id]
	)
	if (res.loading) return <Loading />
	if (res.error)
		return (
			<ErrorState title="Couldn't load this invention" error={res.error} onRetry={res.reload} />
		)
	const inv = res.data
	if (!inv)
		return (
			<EmptyState
				icon={Puzzle}
				title="Invention not found"
				action={
					roles.staff ? (
						<ButtonLink href={`/d/store/invention/${id}`} variant="outline">
							Open its page as staff
						</ButtonLink>
					) : undefined
				}
			>
				It was deleted, or it isn't on your list.
			</EmptyState>
		)
	return inv.CreatorPlayerId === account.accountId ? <Editor inv={inv} /> : <ReadOnly inv={inv} />
}

/** The picture, name, state and price at the top of the page. */
function Summary({
	inv,
	name,
	published,
	price,
}: {
	inv: Invention
	name: string
	published: boolean
	price: number
}) {
	const { hosts } = useConfig()
	return (
		<div className="grid items-center gap-5 sm:grid-cols-[14rem_minmax(0,1fr)]">
			<ImageBox
				src={imageUrl(hosts.img, inv.ImageName || null, 512)}
				placeholder={Puzzle}
				className="rounded-3xl ring-1 ring-border"
			/>
			<div className="grid min-w-0 content-center justify-items-start gap-3">
				<StatusBadge tone={published ? 'success' : 'neutral'}>
					{published ? 'Published' : 'Private'}
				</StatusBadge>
				<h2 className="max-w-full font-display text-3xl leading-tight font-extrabold tracking-tight break-words">
					{name || 'Untitled'}
				</h2>
				<p className="font-display text-xl font-bold text-primary tabular-nums">
					{price > 0 ? <TokenAmount value={price} unit /> : 'Free'}
				</p>
				{published ? (
					<ButtonLink href={`/d/store/invention/${inv.InventionId}`} variant="outline" size="sm">
						<ExternalLink /> View public page
					</ButtonLink>
				) : null}
			</div>
		</div>
	)
}

function FactsCard({ inv }: { inv: Invention }) {
	const converted = inv.ConvertedFromInventionId
	return (
		<section className="grid gap-4 rounded-3xl bg-card p-6">
			<h2 className="font-display text-lg font-bold">Details</h2>
			<p className="text-sm text-muted-foreground">
				The picture and what is inside can only be changed in game.
			</p>
			<Facts
				items={[
					['Made', localDate(inv.CreatedAt, ', ')],
					['Updated', localDate(inv.ModifiedAt, ', ')],
					[
						'First published',
						inv.FirstPublishedAt ? localDate(inv.FirstPublishedAt, ', ') : 'Never',
					],
					['Version', inv.CurrentVersionNumber ?? 1],
					['Ink', inv.CurrentVersion?.InstantiationCost ?? 0],
					['Downloads', (inv.NumDownloads ?? 0).toLocaleString()],
					['Cheers', (inv.CheerCount ?? 0).toLocaleString()],
					...(typeof converted === 'number' && converted > 0
						? ([['Converted from', `Invention #${converted}`]] as Array<[string, string]>)
						: []),
					[
						'Invention id',
						<code key="id" className="font-mono text-xs">
							{inv.InventionId}
						</code>,
					],
				]}
			/>
		</section>
	)
}

/** An invention you got from someone else: nothing here is yours to change. */
function ReadOnly({ inv }: { inv: Invention }) {
	return (
		<div className="grid max-w-3xl gap-6">
			<Summary
				inv={inv}
				name={inv.Name ?? ''}
				published={inv.IsPublished === true}
				price={inv.Price ?? 0}
			/>
			<p className="text-sm text-muted-foreground">
				You got this one from another player. Only its creator can edit it.
			</p>
			{inv.Description ? (
				<p className="max-w-prose whitespace-pre-line">{inv.Description}</p>
			) : null}
			<FactsCard inv={inv} />
		</div>
	)
}

function Editor({ inv }: { inv: Invention }) {
	const { hosts } = useConfig()
	const id = inv.InventionId
	const [saved, setSaved] = useState<Values>(() => valuesOf(inv))
	const [draft, setDraft] = useState<Values>(saved)
	const [errors, setErrors] = useState<Errors>({})
	const [saving, setSaving] = useState(false)
	const [live, setLive] = useState({
		published: inv.IsPublished === true,
		accessibility: inv.Accessibility === 2 ? 2 : 1,
	})
	// the visibility picked in the Store section; `live.accessibility` is the one the server has
	const [vis, setVis] = useState(live.accessibility)
	const [tagText, setTagText] = useState('')
	const [tagError, setTagError] = useState<string | null>(null)
	const [publishError, setPublishError] = useState<string | null>(null)

	// the tags the game made: shown, but not yours to remove
	const fixedTags = (inv.Tags ?? []).filter((t) => t.Type !== 0).map((t) => t.Tag)
	const set = <K extends keyof Values>(key: K, value: Values[K]) => {
		setDraft((d) => ({ ...d, [key]: value }))
		setErrors((e) => ({ ...e, [FIELD_OF[key]]: undefined, form: undefined }))
	}

	const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
	useEffect(() => {
		if (!dirty) return
		const warn = (e: BeforeUnloadEvent) => e.preventDefault()
		window.addEventListener('beforeunload', warn)
		return () => window.removeEventListener('beforeunload', warn)
	}, [dirty])

	const priceError = priceProblem(draft.price)

	const addTag = () => {
		const tag = tagText.trim().replace(/^#/, '').toLowerCase()
		if (!tag) return
		const problem = tagProblem(tag)
		if (problem) return setTagError(problem)
		if (fixedTags.includes(tag) || draft.customTags.includes(tag)) {
			setTagText('')
			return setTagError(null)
		}
		set('customTags', [...draft.customTags, tag])
		setTagText('')
		setTagError(null)
	}

	const save = async (e: FormEvent) => {
		e.preventDefault()
		if (saving || !dirty || priceError) return
		setSaving(true)
		setErrors({})
		const next = { ...saved }
		const errs: Errors = {}
		const api = hosts.api
		const fail = (field: Field, err: unknown) => {
			errs[field] = messageOf(err)
		}

		const name = draft.name.trim()
		const meta: Record<string, unknown> = { InventionId: id }
		if (name !== saved.name) meta.Name = name
		if (draft.description !== saved.description) meta.Description = draft.description
		if (draft.longDescription !== saved.longDescription)
			meta.LongDescription = draft.longDescription
		const tagsChanged = JSON.stringify(draft.customTags) !== JSON.stringify(saved.customTags)
		if (tagsChanged) meta.TagsRequest = { AutoTags: fixedTags, CustomTags: draft.customTags }
		if (Object.keys(meta).length > 1) {
			try {
				const r = await expectSuccess(
					call<Envelope>(`${api}/api/inventions/v2/metadata`, {
						method: 'PUT',
						auth: true,
						body: { json: meta },
					}),
					"Couldn't save the changes."
				)
				if ('Name' in meta) next.name = name
				if ('Description' in meta) next.description = draft.description
				if ('LongDescription' in meta) next.longDescription = draft.longDescription
				if (tagsChanged) {
					// a refused tag list costs the tags, not the rest of the edit
					if (r.Value?.TagsResponse?.Result === 0) next.customTags = draft.customTags
					else errs.tags = 'The server refused these tags. Use letters only, up to 15.'
				}
			} catch (err) {
				const message = messageOf(err)
				errs[fieldOfRefusal(message)] = message
			}
		}

		const access: Record<string, unknown> = { InventionId: id }
		if (draft.permission !== saved.permission) access.Permission = draft.permission
		if (draft.allowTrial !== saved.allowTrial) access.AllowTrial = draft.allowTrial
		if (Object.keys(access).length > 1) {
			try {
				await expectSuccess(
					call<Envelope>(`${api}/api/inventions/v2/update`, {
						auth: true,
						body: { json: access },
					}),
					"Couldn't save what players can do."
				)
				next.permission = draft.permission
				next.allowTrial = draft.allowTrial
			} catch (err) {
				fail('access', err)
			}
		}

		if (draft.price !== saved.price) {
			try {
				await call(`${api}/api/inventions/v1/updateprice`, {
					auth: true,
					body: { json: { InventionId: id, Price: Number(draft.price) } },
				})
				next.price = draft.price
			} catch (err) {
				fail('price', err)
			}
		}

		setSaved(next)
		// what was refused stays as typed, so it can be fixed and sent again
		setDraft((d) => ({
			...d,
			name: errs.name ? d.name : next.name,
			price: errs.price ? d.price : next.price,
		}))
		setErrors(errs)
		setSaving(false)
		if (Object.keys(errs).length === 0) toast.success('Saved.')
	}

	const publish = async () => {
		setPublishError(null)
		try {
			await expectSuccess(
				call<Envelope>(`${hosts.api}/api/inventions/v4/publish`, {
					auth: true,
					body: {
						json: {
							InventionId: id,
							// publishing with no permission named resets it to use only: keep the one set
							Permission: saved.permission > 0 ? saved.permission : 20,
							Accessibility: vis,
						},
					},
				}),
				"Couldn't publish."
			)
			toast.success(live.published ? 'Visibility updated.' : 'Published.')
			setLive({ published: true, accessibility: vis })
		} catch (err) {
			setPublishError(messageOf(err))
			throw err
		}
	}

	const unpublish = async () => {
		setPublishError(null)
		await expectSuccess(
			call<Envelope>(`${hosts.api}/api/inventions/v2/unpublish`, {
				auth: true,
				body: { json: { InventionId: id } },
			}),
			"Couldn't unpublish."
		)
		toast.success('Unpublished.')
		setLive((l) => ({ ...l, published: false }))
	}

	const remove = async () => {
		await expectSuccess(
			call<Envelope>(`${hosts.api}/api/inventions/v2/delete`, {
				auth: true,
				body: { json: { InventionId: id } },
			}),
			"Couldn't delete the invention."
		)
		toast.success(`${saved.name || 'The invention'} was deleted.`)
		navigate('/account/inventions')
	}

	const permissions = PERMISSIONS.some(([v]) => v === String(draft.permission))
		? PERMISSIONS
		: [...PERMISSIONS, [String(draft.permission), 'Not set'] as const]
	const shownName = saved.name

	return (
		<div className="grid max-w-3xl gap-6">
			<Summary inv={inv} name={shownName} published={live.published} price={Number(saved.price)} />

			<form onSubmit={save} className="grid gap-6" noValidate>
				<section className="grid gap-5 rounded-3xl bg-card p-6">
					<h2 className="font-display text-lg font-bold">About</h2>
					<LabeledField
						label="Name"
						htmlFor="inv-name"
						hint={`${LIMITS.nameMin} to ${LIMITS.nameMax} letters, numbers, spaces, dashes and colons.`}
					>
						<Input
							id="inv-name"
							value={draft.name}
							maxLength={LIMITS.nameMax + 10}
							disabled={saving}
							onChange={(e) => set('name', e.target.value)}
						/>
						<ErrorText>{errors.name}</ErrorText>
					</LabeledField>
					<LabeledField
						label="Description"
						htmlFor="inv-description"
						hint={`${draft.description.length} of ${LIMITS.description}`}
					>
						<Textarea
							id="inv-description"
							rows={3}
							value={draft.description}
							disabled={saving}
							onChange={(e) => set('description', e.target.value)}
						/>
						<ErrorText>{errors.description}</ErrorText>
					</LabeledField>
					<LabeledField
						label="Long description"
						htmlFor="inv-long"
						hint={`${draft.longDescription.length} of ${LIMITS.longDescription}`}
					>
						<Textarea
							id="inv-long"
							rows={5}
							value={draft.longDescription}
							disabled={saving}
							onChange={(e) => set('longDescription', e.target.value)}
						/>
						<ErrorText>{errors.longDescription}</ErrorText>
					</LabeledField>
					<LabeledField
						label="Tags"
						htmlFor="inv-tag"
						hint={`Letters only, up to ${LIMITS.tag} each. Press Enter to add one.`}
					>
						{fixedTags.length + draft.customTags.length > 0 ? (
							<ul className="flex flex-wrap gap-2" aria-label="Current tags">
								{fixedTags.map((t) => (
									<li
										key={`auto-${t}`}
										title="Added by the game"
										className="rounded-full bg-muted/60 px-3 py-1 text-sm text-muted-foreground"
									>
										#{t}
									</li>
								))}
								{draft.customTags.map((t) => (
									<li
										key={t}
										className="inline-flex items-center gap-1 rounded-full bg-muted py-1 pr-1 pl-3 text-sm"
									>
										#{t}
										<button
											type="button"
											aria-label={`Remove tag ${t}`}
											disabled={saving}
											onClick={() =>
												set(
													'customTags',
													draft.customTags.filter((x) => x !== t)
												)
											}
											className="inline-flex size-6 items-center justify-center rounded-full outline-none hover:bg-foreground/10 focus-visible:ring-[3px] focus-visible:ring-ring/50"
										>
											<X className="size-3.5" aria-hidden />
										</button>
									</li>
								))}
							</ul>
						) : null}
						<div className="flex gap-2">
							<Input
								id="inv-tag"
								value={tagText}
								disabled={saving}
								placeholder="Add a tag"
								onChange={(e) => {
									setTagText(e.target.value)
									setTagError(null)
								}}
								onKeyDown={(e) => {
									if (e.key !== 'Enter') return
									e.preventDefault()
									addTag()
								}}
							/>
							<Button
								type="button"
								variant="outline"
								disabled={saving || !tagText.trim()}
								onClick={addTag}
							>
								<Plus /> Add
							</Button>
						</div>
						<ErrorText>{tagError ?? errors.tags}</ErrorText>
					</LabeledField>
				</section>

				<section className="grid gap-5 rounded-3xl bg-card p-6">
					<h2 className="font-display text-lg font-bold">Players and price</h2>
					<LabeledField label="What players can do with it" htmlFor="inv-permission">
						<OptionSelect
							id="inv-permission"
							value={String(draft.permission)}
							onValueChange={(v) => set('permission', Number(v))}
							options={permissions}
							disabled={saving}
						/>
					</LabeledField>
					<CheckRow
						label="Let players try it first"
						checked={draft.allowTrial}
						onCheckedChange={(v) => set('allowTrial', v)}
						disabled={saving}
					/>
					<ErrorText>{errors.access}</ErrorText>
					<LabeledField
						label="Price in tokens"
						htmlFor="inv-price"
						hint={`0 is free, up to ${LIMITS.price.toLocaleString()}. Selling needs Rec Room Plus.`}
					>
						<Input
							id="inv-price"
							type="number"
							inputMode="numeric"
							min={0}
							max={LIMITS.price}
							step={1}
							value={draft.price}
							disabled={saving}
							onChange={(e) => set('price', e.target.value)}
							aria-invalid={priceError ? true : undefined}
						/>
						<ErrorText>{priceError ?? errors.price}</ErrorText>
					</LabeledField>
				</section>

				<ErrorText>{errors.form}</ErrorText>
				<div className="flex flex-wrap items-center gap-2">
					<Button type="submit" disabled={saving || !dirty || priceError !== null}>
						{saving ? <Spinner /> : null}
						{saving ? 'Saving…' : 'Save changes'}
					</Button>
					{dirty ? (
						<Button
							type="button"
							variant="ghost"
							disabled={saving}
							onClick={() => {
								setDraft(saved)
								setErrors({})
								setTagError(null)
							}}
						>
							Discard changes
						</Button>
					) : null}
					{dirty && !saving ? (
						<span className="text-sm text-muted-foreground">You have unsaved changes.</span>
					) : null}
				</div>
			</form>

			<section className="grid gap-4 rounded-3xl bg-card p-6">
				<h2 className="font-display text-lg font-bold">Store</h2>
				<p className="text-sm text-muted-foreground">
					{live.published
						? 'Published. Players can find and get it.'
						: 'Private. Only you can see it.'}
				</p>
				<LabeledField label="Who can find it" htmlFor="inv-visibility">
					<OptionSelect
						id="inv-visibility"
						value={String(vis)}
						onValueChange={(v) => setVis(Number(v))}
						options={VISIBILITY}
						className="sm:w-60"
					/>
				</LabeledField>
				<ErrorText>{publishError}</ErrorText>
				<div className="flex flex-wrap gap-2">
					{live.published ? (
						<>
							<ConfirmButton
								label="Unpublish"
								title={`Unpublish ${shownName || 'this invention'}?`}
								description="It leaves the store and your profile. Players who already have it keep it."
								confirmLabel="Unpublish"
								pendingLabel="Unpublishing…"
								confirmVariant="default"
								onConfirm={unpublish}
							/>
							{vis !== live.accessibility ? (
								<Button
									type="button"
									variant="outline"
									size="sm"
									onClick={() => void publish().catch(() => {})}
								>
									Update visibility
								</Button>
							) : null}
						</>
					) : (
						<ConfirmButton
							label="Publish"
							variant="default"
							title={`Publish ${shownName || 'this invention'}?`}
							description={
								vis === 2
									? 'It goes on your profile and anyone with the link can open it. It is not listed in the store.'
									: 'It goes in the store and in search. Anyone can find it and get it.'
							}
							confirmLabel="Publish"
							pendingLabel="Publishing…"
							confirmVariant="default"
							onConfirm={publish}
						/>
					)}
				</div>
			</section>

			<FactsCard inv={inv} />

			<section className="grid gap-3 rounded-3xl border border-dashed p-6">
				<h2 className="font-display text-lg font-bold">Delete invention</h2>
				<p className="text-sm text-muted-foreground">
					It leaves the store and your inventions. Players who bought it keep it. This can't be
					undone.
				</p>
				<div>
					<ConfirmButton
						label={
							<>
								<Trash2 /> Delete invention
							</>
						}
						title={`Delete ${shownName || 'this invention'}?`}
						description="It comes out of the store and your inventions. Players who bought it keep it. This can't be undone."
						confirmLabel="Delete invention"
						pendingLabel="Deleting…"
						onConfirm={remove}
					/>
				</div>
			</section>
		</div>
	)
}
