/**
 * Dashboard sections ported from the previous client: the profile showcase, the display name,
 * two-factor sign-in and deleting the account. Each talks to the same service the game does.
 */
import { ArrowDown, ArrowUp, DoorOpen, Trash2 } from 'lucide-react'
import { createContext, useContext, useEffect, useState } from 'react'
import { renderSVG } from 'uqr'

import {
	Callout,
	EmptyState,
	ErrorState,
	ErrorText,
	Loading,
	SuccessText,
} from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { localDateTime, roomName } from '@/lib/format'
import { useSignedIn } from '@/lib/session'

import type { FormEvent, ReactNode } from 'react'
import type { Room } from './rooms'

/**
 * What a settings form is told when it opens inside a dashboard row: how to collapse the row, and
 * how to report a save (the row collapses, shows the new value and raises a toast). Outside a row
 * there is no embed and the forms just show their own result line.
 */
export interface Embed {
	close: () => void
	saved: (message: string, value?: string) => void
}

const EmbedContext = createContext<Embed | null>(null)
export const EmbedProvider = EmbedContext.Provider
export const useEmbed = () => useContext(EmbedContext)

/** The Cancel button of a form opened in a row; nothing elsewhere. */
export function EmbedCancel({ disabled }: { disabled?: boolean }) {
	const embed = useEmbed()
	if (!embed) return null
	return (
		<Button type="button" variant="ghost" disabled={disabled} onClick={embed.close}>
			Cancel
		</Button>
	)
}

/** A settings form's body. The row it opens in is the card, so this has no chrome of its own. */
export function SettingsCard({ children }: { children: ReactNode }) {
	return <div className="grid max-w-2xl gap-4">{children}</div>
}

/* ---------- Showcased rooms ---------- */

/** How many rooms a showcase holds, which the server's PUT enforces. */
export const MAX_SHOWCASED = 5

/** Move the entry at `index` by one place; out of range leaves the list as it was. */
export function moveItem<T>(list: T[], index: number, by: number): T[] {
	const to = index + by
	if (to < 0 || to >= list.length) return list
	const next = [...list]
	;[next[index], next[to]] = [next[to]!, next[index]!]
	return next
}

/**
 * The rooms on the player's profile showcase: the rail the game draws from `rooms`'
 * `GET /showcase/:playerId`. Picked here because the game has no screen for it: add up to five,
 * order them, and Save replaces the whole list (`PUT /api/account/showcase`). Only PUBLIC rooms
 * the player CREATED are offered: co-owned rooms are refused, and the showcase serves only public
 * rooms, so a private pick would vanish on reload.
 */
