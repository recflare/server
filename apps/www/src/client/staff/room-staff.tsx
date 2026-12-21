/**
 * The room page's developer actions: gift tokens or a consumable to everyone in it, and delete it.
 */
import { Trash2 } from 'lucide-react'
import { useState } from 'react'

import { LabeledField } from '@/components/app/fields'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
	InputGroupText,
} from '@/components/ui/input-group'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { wholeNumber } from '@/lib/domain'
import { plural, roomName, TOKEN_CAP } from '@/lib/format'
import { useAction } from '@/lib/hooks'

import { ConfirmButton, staffCall } from './common'
import { FormPanel, SettingRow, SettingsList } from './kit'

/** The room page's *Danger zone*: delete the room for everyone. */
export function DeleteRoomRow({
	roomId,
	name,
	onDeleted,
}: {
	roomId: number
	name: string
	onDeleted: () => void
}) {
	const { hosts } = useConfig()
	return (
		<SettingsList className="border-destructive/30">
			<SettingRow
				title="Delete room"
				description="Removes the room, its subrooms, saves and picture. Photos taken in it stay."
				actions={
					<ConfirmButton
						label={
							<>
								<Trash2 /> Delete room…
							</>
						}
						variant="destructive"
						title={`Delete ${roomName(name)}?`}
						description="This can't be undone. The room, subrooms, saves and picture are removed for everyone."
						confirmLabel="Delete room"
						pendingLabel="Deleting…"
						onConfirm={async () => {
							const res = await call<{ Success?: unknown; Error?: unknown }>(
								`${hosts.rooms}/rooms/${roomId}`,
								{ method: 'DELETE', auth: true }
							)
							if (res.Success !== true)
								throw new Error(
									typeof res.Error === 'string' && res.Error
										? res.Error
										: 'The room was not deleted.'
								)
							onDeleted()
						}}
					/>
				}
			/>
		</SettingsList>
	)
}

export function RoomGiftCard({ roomId, name }: { roomId: number; name: string }) {
	const [amount, setAmount] = useState('')
	const [message, setMessage] = useState('')
	const act = useAction(async () => {
		const n = wholeNumber(amount, -TOKEN_CAP, TOKEN_CAP)
		if (n === null) throw new Error(`Enter a whole number between −${TOKEN_CAP} and ${TOKEN_CAP}.`)
		const r = await staffCall<{ paid: number[]; skipped: number[] }>(
			`/rooms/${roomId}/gift-tokens`,
			{
				json: { amount: n, message: message.trim() },
			}
		)
		const skipped = r.skipped?.length ?? 0
		return `Sent ${n.toLocaleString()} tokens to ${plural(r.paid.length, 'player')} in ${roomName(name)}.${skipped ? ` ${skipped} couldn't spare it and ${skipped === 1 ? 'was' : 'were'} skipped.` : ''}`
	})
	return (
		<FormPanel
			title="Gift tokens to everyone here"
			description="Everyone in the room now, in every instance."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" disabled={act.pending}>
					{act.pending ? 'Sending…' : 'Send'}
				</Button>
			}
		>
			<LabeledField label="Tokens" htmlFor="rg-amt" hint="Negative takes tokens back.">
				<InputGroup className="max-w-56">
					<InputGroupInput
						id="rg-amt"
						type="number"
						step={1}
						min={-TOKEN_CAP}
						max={TOKEN_CAP}
						required
						value={amount}
						onChange={(e) => setAmount(e.target.value)}
					/>
					<InputGroupAddon align="inline-end">
						<InputGroupText>tokens</InputGroupText>
					</InputGroupAddon>
				</InputGroup>
			</LabeledField>
			<LabeledField label="Message (optional)" htmlFor="rg-msg">
				<Input
					id="rg-msg"
					maxLength={256}
					value={message}
					onChange={(e) => setMessage(e.target.value)}
				/>
			</LabeledField>
		</FormPanel>
	)
}

/**
 * One of a consumable, as a gift box, to everyone in the room right now
 * (`POST /api/staff/rooms/:roomId/gift-consumable` `{itemId, message}` → `{name, paid}`).
 */
export function RoomConsumableCard({ roomId, name }: { roomId: number; name: string }) {
	const [itemId, setItemId] = useState('')
	const [message, setMessage] = useState('')
	const act = useAction(async () => {
		const id = itemId.trim()
		if (!id) throw new Error('Enter a consumable id.')
		const r = await staffCall<{ name: string; paid: number[] }>(
			`/rooms/${roomId}/gift-consumable`,
			{ json: { itemId: id, message: message.trim() } }
		)
		setItemId('')
		return `Sent one “${r.name}” to ${plural(r.paid.length, 'player')} in ${roomName(name)}.`
	})
	return (
		<FormPanel
			title="Gift a consumable to everyone here"
			description="Sends one gift box each to everyone in the room now. Send again for more."
			onSubmit={() => void act.run()}
			error={act.error}
			result={act.result}
			submit={
				<Button type="submit" disabled={act.pending}>
					{act.pending ? 'Sending…' : 'Send'}
				</Button>
			}
		>
			<LabeledField
				label="Consumable"
				htmlFor="rc-item"
				hint="The consumable's item desc or store id."
			>
				<Input
					id="rc-item"
					className="max-w-80"
					required
					spellCheck={false}
					autoComplete="off"
					value={itemId}
					onChange={(e) => setItemId(e.target.value)}
				/>
			</LabeledField>
			<LabeledField label="Message (optional)" htmlFor="rc-msg">
				<Input
					id="rc-msg"
					maxLength={256}
					placeholder="A gift from the staff!"
					value={message}
					onChange={(e) => setMessage(e.target.value)}
				/>
			</LabeledField>
		</FormPanel>
	)
}
