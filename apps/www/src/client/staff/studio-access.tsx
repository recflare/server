import { Plus, Wand2 } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { ErrorState, ErrorText, ListSkeleton } from '@/components/app/feedback'
import { StateTabs } from '@/components/layout'
import { Badge } from '@/components/ui/badge'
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
import { messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { stripLead } from '@/lib/format'
import { useAction, useResource } from '@/lib/hooks'
import { useNames } from '@/lib/names'

import { staffCall } from './common'
import { ActionField, Page, PageHeader, Panel, PanelBody, PanelEmpty } from './kit'
import { PersonCell } from './permissions'

/**
 * Studio access, matching the www worker's logic: one access *kind* at a time, each an
 * independent whitelist on the server (`/api/staff/studio-access?kind=…`). Every kind works the
 * same: list the players who have it, add a player by username, remove one by id. Server routes:
 * GET list, POST `{username, kind}` grant, DELETE `/:id?kind=` revoke.
 */
export const STUDIO_ACCESS_KINDS = [
	['studio', 'Room uploads'],
	['avatar-items', 'Avatar items'],
	['avatar-costumes', 'Costumes'],
	['avatar-badges', 'Badges'],
	['avatar-consumables', 'Consumables'],
	['screenshare', 'Screen sharing'],
] as const

type AccessKind = (typeof STUDIO_ACCESS_KINDS)[number][0]

function kindLabel(kind: AccessKind): string {
	return STUDIO_ACCESS_KINDS.find(([k]) => k === kind)?.[1] ?? kind
}

function kindBlurb(kind: AccessKind): string {
	if (kind === 'studio') return 'Who can upload from RecFlare Studio.'
	if (kind === 'screenshare') return 'Who can share their screen in video players.'
	return 'Granted on its own, but they also need Studio upload access. Roomie equipment still needs developer access.'
}

interface AccessRow {
	accountId: number
	username: string | null
	displayName: string | null
	enabled: boolean
}

export function StudioAccessListPage() {
	const [kind, setKind] = useState<AccessKind>('studio')
	const res = useResource(
		(signal) =>
			staffCall<{ accounts: AccessRow[] }>(`/studio-access?kind=${encodeURIComponent(kind)}`, {
				signal,
			}),
		[kind]
	)
	const [name, setName] = useState('')
	const add = useAction(async () => {
		const username = stripLead(name)
		if (!username) throw new Error('Enter a username.')
		const r = await staffCall<{ username: string; alreadyGranted: boolean }>('/studio-access', {
			json: { username, kind },
		})
		toast.success(
			r.alreadyGranted
				? `@${r.username} already has ${kindLabel(kind)} access.`
				: `@${r.username} now has ${kindLabel(kind)} access. They pick it up at their next Studio sign-in.`
		)
		setName('')
		res.reload()
	})

	const rows = res.data?.accounts ?? []
	// the list carries no pictures: one bulk lookup fills them in
	const { hosts } = useConfig()
	const known = useNames(
		hosts.accounts,
		rows.map((r) => r.accountId)
	)

	const remove = async (row: AccessRow) => {
		const before = res.data
		if (before)
			res.set({ ...before, accounts: before.accounts.filter((a) => a.accountId !== row.accountId) })
		try {
			await staffCall(`/studio-access/${row.accountId}?kind=${encodeURIComponent(kind)}`, {
				method: 'DELETE',
			})
			toast.success(`${kindLabel(kind)} access removed.`)
		} catch (e) {
			toast.error(messageOf(e))
			res.reload()
		}
	}

	return (
		<Page>
			<PageHeader title="Studio access" description="Who can use each part of RecFlare Studio." />

			<StateTabs
				tabs={STUDIO_ACCESS_KINDS.map(([k, label]): [AccessKind, string] => [k, label])}
				active={kind}
				onChange={setKind}
			/>

			<Panel
				flush
				title={kindLabel(kind)}
				description={kindBlurb(kind)}
				action={res.data ? <Badge variant="secondary">{rows.length}</Badge> : null}
			>
				<PanelBody className="border-b">
					<form
						className="flex max-w-md flex-col gap-1"
						onSubmit={(e) => (e.preventDefault(), void add.run())}
					>
						<ActionField
							label="Add a player"
							htmlFor="sa-add"
							input={
								<Input
									id="sa-add"
									aria-label="Username to add"
									placeholder="@username"
									value={name}
									onChange={(e) => setName(e.target.value)}
								/>
							}
							button={
								<Button type="submit" variant="outline" disabled={add.pending}>
									{add.pending ? <Spinner /> : <Plus />} {add.pending ? 'Adding…' : 'Add'}
								</Button>
							}
						/>
						<ErrorText>{add.error}</ErrorText>
					</form>
				</PanelBody>

				{res.loading && !res.data ? (
					<PanelBody>
						<ListSkeleton />
					</PanelBody>
				) : null}
				{res.error ? (
					<PanelBody>
						<ErrorState title="Couldn't load the list" error={res.error} onRetry={res.reload} />
					</PanelBody>
				) : null}
				{res.data && rows.length === 0 ? (
					<PanelEmpty icon={Wand2}>Nobody has {kindLabel(kind)} access yet.</PanelEmpty>
				) : null}
				{rows.length ? (
					<Table>
						<TableHeader>
							<TableRow>
								<TableHead>Player</TableHead>
								<TableHead />
							</TableRow>
						</TableHeader>
						<TableBody>
							{rows.map((r) => (
								<TableRow key={r.accountId}>
									<TableCell>
										<PersonCell
											row={{
												accountId: r.accountId,
												username: r.username ?? `account ${r.accountId}`,
												displayName: r.displayName ?? undefined,
											}}
											image={known(r.accountId)?.profileImage}
											tab="access"
										/>
									</TableCell>
									<TableCell className="text-right">
										<Button size="sm" variant="outline" onClick={() => void remove(r)}>
											Remove
										</Button>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				) : null}
			</Panel>
		</Page>
	)
}
