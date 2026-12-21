import { useState } from 'react'
import { toast } from 'sonner'

import { LabeledField } from '@/components/app/fields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from '@/components/ui/input-group'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { maintenanceMinutes, wholeNumber } from '@/lib/domain'
import { TOKEN_CAP } from '@/lib/format'
import { useAction } from '@/lib/hooks'
import { findPlayer } from '@/lib/names'

import { ConfirmButton, staffCall } from './common'
import { FormPanel, Page, PageHeader, Panel } from './kit'

/** `/messages`: messages to players in game now. */
export function BroadcastsPage() {
	return (
		<Page>
			<PageHeader title="Broadcasts" description="Messages to players in the game right now." />
			<div className="grid items-stretch gap-6 lg:grid-cols-2">
				<MaintenanceCard />
				<CoachMessageCard />
			</div>
		</Page>
	)
}

/** `/tokens`: token gifts to many players at once. */
export function TokenDropsPage() {
	return (
		<Page>
			<PageHeader
				title="Token drops"
				description="Gift tokens to everyone online, or to a Discord role."
			/>
			<div className="grid items-stretch gap-6 lg:grid-cols-2">
				<OnlineDropCard />
				<RoleDropCard />
				<SupporterBonusCard />
				<DiscordRoleSyncCard />
			</div>
		</Page>
	)
}

function MaintenanceCard() {
	const { hosts } = useConfig()
	const [minutes, setMinutes] = useState('5')
	const act = useAction(async () => {
		const n = maintenanceMinutes(minutes)
		const r = await call<{ delivered?: number }>(`${hosts.notify}/internal/broadcast`, {
			auth: true,
			body: { json: { notificationType: 25, data: { StartsInMinutes: n } } },
		})
		return `Notified ${(r.delivered ?? 0).toLocaleString()} connected client${r.delivered === 1 ? '' : 's'}.`
	})
	return (
		<FormPanel
			title="Server maintenance"
			description="Warns every connected client that maintenance is coming."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" disabled={act.pending}>
					{act.pending ? <Spinner /> : null}
					{act.pending ? 'Sending…' : 'Send maintenance notice'}
				</Button>
			}
		>
			<LabeledField label="Minutes until maintenance" htmlFor="mt-min" hint="0 means now.">
				<InputGroup className="max-w-56">
					<InputGroupInput
						id="mt-min"
						type="number"
						min={0}
						value={minutes}
						onChange={(e) => setMinutes(e.target.value)}
					/>
					<InputGroupAddon align="inline-end">
						<InputGroupText>minutes</InputGroupText>
					</InputGroupAddon>
				</InputGroup>
			</LabeledField>
		</FormPanel>
	)
}

function CoachMessageCard() {
	const { hosts } = useConfig()
	const [to, setTo] = useState('')
	const [text, setText] = useState('')
	const named = to.trim() !== ''
	const act = useAction(async () => {
		const messageContent = text.trim()
		if (!messageContent) throw new Error('Write a message.')
		if (!named) {
			const r = await call<{ sent?: number }>(`${hosts.notify}/internal/coach-message-all`, {
				auth: true,
				body: { json: { messageContent } },
			})
			return `Sent to ${(r.sent ?? 0).toLocaleString()} online player${r.sent === 1 ? '' : 's'}.`
		}
		const p = await findPlayer(hosts.accounts, to)
		const r = await call<{ delivered?: number; queued?: boolean }>(
			`${hosts.notify}/internal/coach-message`,
			{
				auth: true,
				body: { json: { playerId: p.accountId, messageContent } },
			}
		)
		return r.queued
			? `@${p.username} is offline; it will arrive when they next connect.`
			: `Delivered to @${p.username}.`
	})
	return (
		<FormPanel
			title="Coach message"
			description="Everyone gets it only if online now. One player gets it when they next connect."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" disabled={act.pending}>
					{act.pending ? <Spinner /> : null}
					{act.pending
						? 'Sending…'
						: named
							? `Send to ${to.trim().startsWith('@') ? to.trim() : `@${to.trim()}`}`
							: 'Send to everyone online'}
				</Button>
			}
		>
			<LabeledField
				label="Recipient (optional)"
				htmlFor="cm-to"
				hint="@username, or blank for everyone online."
			>
				<Input
					id="cm-to"
					placeholder="everyone online"
					value={to}
					onChange={(e) => setTo(e.target.value)}
				/>
			</LabeledField>
			<LabeledField label="Message" htmlFor="cm-text">
				<Textarea id="cm-text" required value={text} onChange={(e) => setText(e.target.value)} />
			</LabeledField>
		</FormPanel>
	)
}

