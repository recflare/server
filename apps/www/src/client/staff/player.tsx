/**
 * The player page, built from what the www worker serves, as the previous client's staff pages
 * are: the public account from `{accounts}`, the moderation history
 * (`GET /api/staff/players/:id`) and linked accounts (`.../linked`), the account fixes
 * (`.../username-changes`, `clear-password`, `clear-dorm`, `clear-ips`, `mark-images-invisible`),
 * renames on `{accounts}`, and for developers gifts, Plus, staff role, sandbox and Studio access.
 */
import { UserRound } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Facts, PlayerAvatar } from '@/components/app/data'
import { EmptyState, ErrorState, Loading } from '@/components/app/feedback'
import { OptionSelect } from '@/components/app/option-select'
import { Button } from '@/components/ui/button'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { localDateTime, plural } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { bulkNames } from '@/lib/names'
import { navigate, useLocation } from '@/lib/router'
import { useSignedIn } from '@/lib/session'
import { grantableStaffRoles, STAFF_ROLE_LABEL } from '@/lib/staff-roles'

import { ConfirmButton, staffCall } from './common'
import {
	BackButton,
	IdChip,
	Page,
	PageHeader,
	Panel,
	QueryTabs,
	SettingRow,
	SettingsList,
	SettingSwitch,
	StateBadge,
	useTabParam,
} from './kit'
import { PlayerModerationTab, PlayerPlatformLogins, PlayerStandingCard } from './moderation'
import { ClearPasswordButton, NamesCard, PlayerGiftsTab } from './player-cards'
import { STUDIO_ACCESS_KINDS } from './studio-access'

import type { StaffRole } from '@/lib/staff-roles'

const TABS = ['overview', 'moderation', 'account', 'gifts', 'access'] as const
type Tab = (typeof TABS)[number]
const DEV_TABS: Tab[] = ['gifts', 'access']
const TAB_LABEL: Record<Tab, string> = {
	overview: 'Overview',
	moderation: 'Moderation',
	account: 'Account',
	gifts: 'Gifts',
	access: 'Roles and access',
}

/** `/players/<id>`. */
export function PlayerPage({ id }: { id: number }) {
	const { hosts } = useConfig()
	const { pathname, query } = useLocation()
	const developer = useSignedIn().roles.developer === true
	const tabs = developer ? [...TABS] : TABS.filter((t) => !DEV_TABS.includes(t))
	const asked = useTabParam(TABS, 'overview')
	const tab = tabs.includes(asked) ? asked : 'overview'
	const res = useResource(
		(signal) =>
			bulkNames(hosts.accounts, [id]).then((list) => {
				if (signal.aborted) return null
				return list.find((p) => p.accountId === id) ?? null
			}),
		[id, hosts.accounts]
	)
	const p = res.data
	if (res.loading && p === undefined) return <Loading />
	if (res.error) {
		return (
			<Page>
				<BackButton fallback="/players" />
				<ErrorState title="Couldn't load this player" error={res.error} onRetry={res.reload} />
			</Page>
		)
	}
	if (!p) {
		return (
			<EmptyState icon={UserRound} title="No such player">
				There's no account #{id}.
			</EmptyState>
		)
	}
	const goTab = (t: Tab) => {
		const q = new URLSearchParams(query)
		if (t === 'overview') q.delete('tab')
		else q.set('tab', t)
		const str = q.toString()
		navigate(`${pathname}${str ? `?${str}` : ''}`, { replace: true })
	}
	return (
		<Page>
			<PageHeader
				back={<BackButton fallback="/players" />}
				leading={
					<PlayerAvatar
						src={imageUrl(hosts.img, p.profileImage ?? null, 96)}
						name={p.displayName || p.username}
						className="size-12"
					/>
				}
				title={p.displayName || p.username}
				badges={<IdChip id={id} />}
				meta={<span className="text-sm text-muted-foreground">@{p.username}</span>}
				actions={
					hosts.www ? (
						<Button asChild variant="outline">
							<a
								href={`${hosts.www}/u/${encodeURIComponent(p.username)}`}
								target="_blank"
								rel="noreferrer"
							>
								Public profile
							</a>
						</Button>
					) : null
				}
				tabs={
					<QueryTabs
						tabs={tabs.map((t) => [t, TAB_LABEL[t]] as [Tab, string])}
						active={tab}
						fallback="overview"
					/>
				}
			/>
			{tab === 'overview' ? (
				<div className="grid gap-6 lg:grid-cols-2">
					<Panel title="At a glance">
						<Facts
							items={[
								['Username', `@${p.username}`],
								['Display name', p.displayName || '—'],
								[
									'Account id',
									<span key="id" className="font-mono text-xs">
										#{id}
									</span>,
								],
								['Account created', p.createdAt ? localDateTime(p.createdAt, '—') : '—'],
								['Platform logins', <PlayerPlatformLogins key="logins" playerId={id} />],
								['Bio', <PlayerBio key="bio" id={id} />],
							]}
						/>
					</Panel>
					<PlayerStandingCard id={id} onOpen={() => goTab('moderation')} />
				</div>
			) : null}
			{tab === 'moderation' ? <PlayerModerationTab id={id} /> : null}
			{tab === 'account' ? (
				<div className="grid items-start gap-6 lg:grid-cols-2">
					<NamesCard
						playerId={id}
						person={{ username: p.username, displayName: p.displayName ?? '' }}
						onRenamed={res.reload}
					/>
					<AccountFixesPanel playerId={id} username={p.username} />
				</div>
			) : null}
			{tab === 'gifts' ? (
				<>
					<PlayerGiftsTab playerId={id} username={p.username} />
					<GrantPlusPanel playerId={id} />
				</>
			) : null}
			{tab === 'access' ? (
				<div className="grid items-start gap-6 lg:grid-cols-2">
					<StaffRolePanel playerId={id} username={p.username} />
					<SandboxPanel playerId={id} />
					<StudioAccessPanel playerId={id} />
				</div>
			) : null}
		</Page>
	)
}

