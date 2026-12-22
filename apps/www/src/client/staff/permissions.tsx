/**
 * Staff roles (ported from the previous client): everyone on staff with their one role, the lists a
 * developer keeps by hand (Influencers, the two event-broadcasting roles, Sandbox, Art Team), each
 * on its own tab of Access, and your own sandbox switch.
 *
 * The hierarchy is admin ⊃ developer ⊃ moderator (see `@/lib/staff-roles`). Who may assign what
 * follows it: an admin sets Developer or Moderator, a developer only Moderator, so to a developer
 * the developer rows are read-only, and admin rows are read-only to everyone (Admin is granted from
 * the CLI). The server enforces all of it (`/api/staff/staff-roles`,
 * `/api/staff/players/:id/staff-role`, `/api/staff/account-flags`); this page only decides which
 * controls to draw.
 */
import { Trash2, UserPlus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'

import { PlayerAvatar } from '@/components/app/data'
import { ErrorState, ErrorText, ListSkeleton, SuccessText } from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { ApiError, call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { useResource } from '@/lib/hooks'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'
import { useSignedIn } from '@/lib/session'
import {
	grantableStaffRoles,
	STAFF_ROLE_LABEL as ROLE_LABEL,
	STAFF_ROLE_NOUN as ROLE_NOUN,
} from '@/lib/staff-roles'

import { staffCall } from './common'
import {
	Page,
	PageHeader,
	Panel,
	PanelBody,
	PanelEmpty,
	SettingsList,
	SettingSwitch,
	StateBadge,
} from './kit'

import type { FormEvent } from 'react'
import type { GrantableStaffRole as GrantableRole, StaffRole } from '@/lib/staff-roles'

export interface FlaggedAccount {
	accountId: number
	username: string
	displayName?: string
}

type StaffMember = FlaggedAccount & { profileImage?: string | null; role: StaffRole }

/** The hand-kept role lists `/api/staff/account-flags` manages. */
const FLAG_LISTS = {
	isInfluencer: {
		title: 'Influencers',
		noun: 'an influencer',
		about:
			'Players with the influencer role. It also lists them in the partner program. Applies next sign-in.',
	},
	isSandbox: {
		title: 'Sandbox',
		noun: 'on the sandbox',
		about:
			'Accounts that use the sandbox voice servers, for testing a Tachyon build. Applies next time they join a room.',
	},
	isArtTeam: {
		title: 'Art Team',
		noun: 'on the art team',
		about:
			'Can publish avatar items as Coach in Rec Room Studio. They also need Studio access. Applies next sign-in. Removing someone blocks their pending builds from publishing.',
	},
	isEventBroadcaster: {
		title: 'Broadcast events',
		noun: 'able to make broadcast events',
		about:
			"Can make overflow events, here and in the game, and broadcast in their own. The game shows them the settings after their next sign-in. Once removed, they can't start another broadcast.",
	},
	isGuestBroadcaster: {
		title: 'Guest broadcasters',
		noun: 'a guest broadcaster',
		about:
			"Can broadcast in someone else's event when its creator lets them. Without this the server won't start their broadcast. It doesn't let them make broadcast events.",
	},
} as const

type FlagKey = keyof typeof FLAG_LISTS

/** The account behind an exact `@username` (an indexed equality lookup, never a prefix match). */
async function accountIdForUsername(accounts: string, input: string): Promise<number> {
	const name = input.trim().replace(/^@/, '')
	if (name === '') throw new Error('Enter a username.')
	try {
		const found = await call<{ accountId?: unknown }>(
			`${accounts}/account/username/${encodeURIComponent(name)}`
		)
		if (typeof found.accountId === 'number') return found.accountId
	} catch (err) {
		if (!(err instanceof ApiError && err.status === 404)) throw err
	}
	throw new Error(`There's no player called @${name}.`)
}

/** A player's picture, name and @username: the cell every access list uses. */
export function PersonCell({
	row,
	image,
	tab = 'moderation',
}: {
	row: FlaggedAccount
	image?: string | null
	tab?: string
}) {
	const { hosts } = useConfig()
	return (
		<span className="flex min-w-0 flex-1 items-center gap-3">
			<PlayerAvatar
				src={imageUrl(hosts.img, image ?? null, 64)}
				name={row.displayName || row.username}
				className="size-9 shrink-0"
			/>
			<span className="grid min-w-0 leading-tight">
				<Link href={`/players/${row.accountId}?tab=${tab}`} className="truncate font-medium">
					{row.displayName || row.username}
				</Link>
				<span className="truncate text-sm text-muted-foreground">@{row.username}</span>
			</span>
		</span>
	)
}

/** `/access`: who is on staff. */
export function StaffRolesPage() {
	const { roles } = useSignedIn()
	return (
		<Page>
			<PageHeader
				title="Access"
				description="Who's on staff and what they can do. Changes apply the next time they sign in."
			/>
			<StaffRoster admin={roles.admin === true} />
		</Page>
	)
}

/** `/access/programs`: players with a special role who aren't staff. */
export function ProgramsPage() {
	return (
		<Page>
			<PageHeader
				title="Access"
				description="Players with a special role who aren't on staff. Changes apply the next time they sign in."
			/>
			<div className="grid items-start gap-6 lg:grid-cols-2">
				<FlagList flag="isInfluencer" />
			</div>
		</Page>
	)
}

/** `/access/broadcasting`: who may run broadcast events, and who may broadcast in someone else's. */
export function BroadcastAccessPage() {
	return (
		<Page>
			<PageHeader
				title="Access"
				description="Who can make broadcast events, and who can broadcast in them as a guest."
			/>
			<div className="grid items-start gap-6 lg:grid-cols-2">
				<FlagList flag="isEventBroadcaster" />
				<FlagList flag="isGuestBroadcaster" />
			</div>
		</Page>
	)
}

/** `/access/sandbox`: the accounts on the sandbox voice servers, and your own switch. */
export function SandboxPage() {
	return (
		<Page>
			<PageHeader
				title="Access"
				description="Accounts on the sandbox voice servers. Changes apply the next time they join a room."
			/>
			<div className="grid items-start gap-6 lg:grid-cols-2">
				<FlagList flag="isSandbox" />
				<MySandbox />
			</div>
		</Page>
	)
}

/** `/access/misc`: the smaller staff permissions that have no page of their own. */
export function MiscAccessPage() {
	return (
		<Page>
			<PageHeader
				title="Access"
				description="Smaller staff permissions. Changes apply the next time they sign in."
			/>
			<div className="grid items-start gap-6 lg:grid-cols-2">
				<FlagList flag="isArtTeam" />
			</div>
		</Page>
	)
}

function StaffRoster({ admin }: { admin: boolean }) {
	const { hosts } = useConfig()
	const grantable = grantableStaffRoles(admin)
	const [rows, setRows] = useState<StaffMember[] | null>(null)
	const [loadError, setLoadError] = useState<string | null>(null)
	const [username, setUsername] = useState('')
	const [newRole, setNewRole] = useState<GrantableRole>('moderator')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)

	const load = useCallback(async () => {
		try {
			const res = await staffCall<{ accounts: StaffMember[] }>('/staff-roles')
			setRows(Array.isArray(res.accounts) ? res.accounts : [])
			setLoadError(null)
		} catch (e) {
			setLoadError(messageOf(e))
		}
	}, [])
	useEffect(() => {
		void load()
	}, [load])

	const setRole = (accountId: number, role: GrantableRole | null) =>
		staffCall<{ username: string }>(`/players/${accountId}/staff-role`, {
			method: 'PUT',
			json: { role },
		})

	const act = async (fn: () => Promise<string>) => {
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			setDone(await fn())
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	const add = (e: FormEvent) => {
		e.preventDefault()
		void act(async () => {
			const id = await accountIdForUsername(hosts.accounts, username)
			// Adding must never quietly change someone already on staff: that is what the row's own
			// picker is for, and for a developer it would be a demotion.
			const existing = rows?.find((r) => r.accountId === id)
			if (existing) {
				throw new Error(
					`@${existing.username} is already ${ROLE_LABEL[existing.role]}. Change their role in the list below.`
				)
			}
			const res = await setRole(id, newRole)
			setUsername('')
			await load()
			return `@${res.username} is now ${ROLE_NOUN[newRole]}.`
		})
	}

	return (
		<Panel
			flush
			title="Staff"
			description={`One role each. Moderators handle reports, player accounts, rooms and content. Developers also get the developer tools and can make moderators. ${
				admin ? 'Admins can also make developers.' : 'Only admins can make or change developers.'
			}`}
		>
			<PanelBody>
				<form onSubmit={add} className="flex flex-wrap items-end gap-2">
					<label className="grid min-w-48 flex-1 gap-1.5 text-sm font-medium">
						Add a person
						<Input
							value={username}
							placeholder="@username"
							autoComplete="off"
							spellCheck={false}
							onChange={(e) => setUsername(e.target.value)}
						/>
					</label>
					{grantable.length > 1 ? (
						<Select value={newRole} onValueChange={(v) => setNewRole(v as GrantableRole)}>
							<SelectTrigger aria-label="Role" className="w-48">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{grantable.map((r) => (
									<SelectItem key={r} value={r}>
										{ROLE_LABEL[r]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					) : null}
					<Button type="submit" disabled={pending || username.trim() === ''}>
						<UserPlus /> Add to staff
					</Button>
				</form>
				<ErrorText>{error}</ErrorText>
				<SuccessText>{done}</SuccessText>
			</PanelBody>
			{loadError ? (
				<PanelBody>
					<ErrorState
						title="Couldn't load the staff list"
						error={loadError}
						onRetry={() => void load()}
					/>
				</PanelBody>
			) : rows === null ? (
				<PanelBody>
					<ListSkeleton />
				</PanelBody>
			) : rows.length === 0 ? (
				<PanelEmpty>Nobody is on staff yet.</PanelEmpty>
			) : (
				<ul className="divide-y border-t">
					{rows.map((row) => {
						// Manageable only when the viewer may grant the role the row HOLDS; the picker then
						// offers exactly the roles the viewer may grant.
						const manageable = (grantable as StaffRole[]).includes(row.role)
						return (
							<li key={row.accountId} className="flex flex-wrap items-center gap-3 px-6 py-3">
								<PersonCell row={row} image={row.profileImage} />
								{manageable ? (
									<>
										<Select
											value={row.role}
											disabled={pending || grantable.length < 2}
											onValueChange={(v) =>
												void act(async () => {
													await setRole(row.accountId, v as GrantableRole)
													await load()
													return `@${row.username} is now ${ROLE_NOUN[v as GrantableRole]}.`
												})
											}
										>
											<SelectTrigger aria-label={`Role for @${row.username}`} className="w-48">
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{grantable.map((r) => (
													<SelectItem key={r} value={r}>
														{ROLE_LABEL[r]}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<Button
											variant="ghost"
											size="icon"
											aria-label={`Remove @${row.username} from staff`}
											disabled={pending}
											onClick={() =>
												void act(async () => {
													await setRole(row.accountId, null)
													await load()
													return `@${row.username} is no longer on staff.`
												})
											}
										>
											<Trash2 />
										</Button>
									</>
								) : (
									<span
										className="text-sm text-muted-foreground"
										title={
											row.role === 'admin'
												? 'Admins are managed from the CLI'
												: 'Only an admin can change a developer'
										}
									>
										{ROLE_LABEL[row.role]}
									</span>
								)}
							</li>
						)
					})}
				</ul>
			)}
		</Panel>
	)
}

/** Everyone holding one account flag, with an add-by-username form and a remove per row. */
function FlagList({ flag }: { flag: FlagKey }) {
	const { hosts } = useConfig()
	const { title, noun, about } = FLAG_LISTS[flag]
	const [rows, setRows] = useState<FlaggedAccount[] | null>(null)
	const [loadError, setLoadError] = useState<string | null>(null)
	const [username, setUsername] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	// the list carries no pictures: one bulk lookup fills them in
	const known = useNames(
		hosts.accounts,
		(rows ?? []).map((r) => r.accountId)
	)

	const load = useCallback(async () => {
		try {
			const res = await staffCall<{ accounts: FlaggedAccount[] }>(`/account-flags?flag=${flag}`)
			setRows(Array.isArray(res.accounts) ? res.accounts : [])
			setLoadError(null)
		} catch (e) {
			setLoadError(messageOf(e))
		}
	}, [flag])
	useEffect(() => {
		void load()
	}, [load])

	const set = async (
		accountId: number,
		value: boolean,
		message: (name: string) => string,
		name: string
	) => {
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			await staffCall('/account-flags', { method: 'PUT', json: { accountId, [flag]: value } })
			await load()
			setDone(message(name))
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	const add = async (e: FormEvent) => {
		e.preventDefault()
		const name = username.trim().replace(/^@/, '')
		try {
			const id = await accountIdForUsername(hosts.accounts, name)
			await set(id, true, (n) => `@${n} is now ${noun}.`, name)
			setUsername('')
		} catch (err) {
			setError(messageOf(err))
		}
	}

	return (
		<Panel flush title={title} description={about}>
			<PanelBody>
				<form onSubmit={(e) => void add(e)} className="flex flex-wrap items-end gap-2">
					<label className="grid min-w-40 flex-1 gap-1.5 text-sm font-medium">
						Add a person
						<Input
							value={username}
							placeholder="@username"
							autoComplete="off"
							spellCheck={false}
							onChange={(e) => setUsername(e.target.value)}
						/>
					</label>
					<Button type="submit" disabled={pending || username.trim() === ''}>
						<UserPlus /> Add
					</Button>
				</form>
				<ErrorText>{error}</ErrorText>
				<SuccessText>{done}</SuccessText>
			</PanelBody>
			{loadError ? (
				<PanelBody>
					<ErrorState
						title={`Couldn't load ${title.toLowerCase()}`}
						error={loadError}
						onRetry={() => void load()}
					/>
				</PanelBody>
			) : rows === null ? (
				<PanelBody>
					<ListSkeleton />
				</PanelBody>
			) : rows.length === 0 ? (
				<PanelEmpty>Nobody yet.</PanelEmpty>
			) : (
				<ul className="divide-y border-t">
					{rows.map((row) => (
						<li key={row.accountId} className="flex items-center gap-3 px-6 py-3">
							<PersonCell row={row} image={known(row.accountId)?.profileImage} />
							<Button
								variant="ghost"
								size="icon"
								aria-label={`Remove @${row.username}`}
								disabled={pending}
								onClick={() =>
									void set(row.accountId, false, (n) => `@${n} is no longer ${noun}.`, row.username)
								}
							>
								<Trash2 />
							</Button>
						</li>
					))}
				</ul>
			)}
		</Panel>
	)
}

/** Your own sandbox flag (`GET`/`PUT /api/staff/sandbox`). */
function MySandbox() {
	const res = useResource((signal) => staffCall<{ sandbox: boolean }>('/sandbox', { signal }), [])
	const [busy, setBusy] = useState(false)
	const on = res.data?.sandbox === true
	return (
		<Panel title="Your sandbox" description="Only affects your own account.">
			<SettingsList>
				<SettingSwitch
					title="Use the sandbox servers"
					badge={res.data ? <StateBadge on={on} /> : null}
					description="Takes effect the next time you join a room."
					checked={on}
					loading={res.loading && !res.data}
					error={res.error}
					disabled={busy}
					onCheckedChange={(v) => {
						setBusy(true)
						staffCall<{ sandbox: boolean }>('/sandbox', { method: 'PUT', json: { sandbox: v } })
							.then((r) => {
								res.set({ sandbox: r.sandbox })
								toast.success(
									r.sandbox
										? "You're in the sandbox. Join a room to use the sandbox servers."
										: "You're out of the sandbox. Join a room to use the live servers."
								)
							})
							.catch((e: unknown) => toast.error(messageOf(e)))
							.finally(() => setBusy(false))
					}}
				/>
			</SettingsList>
		</Panel>
	)
}
