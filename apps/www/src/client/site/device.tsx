import { useEffect, useState } from 'react'

import { Callout, ErrorText, Loading, SuccessText } from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { navigate, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'

import { AuthLayout } from './login'

import type { FormEvent } from 'react'

/** RecFlare Studio device sign-in. */
export function DevicePage() {
	const { session } = useSession()
	const { search } = useLocation()
	useEffect(() => {
		if (session.status === 'signedOut') {
			navigate(`/login?next=${encodeURIComponent(`/device${search}`)}`, { replace: true })
		}
	}, [session.status, search])
	if (session.status !== 'signedIn') return <Loading />
	return <DeviceForm username={session.account.username} />
}

function DeviceForm({ username }: { username: string }) {
	const { hosts } = useConfig()
	const { query } = useLocation()
	const [code, setCode] = useState(query.get('user_code') ?? '')
	const [pending, setPending] = useState<'approve' | 'deny' | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)

	const send = async (action: 'approve' | 'deny') => {
		if (pending || done) return
		setPending(action)
		setError(null)
		try {
			await call(`${hosts.auth}/connect/device/${action}`, {
				auth: true,
				body: { form: { user_code: code.trim() } },
			})
			setDone(
				action === 'approve'
					? 'RecFlare Studio is signed in. You can close this tab.'
					: 'RecFlare Studio was not signed in. You can close this tab.'
			)
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(null)
		}
	}

	return (
		<AuthLayout>
			<header className="grid gap-2">
				<h1 className="text-4xl leading-none font-extrabold tracking-tighter sm:text-5xl">
					Sign in to Studio
				</h1>
				<p className="text-muted-foreground">
					RecFlare Studio asked to use your account{' '}
					<strong className="text-foreground">@{username}</strong>.
				</p>
			</header>
			<Callout variant="warning" title="Only approve your own sign-in">
				Only approve this if YOU just started signing in on the RecFlare launcher or Studio. Never
				approve a code someone sent you.
			</Callout>
			<Card>
				<CardContent>
					<form
						onSubmit={(e: FormEvent) => {
							e.preventDefault()
							void send('approve')
						}}
					>
						<FieldGroup className="gap-4">
							<Field>
								<FieldLabel htmlFor="device-code">Code</FieldLabel>
								<Input
									id="device-code"
									required
									className="h-14 text-center font-mono text-2xl tracking-widest uppercase md:text-2xl"
									value={code}
									onChange={(e) => setCode(e.target.value)}
									disabled={!!done}
								/>
								<FieldDescription>
									Check the code matches the one the editor shows.
								</FieldDescription>
							</Field>
							<ErrorText>{error}</ErrorText>
							<SuccessText>{done}</SuccessText>
							<div className="flex flex-wrap gap-2">
								<Button type="submit" disabled={!!pending || !!done || !code.trim()}>
									{pending === 'approve' ? <Spinner /> : null}
									{pending === 'approve' ? 'Allowing…' : 'Allow'}
								</Button>
								<Button
									type="button"
									variant="outline"
									disabled={!!pending || !!done || !code.trim()}
									onClick={() => void send('deny')}
								>
									{pending === 'deny' ? <Spinner /> : null}
									{pending === 'deny' ? 'Refusing…' : "Don't allow"}
								</Button>
							</div>
						</FieldGroup>
					</form>
				</CardContent>
			</Card>
		</AuthLayout>
	)
}