/** Their bio, from `{accounts}` like the public profile reads it. */
function PlayerBio({ id }: { id: number }) {
	const { hosts } = useConfig()
	const res = useResource(
		(signal) => call<{ bio?: unknown }>(`${hosts.accounts}/account/${id}/bio`, { signal }),
		[id, hosts.accounts]
	)
	const bio = typeof res.data?.bio === 'string' ? res.data.bio.trim() : ''
	if (res.loading) return <span className="text-muted-foreground">…</span>
	return <span className="whitespace-pre-wrap">{bio || '—'}</span>
}

/**
 * The account fixes RecFlare's staff page offers: one more username change, clear the dorm, clear
 * the IP history and hide every image. All but the first ask first.
 */
export function AccountFixesPanel({ playerId, username }: { playerId: number; username: string }) {
	const base = `/players/${playerId}`
	const [adding, setAdding] = useState(false)
	const who = `@${username}`
	return (
		<Panel title="Account fixes" description="Each one is on the audit log.">
			<SettingsList>
				<SettingRow
					title="Username changes"
					description="Gives them one more username change."
					actions={
						<Button
							variant="outline"
							size="sm"
							disabled={adding}
							onClick={() => {
								setAdding(true)
								staffCall<{ availableUsernameChanges: number }>(`${base}/username-changes`, {
									method: 'POST',
								})
									.then((r) =>
										toast.success(
											`${who} now has ${plural(r.availableUsernameChanges, 'username change')}.`
										)
									)
									.catch((e: unknown) => toast.error(messageOf(e)))
									.finally(() => setAdding(false))
							}}
						>
							Add one
						</Button>
					}
				/>
				<SettingRow
					title="Password"
					description="For players who forgot it and have no email on the account. They set a new one in game."
					actions={<ClearPasswordButton playerId={playerId} />}
				/>
				<SettingRow
					title="Dorm"
					description="Empties their dorm so it loads in the 2023 client. The old save is kept."
					actions={
						<ConfirmButton
							label="Clear dorm"
							title="Clear their dorm?"
							description="Their dorm is saved empty. The old save is kept and can be restored."
							confirmLabel="Clear dorm"
							pendingLabel="Clearing…"
							onConfirm={async () => {
								const r = await staffCall<{ saveId: number | null; previousSaveId: number | null }>(
									`${base}/clear-dorm`,
									{ method: 'POST' }
								)
								toast.success(
									r.saveId === null
										? `${who}'s dorm was already empty.`
										: `Cleared ${who}'s dorm. The old save is #${r.previousSaveId ?? '?'}.`
								)
							}}
						/>
					}
				/>
				<SettingRow
					title="IP history"
					description="For players a ban keeps catching through a shared network. Their current address is recorded again when they next sign in."
					actions={
						<ConfirmButton
							label="Clear IPs"
							title="Clear their IP history?"
							description="Deletes every address they were seen from, sign-up and last sign-in IPs included. It can't be undone. Their current address is recorded again the next time they sign in."
							confirmLabel="Clear IPs"
							pendingLabel="Clearing…"
							onConfirm={async () => {
								const r = await staffCall<{ cleared: number }>(`${base}/clear-ips`, {
									method: 'POST',
								})
								toast.success(`Cleared ${plural(r.cleared, 'address', 'addresses')}.`)
							}}
						/>
					}
				/>
				<SettingRow
					title="Images"
					description="Hides every image they uploaded, from everyone including them. Nothing is deleted."
					actions={
						<ConfirmButton
							label="Hide all images"
							variant="destructive"
							title={`Hide all of ${who}'s images?`}
							description="Every image they uploaded is hidden and locked. They can't make them public again."
							confirmLabel="Hide all images"
							pendingLabel="Hiding…"
							onConfirm={async () => {
								const r = await staffCall<{ marked: number }>(`${base}/mark-images-invisible`, {
									method: 'POST',
								})
								toast.success(
									r.marked === 0
										? `${who} had no images left to hide.`
										: `Hid ${plural(r.marked, 'image')}.`
								)
							}}
						/>
					}
				/>
			</SettingsList>
		</Panel>
	)
}

