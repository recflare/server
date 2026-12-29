import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { ErrorText, SuccessText } from '@/components/app/feedback'
import { LabeledField } from '@/components/app/fields'
import { Button } from '@/components/ui/button'
import { FieldSeparator } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import { Spinner } from '@/components/ui/spinner'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { wholeNumber } from '@/lib/domain'
import { TOKEN_CAP } from '@/lib/format'
import { useAction } from '@/lib/hooks'

import { ConfirmButton, staffCall } from './common'
import { ActionField, FormPanel, Panel } from './kit'

import type { PlayerSummary } from '@/lib/names'

/** Cards on the player page: names, the password and gifts. */

/**
 * Rename without spending their username changes, through the game's own routes addressed
 * by id (`{accounts}` `PUT /account/:id/username` and `/displayname`, staff only and audited
 * there), as RecFlare's admin page does.
 */
export function NamesCard({
	playerId,
	person,
	onRenamed,
}: {
	playerId: number
	person: Pick<PlayerSummary, 'username' | 'displayName'>
	onRenamed: () => void
}) {
	const { hosts } = useConfig()
	const [username, setUsername] = useState(person.username)
	const [displayName, setDisplayName] = useState(person.displayName ?? '')
	useEffect(() => {
		setUsername(person.username)
		setDisplayName(person.displayName ?? '')
	}, [person.username, person.displayName])
	const newUsername = username.trim().replace(/^@/, '')
	const newDisplayName = displayName.trim()
	const usernameChanged = newUsername !== person.username
	const displayChanged = newDisplayName !== (person.displayName ?? '')
	const act = useAction(async () => {
		let saved = person.username
		if (usernameChanged) {
			// a refusal is a 200 with the sentence in `error`
			const r = await call<{ error?: unknown; value?: { username?: unknown } }>(
				`${hosts.accounts}/account/${playerId}/username`,
				{ method: 'PUT', auth: true, body: { form: { username: newUsername } } }
			)
			if (typeof r.error === 'string' && r.error) throw new Error(r.error)
			saved = typeof r.value?.username === 'string' ? r.value.username : newUsername
		}
		if (displayChanged) {
			await call(`${hosts.accounts}/account/${playerId}/displayname`, {
				method: 'PUT',
				auth: true,
				body: { form: { displayName: newDisplayName } },
				emptyBadRequest:
					"That display name can't be used. Use up to 15 letters, numbers, spaces and .,'!?_&()#@:+- and no profanity.",
			})
		}
		toast.success(usernameChanged ? `Renamed to @${saved}.` : 'Display name saved.')
		onRenamed()
	})
	return (
		<FormPanel
			title="Names"
			description="Renames without using up their username changes. They sign in with the new username."
			onSubmit={() => {
				if (usernameChanged || displayChanged) void act.run()
			}}
			error={act.error}
			submit={
				<Button
					type="submit"
					disabled={
						!(usernameChanged || displayChanged) || act.pending || !newUsername || !newDisplayName
					}
				>
					{act.pending ? <Spinner /> : null}
					{act.pending ? 'Saving…' : 'Save names'}
				</Button>
			}
		>
			<LabeledField label="Username" htmlFor="n-user">
				<InputGroup>
					<InputGroupAddon>@</InputGroupAddon>
					<InputGroupInput
						id="n-user"
						required
						maxLength={50}
						value={username}
						onChange={(e) => setUsername(e.target.value)}
					/>
				</InputGroup>
			</LabeledField>
			<LabeledField label="Display name" htmlFor="n-display" hint="Up to 15 characters.">
				<Input
					id="n-display"
					required
					maxLength={15}
					value={displayName}
					onChange={(e) => setDisplayName(e.target.value)}
				/>
			</LabeledField>
		</FormPanel>
	)
}

/** *Clear password*, behind a confirm. */
export function ClearPasswordButton({
	playerId,
	onDone,
}: {
	playerId: number
	onDone?: () => void
}) {
	return (
		<ConfirmButton
			label="Clear password"
			variant="outline"
			title="Clear their password?"
			description="Their password stops working now. Only do this once they've proved the account is theirs. They set a new one in game."
			confirmLabel="Clear password"
			pendingLabel="Clearing…"
			onConfirm={async () => {
				const r = await staffCall<{ hadPassword: boolean }>(`/players/${playerId}/clear-password`, {
					method: 'POST',
				})
				toast.success(
					r.hadPassword ? 'Password cleared.' : 'They had no password. Nothing changed.'
				)
				onDone?.()
			}}
		/>
	)
}

/* ---------- Gifts tab ---------- */

function giftResult(amount: number, balance: number) {
	const head =
		amount > 0
			? `Sent ${amount.toLocaleString()} tokens.`
			: amount < 0
				? `Took ${(-amount).toLocaleString()} tokens back.`
				: 'Sent an empty box.'
	return `${head} New balance: ${balance.toLocaleString()}.`
}