function DropFields({
	message,
	setMessage,
	amount,
	setAmount,
	prefix,
}: {
	message: string
	setMessage: (v: string) => void
	amount: string
	setAmount: (v: string) => void
	prefix: string
}) {
	return (
		<>
			<LabeledField label="Gift box message" htmlFor={`${prefix}-msg`}>
				<Input
					id={`${prefix}-msg`}
					required
					maxLength={256}
					value={message}
					onChange={(e) => setMessage(e.target.value)}
				/>
			</LabeledField>
			<LabeledField label="Tokens per player" htmlFor={`${prefix}-amt`}>
				<InputGroup className="max-w-56">
					<InputGroupInput
						id={`${prefix}-amt`}
						type="number"
						required
						min={1}
						max={TOKEN_CAP}
						step={1}
						value={amount}
						onChange={(e) => setAmount(e.target.value)}
					/>
					<InputGroupAddon align="inline-end">
						<InputGroupText>tokens</InputGroupText>
					</InputGroupAddon>
				</InputGroup>
			</LabeledField>
		</>
	)
}

function dropInputs(amountText: string, message: string) {
	const amount = wholeNumber(amountText, 1, TOKEN_CAP)
	if (amount === null) throw new Error(`Enter a whole number of tokens from 1 to ${TOKEN_CAP}.`)
	if (!message.trim()) throw new Error('Write a gift box message.')
	return { amount, message: message.trim() }
}

function OnlineDropCard() {
	const [message, setMessage] = useState('')
	const [amount, setAmount] = useState('')
	const act = useAction(async () => {
		const body = dropInputs(amount, message)
		const r = await staffCall<{ paid: number[] }>('/online/gift-tokens', { json: body })
		return `Sent ${body.amount.toLocaleString()} tokens to ${r.paid.length.toLocaleString()} online player${r.paid.length === 1 ? '' : 's'}.`
	})
	return (
		<FormPanel
			title="Online drop"
			description="Pays everyone signed in when you click. Offline players get nothing."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" disabled={act.pending}>
					{act.pending ? <Spinner /> : null}
					{act.pending ? 'Sending…' : 'Drop tokens'}
				</Button>
			}
		>
			<DropFields
				prefix="od"
				message={message}
				setMessage={setMessage}
				amount={amount}
				setAmount={setAmount}
			/>
		</FormPanel>
	)
}

/** What one supporter gift run did (RecFlare's `POST /api/staff/discord-roles/supporter-gift`). */
interface RoleGiftSummary {
	skipped: boolean
	roles: number
	links: number
	granted: number
	tokens: number
	failed: number
}

/** What one Discord role sweep did (RecFlare's `POST /api/staff/discord-roles/sync`). */
interface SweepSummary {
	skipped: boolean
	refreshed: number
	changed: number
	gone: number
	failed: number
	halted: string | null
}

const count = (n: number, one: string, many = `${one}s`) =>
	`${n.toLocaleString()} ${n === 1 ? one : many}`

/**
 * The scheduled supporter reward, paid again now: everyone whose linked Discord holds a rewarded
 * role gets their role's tokens, with the server's amounts and message. It pays every time.
 */
