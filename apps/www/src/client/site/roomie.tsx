import { useEffect, useState } from 'react'

import { ErrorText, Loading, SuccessText } from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { localDateTime } from '@/lib/format'

import type { FormEvent } from 'react'

/**
 * Roomie AI (the dashboard's Roomie section, ported from the previous client): whether the player wants
 * Roomie in game at all, and the OpenAI API key their Roomie's voice conversation runs on.
 *
 * The key is WRITE-ONLY. Nothing on the server hands a saved key back, so the field is never
 * filled: this section can save a new key or remove it, and say whether one is on file. `ai`
 * checks a key with OpenAI before saving it, so a mistyped or revoked one is refused here rather
 * than failing in game.
 */

/** `ai`'s `GET/PUT/DELETE /roomieai/key` answer. Never the key itself. */
interface RoomieKeyStatus {
	available: boolean
	configured: boolean
	updatedAt: string | null
}

export function RoomieSection() {
	return (
		<div className="grid max-w-2xl gap-6">
			<EnabledCard />
			<KeyCard />
		</div>
	)
}

/**
 * Whether the player wants Roomie at all (`/api/account/roomie`, off until they turn it on). Off
 * means no Roomie in the game, companion mode included, whatever key is saved. The game reads it
 * at sign-in, so a change shows the next time they sign in.
 */
function EnabledCard() {
	const [enabled, setEnabled] = useState<boolean | null>(null)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)

	useEffect(() => {
		let live = true
		call<{ enabled: boolean }>('/api/account/roomie', { auth: true })
			.then((got) => live && setEnabled(got.enabled === true))
			.catch((err) => live && setError(messageOf(err)))
		return () => {
			live = false
		}
	}, [])

	const change = async (next: boolean) => {
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			const got = await call<{ enabled: boolean }>('/api/account/roomie', {
				method: 'PUT',
				auth: true,
				body: { json: { enabled: next } },
			})
			setEnabled(got.enabled === true)
			setDone(
				got.enabled
					? "Roomie is on. It's back the next time you sign in to the game."
					: "Roomie is off. It's gone the next time you sign in to the game."
			)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<Card>
			<CardContent className="grid gap-3">
				{enabled === null && !error ? (
					<Loading />
				) : (
					<div className="flex items-center justify-between gap-6">
						<div className="grid gap-1">
							<label htmlFor="roomie-enabled" className="font-medium">
								Roomie in game
							</label>
							<p className="text-sm text-muted-foreground">
								Roomie stays off until you turn it on here.
							</p>
						</div>
						<Switch
							id="roomie-enabled"
							checked={enabled === true}
							disabled={pending || enabled === null}
							onCheckedChange={(v) => void change(v)}
						/>
					</div>
				)}
				<ErrorText>{error}</ErrorText>
				<SuccessText>{done}</SuccessText>
			</CardContent>
		</Card>
	)
}

function KeyCard() {
	const { hosts } = useConfig()
	const url = `${hosts.ai}/roomieai/key`
	const [status, setStatus] = useState<RoomieKeyStatus | null>(null)
	const [apiKey, setApiKey] = useState('')
	const [pending, setPending] = useState<'save' | 'remove' | null>(null)
	const [loadError, setLoadError] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)

	useEffect(() => {
		if (!hosts.ai) return
		let live = true
		call<RoomieKeyStatus>(url, { auth: true })
			.then((s) => live && setStatus(s))
			.catch((err) => live && setLoadError(messageOf(err)))
		return () => {
			live = false
		}
	}, [hosts.ai, url])

	const run = async (kind: 'save' | 'remove') => {
		if (pending) return
		setPending(kind)
		setError(null)
		setDone(null)
		try {
			if (kind === 'save') {
				setStatus(
					await call<RoomieKeyStatus>(url, {
						method: 'PUT',
						auth: true,
						body: { json: { apiKey: apiKey.trim() } },
					})
				)
				setApiKey('')
				setDone('Key saved. Pull Roomie out in game to talk.')
			} else {
				setStatus(await call<RoomieKeyStatus>(url, { method: 'DELETE', auth: true }))
				setDone("Key removed. Revoke it on OpenAI's dashboard too if you think it leaked.")
			}
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(null)
		}
	}

	const submit = (e: FormEvent) => {
		e.preventDefault()
		if (apiKey.trim() !== '') void run('save')
	}

	let body
	if (!hosts.ai || (status && !status.available)) {
		body = (
			<p className="text-sm text-muted-foreground">Roomie AI isn&apos;t available right now.</p>
		)
	} else if (status === null) {
		body = loadError ? <ErrorText>{loadError}</ErrorText> : <Loading />
	} else {
		body = (
			<form onSubmit={submit}>
				<FieldGroup className="gap-4">
					<Field>
						<FieldLabel htmlFor="roomie-key">
							{status.configured ? 'Replace with a new OpenAI API key' : 'OpenAI API key'}
						</FieldLabel>
						<Input
							id="roomie-key"
							type="password"
							value={apiKey}
							placeholder="sk-…"
							autoComplete="off"
							spellCheck={false}
							onChange={(e) => setApiKey(e.target.value)}
							required
						/>
						<FieldDescription className="text-xs">
							{status.configured && status.updatedAt
								? `A key is saved (since ${localDateTime(status.updatedAt)}). It can't be shown again. Save a new one to replace it.`
								: 'No key saved. Roomie runs in companion mode, without AI conversation.'}
						</FieldDescription>
					</Field>
					<ErrorText>{error}</ErrorText>
					<SuccessText>{done}</SuccessText>
					<div className="flex flex-wrap items-center gap-2">
						<Button type="submit" disabled={pending !== null}>
							{pending === 'save' ? <Spinner /> : null}
							{pending === 'save' ? 'Checking with OpenAI…' : 'Save key'}
						</Button>
						{status.configured ? (
							<Button
								type="button"
								variant="ghost"
								className="text-destructive hover:text-destructive"
								disabled={pending !== null}
								onClick={() => void run('remove')}
							>
								{pending === 'remove' ? <Spinner /> : null}
								Remove key
							</Button>
						) : null}
					</div>
				</FieldGroup>
			</form>
		)
	}

	return (
		<Card>
			<CardContent className="grid gap-4">
				<div className="grid gap-1">
					<h2 className="text-lg font-bold">Give Roomie a voice</h2>
					<p className="text-sm text-muted-foreground">
						Save your own OpenAI API key and Roomie talks back in game. Usage is billed to your
						OpenAI account, so use a project key limited to the Realtime API, with a monthly spend
						limit. Saved keys are encrypted and can't be read back, by you or by staff.
					</p>
				</div>
				{body}
			</CardContent>
		</Card>
	)
}