export function ShowcaseSection() {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const [rooms, setRooms] = useState<Room[] | null>(null)
	const [saved, setSaved] = useState<number[] | null>(null)
	const [picks, setPicks] = useState<number[]>([])
	const [loadError, setLoadError] = useState<string | null>(null)
	const [round, setRound] = useState(0)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const embed = useEmbed()

	useEffect(() => {
		let live = true
		setLoadError(null)
		Promise.all([
			call<unknown>(`${hosts.rooms}/rooms/ownedby/me`, { auth: true }),
			call<unknown>(`${hosts.rooms}/showcase/${account.accountId}`),
		])
			.then(([mine, showcase]) => {
				if (!live) return
				const ids = Array.isArray(showcase) ? (showcase as number[]) : []
				const list = Array.isArray(mine) ? (mine as Room[]) : []
				setRooms(list.filter((r) => r.CreatorAccountId === account.accountId))
				setSaved(ids)
				setPicks(ids)
			})
			.catch((e) => live && setLoadError(messageOf(e)))
		return () => {
			live = false
		}
	}, [hosts.rooms, account.accountId, round])

	if (loadError)
		return (
			<ErrorState
				title="Couldn't load your showcase"
				error={loadError}
				onRetry={() => setRound((n) => n + 1)}
			/>
		)
	if (rooms === null || saved === null) return <Loading />
	if (rooms.length === 0)
		return (
			<EmptyState icon={DoorOpen} title="Nothing to showcase yet">
				Make a room in game and it shows up here.
			</EmptyState>
		)

	const byId = new Map(rooms.map((r) => [r.RoomId, r] as const))
	const dirty = saved.length !== picks.length || saved.some((id, i) => id !== picks[i])
	const full = picks.length >= MAX_SHOWCASED
	const addable = rooms.filter((r) => r.Accessibility === 1 && !picks.includes(r.RoomId))

	const save = async () => {
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			const result = await call<{ roomIds?: number[] }>('/api/account/showcase', {
				method: 'PUT',
				auth: true,
				body: { json: { roomIds: picks } },
			})
			const ids = Array.isArray(result.roomIds) ? result.roomIds : picks
			setSaved(ids)
			setPicks(ids)
			const message =
				ids.length === 0
					? 'Showcase cleared.'
					: `Showcasing ${ids.length} ${ids.length === 1 ? 'room' : 'rooms'}.`
			setDone(message)
			embed?.saved(message)
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	return (
		<SettingsCard>
			<div className="flex items-baseline justify-between gap-3">
				<h2 className="text-lg font-bold">On your profile</h2>
				<span className="text-sm text-muted-foreground tabular-nums">
					{picks.length} of {MAX_SHOWCASED}
				</span>
			</div>
			{picks.length === 0 ? (
				<p className="text-sm text-muted-foreground">Nothing showcased yet. Add a room below.</p>
			) : (
				<ol className="grid gap-2">
					{picks.map((roomId, i) => {
						const room = byId.get(roomId)
						const label = room ? roomName(room.Name ?? '') : `Room #${roomId}`
						return (
							<li
								key={roomId}
								className="flex items-center gap-2 rounded-2xl bg-muted/50 py-2 pr-2 pl-4"
							>
								<span className="w-5 text-sm text-muted-foreground tabular-nums">{i + 1}</span>
								<span className="min-w-0 flex-1 truncate font-medium">{label}</span>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Move ${label} up`}
									disabled={i === 0}
									onClick={() => setPicks(moveItem(picks, i, -1))}
								>
									<ArrowUp />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Move ${label} down`}
									disabled={i === picks.length - 1}
									onClick={() => setPicks(moveItem(picks, i, 1))}
								>
									<ArrowDown />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									aria-label={`Remove ${label}`}
									onClick={() => setPicks(picks.filter((id) => id !== roomId))}
								>
									<Trash2 />
								</Button>
							</li>
						)
					})}
				</ol>
			)}
			<Field>
				<FieldLabel htmlFor="showcase-add">Add a room</FieldLabel>
				<Select
					value=""
					disabled={full || addable.length === 0}
					onValueChange={(v) => setPicks([...picks, Number(v)])}
				>
					<SelectTrigger id="showcase-add" className="w-full">
						<SelectValue
							placeholder={
								full
									? 'The showcase is full'
									: addable.length === 0
										? 'No other public rooms of yours to add'
										: 'Pick one of your public rooms'
							}
						/>
					</SelectTrigger>
					<SelectContent>
						{addable.map((r) => (
							<SelectItem key={r.RoomId} value={String(r.RoomId)}>
								{roomName(r.Name ?? '')}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<FieldDescription className="text-xs">
					Only your own public rooms can be showcased.
				</FieldDescription>
			</Field>
			<ErrorText>{error}</ErrorText>
			{!dirty ? <SuccessText>{done}</SuccessText> : null}
			<div className="flex flex-wrap gap-2">
				<Button type="button" disabled={!dirty || pending} onClick={() => void save()}>
					{pending ? <Spinner /> : null}
					{pending ? 'Saving…' : 'Save showcase'}
				</Button>
				<Button
					type="button"
					variant="ghost"
					disabled={!dirty || pending}
					onClick={() => setPicks(saved)}
				>
					Discard changes
				</Button>
				<EmbedCancel disabled={pending} />
			</div>
		</SettingsCard>
	)
}

/* ---------- Display name ---------- */

export function DisplayNameForm() {
	const { hosts } = useConfig()
	const { account, updateAccount } = useSignedIn()
	const current = account.displayName ?? ''
	const [displayName, setDisplayName] = useState(current)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const embed = useEmbed()
	const next = displayName.trim()

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || next === '' || next === current) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			await call(`${hosts.accounts}/account/me/displayname`, {
				method: 'PUT',
				auth: true,
				body: { form: { displayName: next } },
				emptyBadRequest:
					"That display name can't be used. Use up to 15 letters, numbers, spaces and .,'!?_&()#@:+- and no profanity.",
			})
			updateAccount({ displayName: next })
			setDisplayName(next)
			setDone('Display name saved.')
			embed?.saved('Display name saved.')
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<SettingsCard>
			<form onSubmit={(e) => void submit(e)}>
				<FieldGroup className="gap-4">
					<Field>
						<FieldLabel htmlFor="display-name">Display name</FieldLabel>
						<Input
							id="display-name"
							value={displayName}
							autoComplete="nickname"
							maxLength={15}
							onChange={(e) => setDisplayName(e.target.value)}
							required
						/>
						<FieldDescription className="text-xs">
							Up to 15 characters: letters, numbers, spaces and .,&apos;!?_&amp;()#@:+-
						</FieldDescription>
					</Field>
					<ErrorText>{error}</ErrorText>
					<SuccessText>{done}</SuccessText>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" disabled={pending || next === '' || next === current}>
							{pending ? <Spinner /> : null}
							{pending ? 'Saving…' : 'Save display name'}
						</Button>
						<EmbedCancel disabled={pending} />
					</div>
				</FieldGroup>
			</form>
		</SettingsCard>
	)
}

/* ---------- Bio ---------- */

/** The game's bio limit, which `accounts` enforces. */
export const MAX_BIO_LENGTH = 255

/**
 * The bio on the player's profile, here and in the game: `PUT {accounts}/account/me/bio` (form
 * `bio`), the route the game's own bio box uses. It isn't on `/account/me`, so it's read from its
 * public route first, and the box stays disabled until that answers: a save made before would
 * overwrite a bio the player never saw. Empty clears it.
 */
export function BioForm() {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const [saved, setSaved] = useState<string | null>(null)
	const [bio, setBio] = useState('')
	const [loadError, setLoadError] = useState<string | null>(null)
	const [tick, setTick] = useState(0)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const embed = useEmbed()

	useEffect(() => {
		let live = true
		setLoadError(null)
		call<{ bio?: unknown }>(`${hosts.accounts}/account/${account.accountId}/bio`)
			.then((r) => {
				if (!live) return
				const b = typeof r.bio === 'string' ? r.bio : ''
				setSaved(b)
				setBio(b)
			})
			.catch((e: unknown) => live && setLoadError(messageOf(e)))
		return () => {
			live = false
		}
	}, [hosts.accounts, account.accountId, tick])

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || saved === null || bio === saved) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			await call(`${hosts.accounts}/account/me/bio`, {
				method: 'PUT',
				auth: true,
				body: { form: { bio } },
				emptyBadRequest: `That bio can't be used. Keep it to ${MAX_BIO_LENGTH} characters, with no profanity.`,
			})
			setSaved(bio)
			const message = bio === '' ? 'Bio cleared.' : 'Bio saved.'
			setDone(message)
			embed?.saved(message, bio)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	if (loadError)
		return (
			<ErrorState
				title="Couldn't load your bio"
				error={loadError}
				onRetry={() => setTick((t) => t + 1)}
			/>
		)
	const loading = saved === null
	return (
		<SettingsCard>
			<form onSubmit={(e) => void submit(e)}>
				<FieldGroup className="gap-4">
					<Field>
						<FieldLabel htmlFor="bio">Bio</FieldLabel>
						<Textarea
							id="bio"
							rows={4}
							value={bio}
							maxLength={MAX_BIO_LENGTH}
							disabled={loading}
							placeholder={loading ? 'Loading…' : undefined}
							onChange={(e) => setBio(e.target.value)}
						/>
						<FieldDescription className="text-xs">
							{bio.length} / {MAX_BIO_LENGTH} characters. Leave it empty to have no bio.
						</FieldDescription>
					</Field>
					<ErrorText>{error}</ErrorText>
					<SuccessText>{done}</SuccessText>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" disabled={pending || loading || bio === saved}>
							{pending ? <Spinner /> : null}
							{pending ? 'Saving…' : 'Save bio'}
						</Button>
						<EmbedCancel disabled={pending} />
					</div>
				</FieldGroup>
			</form>
		</SettingsCard>
	)
}

