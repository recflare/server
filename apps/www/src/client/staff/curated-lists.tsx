/**
 * Curated lists: the hand-picked discovery rows ("Featured This Week" and the rest)
 * on the www worker's endpoints: `GET /api/staff/lists` names the rows,
 * `GET /api/staff/lists/:slug` answers one row's rooms and style, and
 * `PUT /api/staff/lists/:slug` `{ roomIds, style }` replaces both in one write. Changes stay on
 * the page until Save.
 */
import { ArrowDown, ArrowUp, DoorOpen, Plus, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { ErrorState, ErrorText, ListSkeleton } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { OptionSelect } from '@/components/app/option-select'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { plural, roomName } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { Link } from '@/lib/router'

import { staffCall } from './common'
import { ActionField, Page, PageHeader, Panel, PanelBody, PanelEmpty, StatusChip } from './kit'

/** One row the editor offers. */
interface CuratedRowName {
	slug: string
	title: string
}

/** One room in a row, as RecFlare answers it. */
export interface CuratedPick {
	roomId: number
	name: string | null
	imageName: string | null
	accessibility: number | null
	missing: boolean
}

/** How the game draws the row (RecFlare's `CURATED_ROW_STYLES`). */
export const CURATED_STYLES = [
	['standard', 'Automatic'],
	['small', 'Small cards'],
	['scale100', 'Standard cards'],
	['large', 'Large cards'],
	['fit4', '4 per row'],
	['fit5', '5 per row'],
	['fit6', '6 per row'],
	['portrait', 'Portrait cards'],
	['banner', 'One-room banner'],
] as const
export type CuratedStyle = (typeof CURATED_STYLES)[number][0]

const MAX_ROOMS = 50
const PUBLIC = 1

/** `/lists`: every curated row, one editor each. */
export function CuratedListsPage() {
	return (
		<Page>
			<PageHeader
				title="Curated lists"
				description="Rows you fill by hand, in the order players see them."
			/>
			<CuratedLists />
		</Page>
	)
}

function CuratedLists() {
	const res = useResource(
		(signal) => staffCall<{ rows?: CuratedRowName[] }>('/lists', { signal }),
		[]
	)
	if (res.loading && !res.data) return <ListSkeleton />
	if (res.error)
		return <ErrorState title="Couldn't load the lists" error={res.error} onRetry={res.reload} />
	const rows = res.data?.rows ?? []
	if (rows.length === 0) return <PanelEmpty>No curated lists on this server.</PanelEmpty>
	return (
		<>
			{rows.map((row) => (
				<CuratedRowEditor key={row.slug} row={row} />
			))}
		</>
	)
}

const sameIds = (a: CuratedPick[], b: CuratedPick[]) =>
	a.length === b.length && a.every((p, i) => p.roomId === b[i]!.roomId)

function CuratedRowEditor({ row }: { row: CuratedRowName }) {
	const { hosts } = useConfig()
	const url = `/lists/${encodeURIComponent(row.slug)}`
	const res = useResource(
		(signal) => staffCall<{ rooms?: CuratedPick[]; style?: CuratedStyle }>(url, { signal }),
		[url]
	)
	const saved = res.data?.rooms ?? []
	const savedStyle: CuratedStyle = res.data?.style ?? 'standard'
	const [picks, setPicks] = useState<CuratedPick[]>([])
	const [style, setStyle] = useState<CuratedStyle>('standard')
	const [text, setText] = useState('')
	const [adding, setAdding] = useState(false)
	const [saving, setSaving] = useState(false)
	const [error, setError] = useState<string | null>(null)
	useEffect(() => {
		if (!res.data) return
		setPicks(res.data.rooms ?? [])
		setStyle(res.data.style ?? 'standard')
	}, [res.data])
	const dirty = !!res.data && (!sameIds(picks, saved) || style !== savedStyle)
	const bannerTooMany = style === 'banner' && picks.length > 1

	const add = async () => {
		const t = text.trim().replace(/^\^/, '').replace(/^#/, '')
		if (!t) return
		setAdding(true)
		setError(null)
		try {
			let pick: CuratedPick
			if (/^\d+$/.test(t)) {
				pick = {
					roomId: Number(t),
					name: null,
					imageName: null,
					accessibility: null,
					missing: false,
				}
			} else {
				const r = await call<{ RoomId?: number; Name?: string; Accessibility?: number }>(
					`${hosts.rooms}/rooms?name=${encodeURIComponent(t)}`,
					{ auth: true }
				)
				if (typeof r.RoomId !== 'number') throw new Error(`There's no room called ^${t}.`)
				pick = {
					roomId: r.RoomId,
					name: r.Name ?? t,
					imageName: null,
					accessibility: r.Accessibility ?? null,
					missing: false,
				}
			}
			if (picks.some((p) => p.roomId === pick.roomId)) throw new Error("It's already on the list.")
			if (picks.length >= MAX_ROOMS) throw new Error(`A list holds at most ${MAX_ROOMS} rooms.`)
			setPicks([...picks, pick])
			setText('')
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setAdding(false)
		}
	}

	const move = (i: number, dir: -1 | 1) => {
		const j = i + dir
		if (j < 0 || j >= picks.length) return
		const next = [...picks]
		;[next[i], next[j]] = [next[j]!, next[i]!]
		setPicks(next)
	}

	const save = async () => {
		setSaving(true)
		setError(null)
		try {
			const r = await staffCall<{ rooms: CuratedPick[]; style: CuratedStyle }>(url, {
				method: 'PUT',
				json: { roomIds: picks.map((p) => p.roomId), style },
			})
			res.set(r)
			toast.success(`Saved ${plural(r.rooms.length, 'room')} to ${row.title}.`)
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setSaving(false)
		}
	}

	const inputId = `curated-${row.slug}`
	return (
		<Panel
			flush
			title={row.title}
			description={
				<>
					<code className="font-mono">{row.slug}</code> · shown in this order. Private or deleted
					rooms are skipped in game.
				</>
			}
			action={
				<>
					<StatusChip tone="neutral">{plural(picks.length, 'room')}</StatusChip>
					{dirty ? (
						<Button variant="ghost" size="sm" onClick={() => res.data && res.set({ ...res.data })}>
							Discard
						</Button>
					) : null}
					<Button
						size="sm"
						disabled={!dirty || saving || bannerTooMany}
						onClick={() => void save()}
					>
						{saving ? <Spinner /> : null} {saving ? 'Saving…' : 'Save'}
					</Button>
				</>
			}
		>
			{res.loading && !res.data ? (
				<PanelBody>
					<ListSkeleton rows={2} />
				</PanelBody>
			) : res.error ? (
				<PanelBody>
					<ErrorState title="Couldn't load this list" error={res.error} onRetry={res.reload} />
				</PanelBody>
			) : (
				<>
					<PanelBody className="grid gap-4 border-b sm:grid-cols-2">
						<LabeledField
							label="Style"
							htmlFor={`${inputId}-style`}
							hint={
								bannerTooMany
									? 'A banner shows one room. Remove the others before saving.'
									: 'How the game draws this row.'
							}
						>
							<OptionSelect
								id={`${inputId}-style`}
								value={style}
								onValueChange={setStyle}
								options={CURATED_STYLES}
							/>
						</LabeledField>
						<form onSubmit={(e) => (e.preventDefault(), void add())}>
							<ActionField
								label="Add a room"
								htmlFor={inputId}
								hint="By exact name or id. New rooms go to the end."
								input={
									<Input
										id={inputId}
										placeholder="^Name or id"
										value={text}
										onChange={(e) => setText(e.target.value)}
									/>
								}
								button={
									<Button type="submit" variant="outline" disabled={adding}>
										{adding ? <Spinner aria-hidden /> : <Plus />} Add
									</Button>
								}
							/>
						</form>
						<ErrorText>{error}</ErrorText>
					</PanelBody>
					{picks.length === 0 ? (
						<PanelEmpty icon={DoorOpen}>No rooms on this list.</PanelEmpty>
					) : (
						<ol className="divide-y">
							{picks.map((p, i) => (
								<li key={p.roomId} className="flex flex-wrap items-center gap-3 px-6 py-2.5">
									<span className="w-6 text-right text-sm text-muted-foreground tabular-nums">
										{i + 1}
									</span>
									<Link href={`/rooms/${p.roomId}`} className="font-medium">
										{p.name ? roomName(p.name) : `Room #${p.roomId}`}
									</Link>
									<span className="font-mono text-xs text-muted-foreground">#{p.roomId}</span>
									{p.missing ? <StatusChip tone="danger">Deleted</StatusChip> : null}
									{!p.missing && p.accessibility !== null && p.accessibility !== PUBLIC ? (
										<StatusChip tone="warning">Not public</StatusChip>
									) : null}
									<span className="ml-auto flex gap-1">
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Move room #${p.roomId} up`}
											disabled={i === 0}
											onClick={() => move(i, -1)}
										>
											<ArrowUp />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Move room #${p.roomId} down`}
											disabled={i === picks.length - 1}
											onClick={() => move(i, 1)}
										>
											<ArrowDown />
										</Button>
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={`Remove room #${p.roomId}`}
											onClick={() => setPicks(picks.filter((x) => x.roomId !== p.roomId))}
										>
											<X />
										</Button>
									</span>
								</li>
							))}
						</ol>
					)}
				</>
			)}
		</Panel>
	)
}