function SupporterBonusCard() {
	const [result, setResult] = useState<string | null>(null)
	return (
		<Panel
			title="Supporter bonus"
			description="Pays the supporter reward again now, online or not. It stacks on the scheduled run."
		>
			<div className="grid gap-2">
				<div>
					<ConfirmButton
						label="Pay supporters now"
						size="default"
						title="Pay every supporter again?"
						description="Everyone with a rewarded Discord role gets their tokens again, on top of the scheduled reward. This can't be undone."
						confirmLabel="Pay supporters"
						confirmVariant="default"
						pendingLabel="Sending…"
						onConfirm={async () => {
							setResult(null)
							const r = await staffCall<RoleGiftSummary>('/discord-roles/supporter-gift', {
								method: 'POST',
							})
							if (r.skipped)
								throw new Error('The supporter reward is off: no Discord role is mapped to tokens.')
							const parts = [
								`Sent ${count(r.granted, 'gift box', 'gift boxes')} for ${r.tokens.toLocaleString()} tokens`,
								`${count(r.roles, 'rewarded role')} over ${count(r.links, 'linked Discord')}`,
							]
							if (r.failed > 0) parts.push(`${r.failed} failed`)
							const text = `${parts.join(', ')}.`
							setResult(text)
							toast.success(text)
						}}
					/>
				</div>
				{result ? <p className="text-sm text-muted-foreground">{result}</p> : null}
			</div>
		</Panel>
	)
}

/** The daily Discord role sweep, run now, with what it did or why it stopped. */
function DiscordRoleSyncCard() {
	const act = useAction(async () => {
		const r = await staffCall<SweepSummary>('/discord-roles/sync', { method: 'POST' })
		if (r.skipped) throw new Error('The sweep is off: no Discord server or bot token is set up.')
		if (r.halted !== null)
			throw new Error(
				`The sweep stopped: ${r.halted}. ${count(r.refreshed, 'link')} refreshed first.`
			)
		const parts = [
			`Refreshed ${count(r.refreshed, 'link')}`,
			`${r.changed} changed`,
			`${r.gone} left the server`,
		]
		if (r.failed > 0) parts.push(`${r.failed} skipped for an error`)
		return `${parts.join(', ')}.`
	})
	return (
		<FormPanel
			title="Refresh Discord roles"
			description="Re-reads every linked member's Discord roles. Also runs daily. Run before a role drop."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" variant="outline" disabled={act.pending}>
					{act.pending ? <Spinner /> : null}
					{act.pending ? 'Refreshing…' : 'Refresh roles now'}
				</Button>
			}
		>
			{null}
		</FormPanel>
	)
}

function RoleDropCard() {
	const [role, setRole] = useState('')
	const [message, setMessage] = useState('')
	const [amount, setAmount] = useState('')
	const act = useAction(async () => {
		if (!/^\d+$/.test(role.trim())) throw new Error('A Discord role id is digits only.')
		const body = dropInputs(amount, message)
		const r = await staffCall<{ paid: number[] }>(
			`/discord-roles/${encodeURIComponent(role.trim())}/gift-tokens`,
			{ json: body }
		)
		return `Sent ${body.amount.toLocaleString()} tokens to ${r.paid.length.toLocaleString()} player${r.paid.length === 1 ? '' : 's'}.`
	})
	return (
		<FormPanel
			title="Discord role drop"
			description="Offline players get the box when they next sign in. Only players with a linked Discord count."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" disabled={act.pending}>
					{act.pending ? <Spinner /> : null}
					{act.pending ? 'Sending…' : 'Drop tokens'}
				</Button>
			}
		>
			<LabeledField
				label="Discord role id"
				htmlFor="rd-role"
				hint="The number from Discord's Copy Role ID, not the role name."
			>
				<Input
					id="rd-role"
					inputMode="numeric"
					pattern="\d+"
					required
					value={role}
					onChange={(e) => setRole(e.target.value)}
				/>
			</LabeledField>
			<DropFields
				prefix="rd"
				message={message}
				setMessage={setMessage}
				amount={amount}
				setAmount={setAmount}
			/>
		</FormPanel>
	)
}