/* ---------- Two-factor sign-in ---------- */

interface TwoFactorStatus {
	method: 'none' | 'totp' | 'email'
	totpPending: boolean
	hasEmail: boolean
	hasPassword: boolean
}

/** The authenticator secret in groups of four, the way apps show it. */
export function groupSecret(secret: string): string {
	return secret.replace(/(.{4})/g, '$1 ').trim()
}

/**
 * Two-factor sign-in: a second step after the password, in the game and on this site. An
 * authenticator app (scan the QR code, or type the key, then confirm with a code) or a code
 * emailed at each sign-in. It guards the PASSWORD, which is why an account needs one first.
 */
export function TwoFactorSection() {
	const { hosts } = useConfig()
	const base = `${hosts.auth}/account/me/2fa`
	const [status, setStatus] = useState<TwoFactorStatus | null>(null)
	const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null)
	const [password, setPassword] = useState('')
	const [code, setCode] = useState('')
	const [loadError, setLoadError] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const embed = useEmbed()

	useEffect(() => {
		let live = true
		call<TwoFactorStatus>(base, { auth: true })
			.then((s) => live && setStatus(s))
			.catch((e) => live && setLoadError(messageOf(e)))
		return () => {
			live = false
		}
	}, [base])

	const clear = () => {
		setPassword('')
		setCode('')
	}

	const act = async (fn: () => Promise<string>) => {
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			const message = await fn()
			setDone(message)
			// a step that only reveals the next one (the authenticator's key) has nothing to report
			if (message) embed?.saved(message)
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	const passwordField = (
		<Field>
			<FieldLabel htmlFor="tfa-password">Password</FieldLabel>
			<Input
				id="tfa-password"
				type="password"
				value={password}
				autoComplete="current-password"
				onChange={(e) => setPassword(e.target.value)}
				required
			/>
		</Field>
	)
	const codeField = (label: string) => (
		<Field>
			<FieldLabel htmlFor="tfa-code">{label}</FieldLabel>
			<Input
				id="tfa-code"
				inputMode="numeric"
				pattern="[0-9 ]{6,7}"
				value={code}
				autoComplete="one-time-code"
				onChange={(e) => setCode(e.target.value)}
				required
			/>
		</Field>
	)
	const feedback = (
		<>
			<ErrorText>{error}</ErrorText>
			<SuccessText>{done}</SuccessText>
		</>
	)

	if (status === null) return loadError ? <ErrorText>{loadError}</ErrorText> : <Loading />

	if (!status.hasPassword) {
		return (
			<Callout title="Set a password first">
				Two-factor sign-in protects your password, and this account has none. Set one under
				Password.
			</Callout>
		)
	}

	if (status.method !== 'none') {
		return (
			<SettingsCard>
				<div className="grid gap-1">
					<h2 className="text-lg font-bold">Two-factor sign-in is on</h2>
					<p className="text-sm text-muted-foreground">
						{status.method === 'totp'
							? 'Signing in with your password also asks for a code from your authenticator app.'
							: 'Signing in with your password also asks for a code emailed to you.'}
					</p>
				</div>
				<form
					onSubmit={(e) => {
						e.preventDefault()
						void act(async () => {
							await call(`${base}/disable`, {
								auth: true,
								body: { form: { password, code: code.trim() } },
							})
							clear()
							setStatus({ ...status, method: 'none', totpPending: false })
							return 'Two-factor sign-in is off.'
						})
					}}
				>
					<FieldGroup className="gap-4">
						{passwordField}
						{status.method === 'totp' ? codeField('Current code from the app') : null}
						{feedback}
						<div className="flex flex-wrap gap-2">
							<Button type="submit" variant="outline" disabled={pending}>
								{pending ? <Spinner /> : null}
								{pending ? 'Turning off…' : 'Turn off two-factor'}
							</Button>
							<EmbedCancel disabled={pending} />
						</div>
					</FieldGroup>
				</form>
			</SettingsCard>
		)
	}

	if (setup !== null) {
		const qr = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(setup.uri, { border: 2 }))}`
		return (
			<SettingsCard>
				<div className="grid gap-1">
					<h2 className="text-lg font-bold">Set up your authenticator app</h2>
					<p className="text-sm text-muted-foreground">
						Scan this with your authenticator app (Google Authenticator, Authy, 1Password), or on
						this device <a href={setup.uri}>open it in the app</a>.
					</p>
				</div>
				<img
					src={qr}
					alt="QR code for your authenticator app"
					width={192}
					height={192}
					className="rounded-xl"
				/>
				<p className="text-sm text-muted-foreground">
					Can&apos;t scan? Enter this key:{' '}
					<code className="font-mono text-foreground">{groupSecret(setup.secret)}</code>
				</p>
				<form
					onSubmit={(e) => {
						e.preventDefault()
						void act(async () => {
							await call(`${base}/totp/confirm`, {
								auth: true,
								body: { form: { password, code: code.trim() } },
							})
							clear()
							setSetup(null)
							setStatus({ ...status, method: 'totp', totpPending: false })
							return 'Authenticator sign-in is on.'
						})
					}}
				>
					<FieldGroup className="gap-4">
						{codeField('Code from the app')}
						{passwordField}
						{feedback}
						<div className="flex flex-wrap gap-2">
							<Button type="submit" disabled={pending}>
								{pending ? <Spinner /> : null}
								{pending ? 'Confirming…' : 'Turn on'}
							</Button>
							<Button
								type="button"
								variant="ghost"
								onClick={() => {
									setSetup(null)
									clear()
								}}
							>
								Cancel
							</Button>
						</div>
					</FieldGroup>
				</form>
			</SettingsCard>
		)
	}

	return (
		<div className="grid max-w-2xl gap-6">
			<SettingsCard>
				<div className="grid gap-1">
					<h2 className="text-lg font-bold">Authenticator app</h2>
					<p className="text-sm text-muted-foreground">
						A six-digit code from an app on your phone each time you sign in.
					</p>
				</div>
				<div>
					<Button
						type="button"
						disabled={pending}
						onClick={() =>
							void act(async () => {
								setSetup(
									await call<{ secret: string; uri: string }>(`${base}/totp`, {
										method: 'POST',
										auth: true,
									})
								)
								clear()
								return ''
							})
						}
					>
						Use an authenticator app
					</Button>
				</div>
			</SettingsCard>
			<SettingsCard>
				<div className="grid gap-1">
					<h2 className="text-lg font-bold">Emailed codes</h2>
					<p className="text-sm text-muted-foreground">
						{status.hasEmail
							? 'A code sent to your email each time you sign in with your password.'
							: 'Add an email under Email first.'}
					</p>
				</div>
				{status.hasEmail ? (
					<form
						onSubmit={(e) => {
							e.preventDefault()
							void act(async () => {
								await call(`${base}/email`, { auth: true, body: { form: { password } } })
								clear()
								setStatus({ ...status, method: 'email' })
								return 'Emailed sign-in codes are on.'
							})
						}}
					>
						<FieldGroup className="gap-4">
							{passwordField}
							<div>
								<Button type="submit" variant="outline" disabled={pending}>
									Use emailed codes
								</Button>
							</div>
						</FieldGroup>
					</form>
				) : null}
			</SettingsCard>
			{feedback}
		</div>
	)
}

/* ---------- Delete account ---------- */

/**
 * The way out. The button MARKS the account (`/api/account/delete`) rather than deleting it, and
 * the section says so plainly: the account keeps working, and signing in again is what reverses
 * the request. The player types their username to confirm; a password would lock out the accounts
 * that sign in through Discord and have none.
 */
export function DeleteAccountSection() {
	const { account, updateAccount } = useSignedIn()
	const [confirmation, setConfirmation] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const confirmed = confirmation.trim().toLowerCase() === account.username.toLowerCase()

	if (account.isDeleted === true) {
		const at = typeof account.deletedAt === 'string' ? account.deletedAt : null
		return (
			<Callout variant="warning" title="This account is marked for deletion">
				{at ? `Marked on ${localDateTime(at)}. ` : ''}
				Nothing is removed yet and the account still works. Sign in again before it's deleted to
				keep it.
			</Callout>
		)
	}

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (!confirmed || pending) return
		setPending(true)
		setError(null)
		try {
			const marked = await call<{ deletedAt?: string }>('/api/account/delete', {
				auth: true,
				body: { json: {} },
			})
			updateAccount({ isDeleted: true, deletedAt: marked.deletedAt ?? null })
			setConfirmation('')
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<div className="grid max-w-2xl gap-6">
			<Callout variant="warning" title="You may not be able to get it back">
				A deleted account can&apos;t be recovered with Steam, Meta or Discord. Set an email or
				password first if you might change your mind.
			</Callout>
			<SettingsCard>
				<p className="text-sm text-muted-foreground">
					This marks your account for deletion. Rooms, photos and inventory aren't removed right
					away. Sign in again before they are to cancel.
				</p>
				<form onSubmit={(e) => void submit(e)}>
					<FieldGroup className="gap-4">
						<Field>
							<FieldLabel htmlFor="delete-confirm">
								Type your username (@{account.username}) to confirm
							</FieldLabel>
							<Input
								id="delete-confirm"
								value={confirmation}
								autoComplete="off"
								onChange={(e) => setConfirmation(e.target.value)}
								required
							/>
						</Field>
						<ErrorText>{error}</ErrorText>
						<div className="flex flex-wrap gap-2">
							<Button type="submit" variant="destructive" disabled={pending || !confirmed}>
								{pending ? <Spinner /> : null}
								{pending ? 'Marking…' : 'Delete account'}
							</Button>
							<EmbedCancel disabled={pending} />
						</div>
					</FieldGroup>
				</form>
			</SettingsCard>
		</div>
	)
}