/** Rec Room Plus, from their next sign-in. */
function GrantPlusPanel({ playerId }: { playerId: number }) {
	return (
		<Panel title="Rec Room Plus" description="Applies next sign-in.">
			<ConfirmButton
				label="Grant Plus"
				title="Grant Rec Room Plus?"
				description="They get Plus from their next sign-in."
				confirmLabel="Grant Plus"
				confirmVariant="default"
				pendingLabel="Granting…"
				onConfirm={async () => {
					const r = await staffCall<{ hadPlus: boolean }>(`/players/${playerId}/grant-plus`, {
						method: 'POST',
					})
					toast.success(r.hadPlus ? 'They already had Plus.' : 'Plus granted.')
				}}
			/>
		</Panel>
	)
}

const ROLE_LABEL: Record<StaffRole | 'none', string> = {
	...STAFF_ROLE_LABEL,
	none: 'Not staff',
}

/** Their one staff role, from the roster; an admin may set Developer, a developer any team below. */
function StaffRolePanel({ playerId, username }: { playerId: number; username: string }) {
	const admin = useSignedIn().roles.admin === true
	const res = useResource(
		(signal) =>
			staffCall<{ accounts?: Array<{ accountId: number; role: StaffRole }> }>('/staff-roles', {
				signal,
			}),
		[]
	)
	const current: StaffRole | 'none' =
		res.data?.accounts?.find((a) => a.accountId === playerId)?.role ?? 'none'
	// Lowest first, as before: "Not staff", then up the hierarchy.
	const grantable: Array<StaffRole | 'none'> = ['none', ...grantableStaffRoles(admin).reverse()]
	const [wanted, setWanted] = useState<StaffRole | 'none' | null>(null)
	const choice = wanted ?? current
	const locked = current === 'admin' || !grantable.includes(current)
	return (
		<Panel
			title="Staff role"
			description="Applies next sign-in. Only admins can make or change developers."
		>
			{res.loading && !res.data ? (
				<p className="text-sm text-muted-foreground">Loading…</p>
			) : res.error ? (
				<ErrorState title="Couldn't load staff roles" error={res.error} onRetry={res.reload} />
			) : locked ? (
				<p className="text-sm">{ROLE_LABEL[current]}. You can't change this role here.</p>
			) : (
				<div className="flex flex-wrap items-center gap-2">
					<OptionSelect
						aria-label="Staff role"
						className="w-44"
						value={choice}
						onValueChange={setWanted}
						options={grantable.map((r) => [r, ROLE_LABEL[r]] as const)}
					/>
					<ConfirmButton
						label="Save role"
						size="default"
						disabled={choice === current}
						title={`Make @${username} ${ROLE_LABEL[choice].toLowerCase()}?`}
						description="Applies next sign-in."
						confirmLabel="Save role"
						confirmVariant={choice === 'none' ? 'destructive' : 'default'}
						pendingLabel="Saving…"
						onConfirm={async () => {
							await staffCall(`/players/${playerId}/staff-role`, {
								method: 'PUT',
								json: { role: choice === 'none' ? null : choice },
							})
							setWanted(null)
							toast.success('Role saved.')
							res.reload()
						}}
					/>
				</div>
			)}
		</Panel>
	)
}

