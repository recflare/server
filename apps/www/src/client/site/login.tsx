import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Callout, ErrorText, Loading } from '@/components/app/feedback'
import { Wordmark } from '@/components/brand'
import { DiscordIcon, LinkTabs } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { ApiError, call, setToken } from '@/lib/api'
import { signupOpen, useConfig } from '@/lib/config'
import { safeNext, translateAuthError, unavailable } from '@/lib/domain'
import { Link, navigate, useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'
import { loadTurnstile } from '@/lib/turnstile'
import { cn } from '@/lib/utils'

import { startDiscordLogin } from './recover'

import type { FormEvent, ReactNode } from 'react'

/**
 * Sign in / create account. On the staff site signup is forced off.
 */
export function LoginPage({ tab, staffSite }: { tab: 'login' | 'signup'; staffSite: boolean }) {
	const config = useConfig()
	const { session } = useSession()
	const { query, search } = useLocation()
	const next = safeNext(query.get('next'), staffSite ? '/' : '/account')
	const open = !staffSite && signupOpen(config)

	useEffect(() => {
		if (session.status === 'signedIn') navigate(next, { replace: true })
	}, [session.status, next])

	if (session.status !== 'signedOut') return <Loading />

	const showSignup = open && tab === 'signup'
	return (
		<AuthLayout staff={staffSite}>
			{open ? (
				<LinkTabs
					className="w-full [&_[data-slot=tabs-list]]:w-full"
					active={tab}
					tabs={[
						{ key: 'login', label: 'Sign in', href: `/login${search}` },
						{ key: 'signup', label: 'Create account', href: `/signup${search}` },
					]}
				/>
			) : null}
			{tab === 'signup' && !open && !staffSite ? (
				<Callout variant="info" title="New accounts can't be created right now">
					Check back later. Already have an account? Sign in here.
				</Callout>
			) : null}
			{showSignup ? (
				<SignupForm next={next} siteKey={config.turnstileSiteKey!} />
			) : (
				<SignInForm
					next={next}
					staffSite={staffSite}
					signupLink={open ? `/signup${search}` : null}
				/>
			)}
			{/* The other door, shown on the server's say-so: the URL is null until Discord is set up. */}
			{!showSignup && !staffSite && config.discordLoginUrl ? (
				<DiscordDoor url={config.discordLoginUrl} next={next} />
			) : null}
		</AuthLayout>
	)
}

/**
 * The sign-in family's layout (sign in, password reset, Studio device sign-in): one centred panel
 * with the wordmark over the form. The forms are cards elsewhere; here the panel is the card, so
 * theirs is flattened.
 */
const FLAT_CARDS =
	'[&_[data-slot=card]]:rounded-none [&_[data-slot=card]]:border-0 [&_[data-slot=card]]:bg-transparent [&_[data-slot=card]]:py-0 [&_[data-slot=card-header]]:px-0 [&_[data-slot=card-content]]:px-0 [&_[data-slot=card-footer]]:px-0'

export function AuthLayout({ staff = false, children }: { staff?: boolean; children: ReactNode }) {
	return (
		<div
			className={cn(
				'mx-auto my-4 grid w-full max-w-md gap-8 rounded-3xl bg-card px-6 py-10 sm:px-10 lg:my-12',
				FLAT_CARDS
			)}
		>
			<Wordmark staff={staff} className="text-xl" />
			{children}
		</div>
	)
}

/**
 * Sign in with Discord: signs into the account that Discord is linked to, or makes one. The page
 * Discord sends the browser back to is `/login/discord` (recover.tsx).
 */
function DiscordDoor({ url, next }: { url: string; next: string }) {
	return (
		<div className="grid gap-3">
			<div className="flex items-center gap-3 text-sm text-muted-foreground">
				<span className="h-px flex-1 bg-border" />
				or
				<span className="h-px flex-1 bg-border" />
			</div>
			<Button
				type="button"
				variant="outline"
				size="lg"
				className="w-full"
				onClick={() => startDiscordLogin(url, next)}
			>
				<DiscordIcon className="size-4" /> Sign in with Discord
			</Button>
			<p className="text-center text-sm text-muted-foreground">
				No account yet? This makes one. Set a password on it afterwards to sign in to the game.
			</p>
		</div>
	)
}

/** Which second factor auth's refusal asks for, or null when it is an ordinary refusal. */
export function secondFactorAsked(error: unknown): 'totp' | 'email' | null {
	if (error === 'continue_2fa') return 'totp'
	if (error === 'security_code required') return 'email'
	return null
}

function SignInForm({
	next,
	staffSite,
	signupLink,
}: {
	next: string
	staffSite: boolean
	signupLink: string | null
}) {
	const { hosts } = useConfig()
	const { signIn } = useSession()
	const [username, setUsername] = useState('')
	const [password, setPassword] = useState('')
	const [shown, setShown] = useState(false)
	// Set once auth has accepted the password and asked for a second factor. The context is minted
	// with it, so every code posted for this sign-in is counted against the same one.
	const [challenge, setChallenge] = useState<{ kind: 'totp' | 'email'; context: string } | null>(
		null
	)
	const [code, setCode] = useState('')
	const [notice, setNotice] = useState<string | null>(null)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending) return
		setError(null)
		setNotice(null)
		setPending(true)
		try {
			let body: Record<string, unknown>
			try {
				body = await call(`${hosts.auth}/connect/token`, {
					body: {
						form: {
							grant_type: 'password',
							username,
							platform: 4,
							password,
							...(challenge
								? {
										login_context: challenge.context,
										[challenge.kind === 'totp' ? '2fa_code' : 'security_code']: code.trim(),
									}
								: {}),
						},
					},
				})
			} catch (err) {
				// The account has two-factor sign-in on: the password was right, and auth now wants the
				// second factor. The form asks for it and posts this again with the code.
				const asked = err instanceof ApiError ? secondFactorAsked(err.body.error) : null
				if (asked) {
					setChallenge({ kind: asked, context: challenge?.context ?? crypto.randomUUID() })
					setCode('')
					setNotice(asked === 'email' ? 'A security code was emailed to you.' : null)
					return
				}
				if (err instanceof ApiError && !err.network) {
					throw new Error(translateAuthError('login', err.status, err.body), { cause: err })
				}
				throw new Error(unavailable('login'), { cause: err })
			}
			if (typeof body.access_token !== 'string') throw new Error(unavailable('login'))
			await signIn(body.access_token)
			navigate(next, { replace: true })
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-4xl leading-none font-extrabold tracking-tighter">
					<h1>{staffSite ? 'RecFlare Staff sign-in' : 'Sign in'}</h1>
				</CardTitle>
				<CardDescription>
					{staffSite
						? 'Use your RecFlare account. This sign-in is separate from the player site.'
						: 'Use your RecFlare username and password.'}
				</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={submit}>
					<FieldGroup className="gap-5">
						{challenge === null ? (
							<>
								<Field>
									<FieldLabel htmlFor="login-username">Username</FieldLabel>
									<Input
										id="login-username"
										className="h-11"
										autoComplete="username"
										required
										value={username}
										onChange={(e) => setUsername(e.target.value)}
									/>
								</Field>
								<Field>
									<div className="flex items-center justify-between gap-3">
										<FieldLabel htmlFor="login-password">Password</FieldLabel>
										{staffSite ? null : (
											<Link
												href="/reset-password"
												className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
											>
												Forgot it?
											</Link>
										)}
									</div>
									<div className="relative">
										<Input
											id="login-password"
											className="h-11 pr-11"
											type={shown ? 'text' : 'password'}
											autoComplete="current-password"
											required
											value={password}
											onChange={(e) => setPassword(e.target.value)}
										/>
										<button
											type="button"
											aria-label={shown ? 'Hide password' : 'Show password'}
											aria-pressed={shown}
											onClick={() => setShown((v) => !v)}
											className="absolute top-1/2 right-2 flex size-8 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
										>
											{shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
										</button>
									</div>
								</Field>
							</>
						) : (
							<Field>
								<FieldLabel htmlFor="login-code">Code</FieldLabel>
								<Input
									id="login-code"
									className="h-11"
									inputMode="numeric"
									pattern="[0-9 ]{6,7}"
									autoComplete="one-time-code"
									autoFocus
									required
									value={code}
									onChange={(e) => setCode(e.target.value)}
								/>
								<FieldDescription className="text-xs">
									{challenge.kind === 'totp'
										? 'The six-digit code from your authenticator app.'
										: 'The six-digit security code emailed to you. It works once, for 30 minutes.'}
								</FieldDescription>
							</Field>
						)}
						{notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
						<ErrorText>{error}</ErrorText>
						<Button type="submit" size="lg" className="w-full" disabled={pending}>
							{pending ? <Spinner /> : null}
							{pending ? 'Signing in…' : challenge ? 'Verify' : 'Sign in'}
						</Button>
						{challenge ? (
							<Button
								type="button"
								variant="ghost"
								disabled={pending}
								onClick={() => {
									setChallenge(null)
									setCode('')
									setNotice(null)
								}}
							>
								Use a different account
							</Button>
						) : null}
						{signupLink ? (
							<p className="text-center text-sm text-muted-foreground">
								No account yet?{' '}
								<Link
									href={signupLink}
									className="font-medium text-foreground underline-offset-4 hover:underline"
								>
									Create one
								</Link>
							</p>
						) : null}
					</FieldGroup>
				</form>
			</CardContent>
		</Card>
	)
}

/** Usernames are letters and digits, up to 50 (the accounts service's name rules). */
export const USERNAME_RULE = /^[A-Za-z0-9]{1,50}$/

function SignupForm({ next, siteKey }: { next: string; siteKey: string }) {
	const { signIn } = useSession()
	const { discordLinkRequired } = useConfig()
	const [username, setUsername] = useState('')
	const [email, setEmail] = useState('')
	const [password, setPassword] = useState('')
	const [captcha, setCaptcha] = useState<string | null>(null)
	const [scriptError, setScriptError] = useState(false)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const holder = useRef<HTMLDivElement>(null)
	const widget = useRef<string | null>(null)

	useEffect(() => {
		let live = true
		loadTurnstile()
			.then((ts) => {
				if (!live || !holder.current) return
				widget.current = ts.render(holder.current, {
					sitekey: siteKey,
					theme: 'auto',
					callback: (t) => setCaptcha(t),
					'expired-callback': () => setCaptcha(null),
					'error-callback': () => setCaptcha(null),
				})
			})
			.catch(() => live && setScriptError(true))
		return () => {
			live = false
			if (widget.current) window.turnstile?.remove(widget.current)
			widget.current = null
		}
	}, [siteKey])

	const resetWidget = () => {
		setCaptcha(null)
		if (widget.current) window.turnstile?.reset(widget.current)
	}

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || !captcha) return
		setError(null)
		const name = username.trim()
		if (!USERNAME_RULE.test(name)) {
			setError('Usernames use letters and digits only, up to 50 characters.')
			return
		}
		setPending(true)
		try {
			let body: Record<string, unknown>
			try {
				body = await call('/api/signup', {
					body: {
						json: { username: name, email: email.trim(), password, turnstileToken: captcha },
					},
				})
			} catch (err) {
				resetWidget()
				if (err instanceof ApiError && err.network)
					throw new Error(unavailable('signup'), { cause: err })
				throw err
			}
			const token = body.access_token
			if (typeof token !== 'string') {
				resetWidget()
				throw new Error(unavailable('signup'))
			}
			setToken(token)
			try {
				await signIn(token)
			} catch (err) {
				setToken(token)
				throw new Error('Your account was created. Reload the page to finish signing in.', {
					cause: err,
				})
			}
			// Under link enforcement the account can't enter the game until a Discord is linked, so the
			// next step is the link page rather than the account home (decision 1).
			navigate(discordLinkRequired ? '/claim' : next, { replace: true })
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-2xl tracking-tight">
					<h1>Create an account</h1>
				</CardTitle>
				<CardDescription>Pick a username and add your email to get started.</CardDescription>
			</CardHeader>
			<CardContent>
				<form onSubmit={submit}>
					<FieldGroup className="gap-4">
						<Field>
							<FieldLabel htmlFor="signup-username">Username</FieldLabel>
							<Input
								id="signup-username"
								autoComplete="username"
								required
								maxLength={50}
								value={username}
								onChange={(e) => setUsername(e.target.value)}
							/>
							<FieldDescription>Letters and digits only, up to 50 characters.</FieldDescription>
						</Field>
						<Field>
							<FieldLabel htmlFor="signup-email">Email</FieldLabel>
							<Input
								id="signup-email"
								type="email"
								autoComplete="email"
								required
								value={email}
								onChange={(e) => setEmail(e.target.value)}
							/>
						</Field>
						<Field>
							<FieldLabel htmlFor="signup-password">Password</FieldLabel>
							<Input
								id="signup-password"
								type="password"
								autoComplete="new-password"
								required
								value={password}
								onChange={(e) => setPassword(e.target.value)}
							/>
						</Field>
						<div ref={holder} className="min-h-16" />
						{scriptError ? (
							<ErrorText>The bot check didn't load. Reload the page.</ErrorText>
						) : null}
						<ErrorText>{error}</ErrorText>
						<Button type="submit" disabled={pending || !captcha}>
							{pending ? <Spinner /> : null}
							{pending ? 'Creating account…' : 'Create account'}
						</Button>
						{discordLinkRequired ? (
							<p className="text-sm text-muted-foreground">
								Next you'll link your Discord, which is required to enter the game. Then start Rec
								Room, choose <strong className="text-foreground">Log In</strong> and sign in once
								with this username and password.
							</p>
						) : (
							<p className="text-sm text-muted-foreground">
								Then start Rec Room, choose <strong className="text-foreground">Log In</strong> and
								sign in once with this username and password. Your Steam or Meta account gets
								linked, and later launches sign you in automatically.
							</p>
						)}
					</FieldGroup>
				</form>
			</CardContent>
		</Card>
	)
}