export function PlayerGiftsTab({
	playerId,
	username,
	onDone,
}: {
	playerId: number
	username: string
	/** after a gift went out (balances and level change) */
	onDone?: () => void
}) {
	const base = `/players/${playerId}`
	const [message, setMessage] = useState('')
	const [tokens, setTokens] = useState('')
	const [xp, setXp] = useState('')
	const [itemId, setItemId] = useState('')
	const msg = () => message.trim()

	const tokenGift = useAction(async () => {
		const amount = wholeNumber(tokens, -TOKEN_CAP, TOKEN_CAP)
		if (amount === null)
			throw new Error(`Enter a whole number between −${TOKEN_CAP} and ${TOKEN_CAP}.`)
		const r = await staffCall<{ balance: number }>(`${base}/gift-tokens`, {
			json: { amount, message: msg() },
		})
		onDone?.()
		return giftResult(amount, r.balance)
	})
	const xpGift = useAction(async () => {
		const amount = wholeNumber(xp, 1, TOKEN_CAP)
		if (amount === null) throw new Error('Enter a whole number of XP, 1 or more.')
		const r = await staffCall<{ level: number; levelsGained: number }>(`${base}/gift-xp`, {
			json: { amount, message: msg() },
		})
		onDone?.()
		return `Sent ${amount.toLocaleString()} XP. ${r.levelsGained ? `They gained ${r.levelsGained} level${r.levelsGained === 1 ? '' : 's'} and` : 'They'} are level ${r.level}.`
	})
	const itemGift = useAction(async () => {
		const r = await staffCall<{ kind: string; name: string; prefabName?: string; owned?: number }>(
			`${base}/gift-item`,
			{
				json: { itemId: itemId.trim(), message: msg() },
			}
		)
		if (r.kind === 'skin')
			return `Sent the skin ${r.name}${r.prefabName ? ` (${r.prefabName})` : ''}.`
		if (r.kind === 'consumable') return `Sent one ${r.name}; they now own ${r.owned ?? '?'}.`
		return `Sent ${r.name}.`
	})

	return (
		<Panel
			title="Gifts"
			description={`Each gift arrives in @${username}'s gift box. Every action is on the audit log.`}
			contentClassName="grid gap-6"
		>
			<LabeledField
				label="Gift box message (optional)"
				htmlFor="g-msg"
				hint="Used by all three gifts. Blank uses the default message."
			>
				<Input
					id="g-msg"
					maxLength={256}
					value={message}
					onChange={(e) => setMessage(e.target.value)}
				/>
			</LabeledField>
			<FieldSeparator />
			<div className="grid gap-6 md:grid-cols-2">
				<GiftRow
					id="g-tokens"
					label="Gift tokens"
					hint="Negative takes tokens back, and can leave them with a negative balance. It still sends a box."
					value={tokens}
					onChange={setTokens}
					type="number"
					min={-TOKEN_CAP}
					max={TOKEN_CAP}
					action={tokenGift}
					button="Send tokens"
				/>
				<GiftRow
					id="g-xp"
					label="Gift XP"
					hint="Levels gained this way pay no level-up rewards."
					value={xp}
					onChange={setXp}
					type="number"
					min={1}
					action={xpGift}
					button="Send XP"
				/>
			</div>
			<GiftRow
				id="g-item"
				label="Gift item"
				hint="A custom item id, skin modification id, consumable item desc or store id. Sent as a free gift box. The creator isn't paid."
				value={itemId}
				onChange={setItemId}
				action={itemGift}
				button="Send item"
				mono
			/>
		</Panel>
	)
}

function GiftRow({
	id,
	label,
	hint,
	value,
	onChange,
	action,
	button,
	type = 'text',
	min,
	max,
	mono,
	disabled,
}: {
	id: string
	label: string
	hint: string
	value: string
	onChange: (v: string) => void
	action: {
		run: () => Promise<unknown>
		pending: boolean
		error: string | null
		result: string | undefined
	}
	button: string
	type?: string
	min?: number
	max?: number
	mono?: boolean
	/** Holds the send button back. */
	disabled?: boolean
}) {
	return (
		<form
			className="grid content-start gap-2"
			onSubmit={(e) => {
				e.preventDefault()
				void action.run()
			}}
		>
			<ActionField
				label={label}
				htmlFor={id}
				hint={hint}
				input={
					<Input
						id={id}
						type={type}
						step={type === 'number' ? 1 : undefined}
						min={min}
						max={max}
						required
						className={mono ? 'font-mono' : undefined}
						value={value}
						onChange={(e) => onChange(e.target.value)}
					/>
				}
				button={
					<Button type="submit" variant="outline" disabled={action.pending || disabled}>
						{action.pending ? <Spinner /> : null}
						{action.pending ? 'Sending…' : button}
					</Button>
				}
			/>
			<ErrorText>{action.error}</ErrorText>
			<SuccessText>{action.result}</SuccessText>
		</form>
	)
}
