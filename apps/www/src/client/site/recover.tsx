/**
 * The sign-in side doors ported from the previous client: password recovery by an emailed code
 * (`/reset-password`), the page an email-change code's link opens (`/confirm-email`), and the page
 * Discord sends a sign-in back to (`/login/discord`).
 */
import { BadgeCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Callout, ErrorText, Loading, SuccessText } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { safeNext, unavailable } from '@/lib/domain'
import { Link, navigate, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'

import { AuthLayout } from './login'

import type { FormEvent } from 'react'
import type { Account } from '@/lib/session'

const TITLE = 'text-4xl leading-none font-extrabold tracking-tighter'
const QUIET_LINK =
	'font-medium text-foreground underline-offset-4 outline-none hover:underline focus-visible:underline'

/** A six-digit emailed code. Spaces are allowed while typing and dropped when it is sent. */
export function CodeField({
	id,
	value,
	onChange,
	hint,
}: {
	id: string
	value: string
	onChange: (v: string) => void
	hint?: string
}) {
	return (
		<Field>
			<FieldLabel htmlFor={id}>Code</FieldLabel>
			<Input
				id={id}
				className="h-11 tracking-widest"
				inputMode="numeric"
				pattern="[0-9 ]{6,7}"
				autoComplete="one-time-code"
				required
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
			{hint ? <FieldDescription className="text-xs">{hint}</FieldDescription> : null}
		</Field>
	)
}

export const cleanCode = (code: string) => code.replace(/\s+/g, '')

// ---------------------------------------------------------------------------------------------
// /reset-password

/**
 * Password recovery, both halves. With no code in the address it asks for the account's email and
 * has `auth` send the code; with one (the email's link carries the address and the code) it asks
 * for the new password and posts the three together.
 *
 * A code is spent by ONE attempt, right or wrong, so a refusal points back at asking for a new
 * email instead of inviting another guess.
 */
export function RecoverPasswordPage() {
	const { hosts } = useConfig()
	const { query } = useLocation()
	const [email, setEmail] = useState(() => query.get('email') ?? '')
	const [code, setCode] = useState(() => query.get('code') ?? '')
	const [haveCode, setHaveCode] = useState(() => query.get('code') !== null)
	const [newPassword, setNewPassword] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [sent, setSent] = useState(false)
	const [changed, setChanged] = useState(false)

	const request = async (e: FormEvent) => {
		e.preventDefault()
		if (pending) return
		setPending(true)
		setError(null)
		try {
			// The route the game posts too: a refusal is a 200 with `Success: false`.
			const r = await call<{ Success?: boolean; Error?: string | null }>(
				`${hosts.auth}/account/recoverpassword`,
				{ body: { form: { email: email.trim() } } }
			)
			if (r.Success !== true) throw new Error(r.Error || "The recovery email couldn't be sent.")
			setSent(true)
			setHaveCode(true)
			setCode('')
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	const finish = async (e: FormEvent) => {
		e.preventDefault()
		if (pending) return
		setPending(true)
		setError(null)
		try {
			await call(`${hosts.auth}/account/resetpassword`, {
				body: { form: { email: email.trim(), code: cleanCode(code), newPassword } },
				emptyBadRequest:
					"That code didn't work. A code works once, for 30 minutes. Ask for a new email and try again.",
			})
			setChanged(true)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	if (changed) {
		return (
			<AuthLayout>
				<h1 className={TITLE}>Password changed</h1>
				<Callout
					title={
						<span className="flex items-center gap-2">
							<BadgeCheck className="size-4 text-success" /> Your new password is set
						</span>
					}
				>
					<p>Sign in with it here or in the game.</p>
					<div className="mt-3">
						<ButtonLink href="/login">Go to sign in</ButtonLink>
					</div>
				</Callout>
			</AuthLayout>
		)
	}

	const emailField = (
		<Field>
			<FieldLabel htmlFor="recover-email">Email address</FieldLabel>
			<Input
				id="recover-email"
				className="h-11"
				type="email"
				autoComplete="email"
				required
				value={email}
				onChange={(e) => setEmail(e.target.value)}
			/>
		</Field>
	)

	if (!haveCode) {
		return (
			<AuthLayout>
				<header className="grid gap-2">
					<h1 className={TITLE}>Reset your password</h1>
					<p className="text-muted-foreground">
						Enter your account's email. We'll send a six-digit code if it matches.
					</p>
				</header>
				<form onSubmit={request}>
					<FieldGroup className="gap-5">
						{emailField}
						<ErrorText>{error}</ErrorText>
						<Button type="submit" size="lg" className="w-full" disabled={pending}>
							{pending ? <Spinner /> : null}
							{pending ? 'Sending…' : 'Email me a code'}
						</Button>
						<p className="text-center text-sm text-muted-foreground">
							Already have a code?{' '}
							<button
								type="button"
								className={QUIET_LINK}
								onClick={() => {
									setError(null)
									setHaveCode(true)
								}}
							>
								Enter it
							</button>
						</p>
						<p className="text-center text-sm text-muted-foreground">
							No email on your account?{' '}
							<Link href="/help/forgot-password" className={QUIET_LINK}>
								Staff can help
							</Link>
						</p>
					</FieldGroup>
				</form>
			</AuthLayout>
		)
	}

	return (
		<AuthLayout>
			<header className="grid gap-2">
				<h1 className={TITLE}>Choose a new password</h1>
				<p className="text-muted-foreground">Enter the code from the email and a new password.</p>
			</header>
			{sent ? (
				<SuccessText>
					If that address is on an account, an email is on its way. Check spam too.
				</SuccessText>
			) : null}
			<form onSubmit={finish}>
				<FieldGroup className="gap-5">
					{emailField}
					<CodeField
						id="recover-code"
						value={code}
						onChange={setCode}
						hint="It works once, for 30 minutes."
					/>
					<Field>
						<FieldLabel htmlFor="recover-password">New password</FieldLabel>
						<Input
							id="recover-password"
							className="h-11"
							type="password"
							autoComplete="new-password"
							required
							value={newPassword}
							onChange={(e) => setNewPassword(e.target.value)}
						/>
					</Field>
					<ErrorText>{error}</ErrorText>
					<Button type="submit" size="lg" className="w-full" disabled={pending}>
						{pending ? <Spinner /> : null}
						{pending ? 'Saving…' : 'Set password'}
					</Button>
					<p className="text-center text-sm text-muted-foreground">
						No code, or it stopped working?{' '}
						<button
							type="button"
							className={QUIET_LINK}
							onClick={() => {
								setError(null)
								setSent(false)
								setHaveCode(false)
							}}
						>
							Ask for a new email
						</button>
					</p>
				</FieldGroup>
			</form>
		</AuthLayout>
	)
}

// ---------------------------------------------------------------------------------------------
// /confirm-email

/** `accounts`' view of an email change that is waiting on a code. */
export interface PendingEmail {
	/** the address the account is changing to, or null when nothing is waiting */
	pending: string | null
	/** where the current step's code went: the old address first, then the new one */
	sentTo: string | null
}

export function readPendingEmail(raw: unknown): PendingEmail | null {
	const r = (raw ?? {}) as Record<string, unknown>
	if (typeof r.pending !== 'string' || r.pending === '') return null
	return { pending: r.pending, sentTo: typeof r.sentTo === 'string' ? r.sentTo : null }
}

/**
 * Where the link in an email-change code's email lands. A change takes a code at the current
 * address (so a stolen session can't move it) and then one at the new address (so a typo is never
 * stored); both emails point here, and after the first code the page waits for the second.
 */
export function ConfirmEmailPage() {
	const { hosts } = useConfig()
	const { session, updateAccount } = useSession()
	const { query, search } = useLocation()
	const [code, setCode] = useState(() => query.get('code') ?? '')
	// undefined while loading, null when no change is waiting
	const [waiting, setWaiting] = useState<PendingEmail | null | undefined>(undefined)
	const [approved, setApproved] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const signedIn = session.status === 'signedIn'

	useEffect(() => {
		if (session.status === 'signedOut') {
			navigate(`/login?next=${encodeURIComponent(`/confirm-email${search}`)}`, { replace: true })
		}
	}, [session.status, search])

	useEffect(() => {
		if (!signedIn) return
		let live = true
		call<unknown>(`${hosts.accounts}/account/me/email/pending`, { auth: true })
			.then((p) => live && setWaiting(readPendingEmail(p)))
			.catch(() => live && setWaiting(null))
		return () => {
			live = false
		}
	}, [signedIn, hosts.accounts])

	if (session.status !== 'signedIn' || waiting === undefined) return <Loading />
	const username = session.account.username

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || !waiting) return
		setPending(true)
		setError(null)
		try {
			const r = await call<Record<string, unknown>>(`${hosts.accounts}/account/me/email/confirm`, {
				auth: true,
				body: { form: { code: cleanCode(code) } },
				emptyBadRequest:
					"That code didn't work, and the change was cancelled. Save the address again in your email settings for a new code.",
			})
			setCode('')
			if (r.applied !== true) {
				const next = readPendingEmail(r)
				setWaiting(next)
				setApproved(
					`Approved. A second code was emailed to ${next?.sentTo ?? 'your new address'}. Enter it here.`
				)
				return
			}
			updateAccount({ email: waiting.pending ?? undefined })
			setDone(`Your account's email is now ${waiting.pending}.`)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<AuthLayout>
			<h1 className={TITLE}>Confirm your email</h1>
			{done ? (
				<Callout
					title={
						<span className="flex items-center gap-2">
							<BadgeCheck className="size-4 text-success" /> Email changed
						</span>
					}
				>
					<p>{done}</p>
					<div className="mt-3">
						<ButtonLink href="/account/email">Back to your email settings</ButtonLink>
					</div>
				</Callout>
			) : waiting === null ? (
				<Callout title="No email change is waiting">
					<p>
						Nothing is waiting on <strong className="text-foreground">@{username}</strong>. The
						change may already be confirmed, or the code ran out or was used. Save the address again
						for a new code.
					</p>
					<div className="mt-3">
						<ButtonLink href="/account/email">Open email settings</ButtonLink>
					</div>
				</Callout>
			) : (
				<form onSubmit={submit}>
					<FieldGroup className="gap-5">
						<p className="text-muted-foreground">
							Changing <strong className="text-foreground">@{username}</strong>'s email to{' '}
							<strong className="text-foreground">{waiting.pending}</strong>. Enter the code sent to{' '}
							<strong className="text-foreground">{waiting.sentTo}</strong>.
							{waiting.sentTo !== waiting.pending
								? ' After that, a second code goes to the new address.'
								: ''}
						</p>
						<SuccessText>{approved}</SuccessText>
						<CodeField
							id="confirm-code"
							value={code}
							onChange={setCode}
							hint="It works once. A wrong code cancels the change."
						/>
						<ErrorText>{error}</ErrorText>
						<Button type="submit" size="lg" className="w-full" disabled={pending}>
							{pending ? <Spinner /> : null}
							{pending ? 'Confirming…' : 'Confirm'}
						</Button>
					</FieldGroup>
				</form>
			)}
		</AuthLayout>
	)
}

// ---------------------------------------------------------------------------------------------
// Sign in with Discord

/** This tab's nonce for the Discord round trip, and where the sign-in was headed. */
export const DISCORD_LOGIN_STATE_KEY = 'rf_discord_state'
export const DISCORD_LOGIN_NEXT_KEY = 'rf_discord_next'

/**
 * Send the browser to Discord's consent screen. The `state` is minted here and checked by
 * `DiscordLoginPage` on the way back; `next` rides along in sessionStorage because the round trip
 * drops the query string.
 */
export function startDiscordLogin(authorizeUrl: string, next: string) {
	const state = crypto.randomUUID()
	try {
		sessionStorage.setItem(DISCORD_LOGIN_STATE_KEY, state)
		sessionStorage.setItem(DISCORD_LOGIN_NEXT_KEY, next)
	} catch {
		// without storage the return leg refuses; nothing else to do
	}
	const url = new URL(authorizeUrl)
	url.searchParams.set('state', state)
	window.location.assign(url.toString())
}

function takeStored(key: string): string | null {
	try {
		const v = sessionStorage.getItem(key)
		sessionStorage.removeItem(key)
		return v
	} catch {
		return null
	}
}

// A Discord code is single-use, and StrictMode runs effects twice in dev.
let redeemedCode: string | null = null

/**
 * `/login/discord`, the page Discord redirects a sign-in back to. It checks the nonce this tab
 * minted, drops the code from the address, and redeems it once through `www` (the exchange needs
 * the Discord client secret). A sign-in that CREATED an account stops here to say so: that account
 * has no password yet, and the game needs one.
 */
export function DiscordLoginPage() {
	const { signIn } = useSession()
	const { query } = useLocation()
	const [code] = useState(() => query.get('code'))
	const [returnedState] = useState(() => query.get('state'))
	const [error, setError] = useState<string | null>(null)
	const [created, setCreated] = useState<Account | null>(null)
	const started = useRef(false)

	useEffect(() => {
		if (code === null) {
			// Opened directly, or the player cancelled on Discord's screen.
			navigate('/login', { replace: true })
			return
		}
		window.history.replaceState(window.history.state, '', '/login/discord')
		if (started.current || redeemedCode === code) return
		started.current = true
		redeemedCode = code
		const expected = takeStored(DISCORD_LOGIN_STATE_KEY)
		const next = safeNext(takeStored(DISCORD_LOGIN_NEXT_KEY), '/account')
		if (!returnedState || !expected || returnedState !== expected) {
			setError("This Discord sign-in didn't start in this browser. Start again.")
			return
		}
		call<{ access_token?: unknown; created?: unknown }>('/api/login/discord', {
			body: { json: { code } },
		})
			.then(async (r) => {
				if (typeof r.access_token !== 'string') throw new Error(unavailable('login'))
				const me = await signIn(r.access_token)
				if (r.created === true) setCreated(me)
				else navigate(next, { replace: true })
			})
			.catch((err: unknown) => setError(messageOf(err)))
	}, [code, returnedState, signIn])

	if (created) {
		return (
			<AuthLayout>
				<h1 className={TITLE}>Welcome to RecFlare</h1>
				<p className="text-muted-foreground">
					Your account is ready and linked to your Discord. Your username is{' '}
					<strong className="text-foreground">@{created.username}</strong>. You can change it under
					Account.
				</p>
				<Callout variant="warning" title="Set a password next">
					<p>
						This account has no password yet. You need one to sign in to the game, including on a
						Quest without a Meta account.
					</p>
					<div className="mt-3">
						<ButtonLink href="/account/password">Set a password</ButtonLink>
					</div>
				</Callout>
			</AuthLayout>
		)
	}

	if (error) {
		return (
			<AuthLayout>
				<h1 className={TITLE}>Discord sign-in didn't finish</h1>
				<ErrorText>{error}</ErrorText>
				<ButtonLink href="/login" variant="outline">
					Back to sign in
				</ButtonLink>
			</AuthLayout>
		)
	}
	return <Loading label="Signing you in with Discord…" />
}