/** Their sandbox flag (`/api/staff/account-flags`, `isSandbox`). */
function SandboxPanel({ playerId }: { playerId: number }) {
	const res = useResource(
		(signal) =>
			staffCall<{ accounts?: Array<{ accountId: number }> }>('/account-flags?flag=isSandbox', {
				signal,
			}),
		[]
	)
	const [busy, setBusy] = useState(false)
	const on = !!res.data?.accounts?.some((a) => a.accountId === playerId)
	return (
		<Panel title="Sandbox">
			<SettingsList>
				<SettingSwitch
					title="Sandbox account"
					badge={res.data ? <StateBadge on={on} /> : null}
					description="Uses the sandbox voice servers from their next room join."
					checked={on}
					loading={res.loading && !res.data}
					error={res.error}
					disabled={busy}
					onCheckedChange={(v) => {
						setBusy(true)
						staffCall('/account-flags', {
							method: 'PUT',
							json: { accountId: playerId, isSandbox: v },
						})
							.then(() => {
								toast.success(v ? 'Moved to the sandbox.' : 'Moved off the sandbox.')
								res.reload()
							})
							.catch((e: unknown) => toast.error(messageOf(e)))
							.finally(() => setBusy(false))
					}}
				/>
			</SettingsList>
		</Panel>
	)
}

/** Each Studio access kind as a switch, from the per-kind lists RecFlare serves. */
function StudioAccessPanel({ playerId }: { playerId: number }) {
	const res = useResource(
		(signal) =>
			Promise.all(
				STUDIO_ACCESS_KINDS.map(([kind]) =>
					staffCall<{ accounts?: Array<{ accountId: number }> }>(
						`/studio-access?kind=${encodeURIComponent(kind)}`,
						{ signal }
					).then((r) => [kind, !!r.accounts?.some((a) => a.accountId === playerId)] as const)
				)
			).then((pairs) => Object.fromEntries(pairs) as Record<string, boolean>),
		[playerId]
	)
	const [busy, setBusy] = useState(false)
	const d = res.data
	const set = (kind: string, on: boolean) => {
		setBusy(true)
		const send = on
			? staffCall('/studio-access', { method: 'POST', json: { accountId: playerId, kind } })
			: staffCall(`/studio-access/${playerId}?kind=${encodeURIComponent(kind)}`, {
					method: 'DELETE',
				})
		send
			.then(() => {
				toast.success('Saved. It applies the next time they sign in.')
				res.reload()
			})
			.catch((e: unknown) => toast.error(messageOf(e)))
			.finally(() => setBusy(false))
	}
	return (
		<Panel title="RecFlare Studio" description="Applies next sign-in.">
			<SettingsList>
				{STUDIO_ACCESS_KINDS.map(([kind, label]) => (
					<SettingSwitch
						key={kind}
						title={label}
						checked={!!d?.[kind]}
						loading={res.loading && !d}
						error={res.error}
						disabled={busy}
						onCheckedChange={(v) => set(kind, v)}
					/>
				))}
			</SettingsList>
		</Panel>
	)
}
