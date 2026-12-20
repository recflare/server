import { BadgeCheck, Crown, Gem, Heart } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { ConfirmButton } from '@/components/app/confirm'
import { Callout, Loading, SuccessText } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Page, PageHeader } from '@/components/app/page'
import { DiscordIcon } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { localDate } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { useLocation } from '@/lib/router'
import { useSession, useSignedIn } from '@/lib/session'

import type { LucideIcon } from 'lucide-react'

export const CLAIM_STATE_KEY = 'recflare_discord_state'

/** The Discord authorize URL with our own `state` (kept in sessionStorage for this tab). */
export function authorizeUrlWithState(base: string, state: string) {
	const u = new URL(base)
	u.searchParams.set('state', state)
	return u.toString()
}

function startDiscord(base: string) {
	const state = crypto.randomUUID()
	try {
		sessionStorage.setItem(CLAIM_STATE_KEY, state)
	} catch {
		// without storage the return leg will refuse; nothing else to do
	}
	window.location.assign(authorizeUrlWithState(base, state))
}

function takeState(): string | null {
	try {
		const v = sessionStorage.getItem(CLAIM_STATE_KEY)
		sessionStorage.removeItem(CLAIM_STATE_KEY)
		return v
	} catch {
		return null
	}
}

/** `/claim`. */
export function ClaimPage() {
	const { session } = useSession()
	if (session.status === 'unknown') return <Loading />
	const header = (
		<PageHeader
			title="Claim Discord benefits"
			description="Link your Discord account to this one."
		/>
	)
	if (session.status === 'signedOut') {
		return (
			<Page narrow>
				{header}
				<Card>
					<CardHeader>
						<CardTitle>Sign in first</CardTitle>
						<CardDescription>
							Sign in to claim perks. If you were mid-claim, start again from your account page.
						</CardDescription>
					</CardHeader>
					<CardContent>
						<ButtonLink href="/login">Sign in</ButtonLink>
					</CardContent>
				</Card>
			</Page>
		)
	}
	return (
		<Page narrow>
			{header}
			<BenefitsPanel />
		</Page>
	)
}

// One claim per page life, even if React mounts the panel twice.
let claimedCode: string | null = null

/* ---------- the tiers (never role names or ids) ---------- */

export type TierKey = 'plus' | 'supporter' | 'vip'

export const TIERS: Array<{ key: TierKey; name: string; gives: string; icon: LucideIcon }> = [
	{ key: 'plus', name: 'Plus', gives: 'Rec Room Plus on your account.', icon: Crown },
	{
		key: 'supporter',
		name: 'Supporter',
		gives: 'A one-time 20,000 tokens and the Supporter Badge.',
		icon: Heart,
	},
	{
		key: 'vip',
		name: 'VIP Supporter',
		gives: '15,000 tokens every 32 days and the VIP Supporter Badge.',
		icon: Gem,
	},
]

/** `GET /api/benefits/status`, read defensively (older servers send only hasPlus/linked). */
export interface BenefitsStatus {
	hasPlus: boolean
	linked: boolean
	/** any Discord on the account (a claim's link or a Discord sign-in's); what unlinking keys on */
	discordLinked: boolean
	/** unlinking needs an email, so the account can be recovered without Discord */
	hasEmail: boolean
	supporter: { granted: boolean; grantedAt: string | null } | null
	vip: { lastPaidAt: string | null; nextDueAt: string | null } | null
}

const obj = (v: unknown) =>
	v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const isoOrNull = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null)

export function readStatus(r: unknown): BenefitsStatus {
	const o = obj(r) ?? {}
	const sup = obj(o.supporter)
	const vip = obj(o.vip)
	return {
		hasPlus: o.hasPlus === true,
		linked: o.linked === true,
		discordLinked: o.discordLinked === true,
		hasEmail: o.hasEmail === true,
		supporter: sup ? { granted: sup.granted === true, grantedAt: isoOrNull(sup.grantedAt) } : null,
		vip: vip
			? { lastPaidAt: isoOrNull(vip.lastPaidAt), nextDueAt: isoOrNull(vip.nextDueAt) }
			: null,
	}
}

/** The player's line under a tier, or null when there is nothing to say. */
export function tierState(key: TierKey, s: BenefitsStatus | undefined): string | null {
	if (!s) return null
	if (key === 'plus') return s.hasPlus ? 'Active on your account' : null
	if (key === 'supporter') {
		if (!s.supporter?.granted) return null
		const on = localDate(s.supporter.grantedAt)
		return on ? `Supporter reward claimed on ${on}` : 'Supporter reward claimed'
	}
	const next = localDate(s.vip?.nextDueAt)
	if (next) return `Next VIP tokens on ${next}`
	const last = localDate(s.vip?.lastPaidAt)
	return last ? `Last VIP tokens on ${last}` : null
}

/** `POST /api/benefits/claim`'s answer, read defensively. `granted` null = an older server. */
export interface ClaimResult {
	discordUsername: string | null
	hasPlus: boolean | null
	tokensAwarded: number | null
	granted: TierKey[] | null
	/** whether this claim gave the badge (null when the server doesn't say) */
	supporterBadge: boolean | null
	vipBadge: boolean | null
	vipNextDueAt: string | null
}

export function readClaim(r: unknown): ClaimResult {
	const o = obj(r) ?? {}
	return {
		discordUsername:
			typeof o.discordUsername === 'string' && o.discordUsername ? o.discordUsername : null,
		hasPlus: typeof o.hasPlus === 'boolean' ? o.hasPlus : null,
		tokensAwarded:
			typeof o.tokensAwarded === 'number' && o.tokensAwarded > 0 ? o.tokensAwarded : null,
		granted: Array.isArray(o.granted)
			? o.granted.filter((g): g is TierKey => g === 'plus' || g === 'supporter' || g === 'vip')
			: null,
		supporterBadge: typeof o.supporterBadge === 'boolean' ? o.supporterBadge : null,
		vipBadge: typeof o.vipBadge === 'boolean' ? o.vipBadge : null,
		vipNextDueAt: isoOrNull(o.vipNextDueAt),
	}
}

/** What a claim newly gave, as sentences (no role names). */
export function grantedLines(c: ClaimResult): string[] {
	const out: string[] = []
	for (const g of c.granted ?? []) {
		if (g === 'plus') out.push('Rec Room Plus is now on your account.')
		if (g === 'supporter') {
			out.push(
				c.supporterBadge === false
					? 'Supporter reward: 20,000 tokens (you already have the Supporter Badge).'
					: 'Supporter reward: 20,000 tokens and the Supporter Badge.'
			)
		}
		if (g === 'vip') {
			out.push(
				c.vipBadge === true
					? 'VIP Supporter: 15,000 tokens and the VIP Supporter Badge.'
					: 'VIP Supporter: 15,000 tokens.'
			)
		}
	}
	if (c.tokensAwarded) out.push(`A welcome gift of ${c.tokensAwarded.toLocaleString()} tokens.`)
	return out
}

export function BenefitsPanel() {
	const config = useConfig()
	const { account } = useSignedIn()
	const { query, pathname } = useLocation()
	const [code] = useState(() => (pathname === '/claim' ? query.get('code') : null))
	const [returnedState] = useState(() => query.get('state'))
	const open = config.benefitsEnabled && config.discordAuthorizeUrl !== null
	const [unlinked, setUnlinked] = useState(false)
	const status = useResource(
		(signal) =>
			open
				? call<unknown>('/api/benefits/status', { auth: true, signal }).then(readStatus)
				: Promise.resolve(undefined),
		[open]
	)

	return (
		<div className="grid gap-6">
			<Card>
				<CardHeader>
					<CardTitle className="flex items-center gap-2">
						<DiscordIcon className="size-4" /> Link your Discord
					</CardTitle>
					<CardDescription>
						Link your Discord to carry the roles you hold in our server into the game. Members with
						a supporter role also get Rec Room Plus on their account.
					</CardDescription>
				</CardHeader>
				<CardContent className="grid gap-4">
					{!open ? (
						<Callout>Claims aren't available right now.</Callout>
					) : (
						<>
							<p className="text-sm text-muted-foreground">
								Claiming as <strong className="text-foreground">@{account.username}</strong>{' '}
								<span className="font-mono text-xs">(#{account.accountId})</span>. A Discord account
								can claim on one RecFlare account only.
							</p>
							{code ? (
								<ClaimReturn code={code} returnedState={returnedState} onDone={status.reload} />
							) : (
								<ClaimStatus
									authorizeUrl={config.discordAuthorizeUrl!}
									loading={status.loading && !status.data}
									hasPlus={status.data?.hasPlus === true}
								/>
							)}
							{!code && status.data?.discordLinked ? (
								<UnlinkDiscord
									hasEmail={status.data.hasEmail}
									onStatus={(s) => {
										status.set(s)
										setUnlinked(true)
									}}
								/>
							) : null}
							<SuccessText>
								{unlinked ? 'Your Discord has been unlinked from this account.' : null}
							</SuccessText>
						</>
					)}
				</CardContent>
			</Card>
		</div>
	)
}

/**
 * Take the Discord off the account: `POST /api/benefits/unlink`, which answers the status as it
 * now stands. The server refuses until the account has an email, so the panel says so first.
 */
function UnlinkDiscord({
	hasEmail,
	onStatus,
}: {
	hasEmail: boolean
	onStatus: (s: BenefitsStatus) => void
}) {
	return (
		<div className="grid gap-3 border-t pt-4">
			<h3 className="text-sm font-medium">Unlink Discord</h3>
			{hasEmail ? (
				<>
					<p className="text-sm text-muted-foreground">
						Unlinking removes Rec Room Plus and Studio access from this account. Signing in with
						that Discord afterwards makes a new account.
					</p>
					<div>
						<ConfirmButton
							label="Unlink Discord"
							title="Unlink your Discord?"
							description="Rec Room Plus and Studio access on this account will be removed."
							confirmLabel="Unlink"
							pendingLabel="Unlinking…"
							onConfirm={async () => {
								const next = await call<unknown>('/api/benefits/unlink', {
									auth: true,
									body: { json: {} },
								})
								onStatus(readStatus(next))
							}}
						/>
					</div>
				</>
			) : (
				<p className="text-sm text-muted-foreground">
					Add an email to this account before unlinking, so you can still recover it.
				</p>
			)}
		</div>
	)
}

function ClaimStatus({
	authorizeUrl,
	loading,
	hasPlus,
}: {
	authorizeUrl: string
	loading: boolean
	hasPlus: boolean
}) {
	if (loading) return <Skeleton role="status" aria-label="Loading" className="h-9 w-48" />
	if (hasPlus) {
		return (
			<div className="grid gap-3">
				<Callout variant="info" title="Plus is active on your account">
					Not showing in game? Sign out and back in. Verify again to claim a new tier.
				</Callout>
				<div>
					<Button variant="secondary" onClick={() => startDiscord(authorizeUrl)}>
						Re-verify with Discord
					</Button>
				</div>
			</div>
		)
	}
	return (
		<div>
			<Button onClick={() => startDiscord(authorizeUrl)}>
				<DiscordIcon /> Verify with Discord
			</Button>
		</div>
	)
}

function ClaimReturn({
	code,
	returnedState,
	onDone,
}: {
	code: string
	returnedState: string | null
	onDone: () => void
}) {
	const [phase, setPhase] = useState<'checking' | 'done' | 'error'>('checking')
	const [message, setMessage] = useState<string | null>(null)
	const [result, setResult] = useState<ClaimResult | null>(null)
	const started = useRef(false)

	useEffect(() => {
		// Drop the single-use code from the address at once (no history entry).
		window.history.replaceState(window.history.state, '', '/claim')
		if (started.current || claimedCode === code) return
		started.current = true
		claimedCode = code
		const stored = takeState()
		if (!returnedState || !stored || stored !== returnedState) {
			setPhase('error')
			setMessage("This Discord sign-in didn't start in this browser. Start again.")
			return
		}
		call<unknown>('/api/benefits/claim', { auth: true, body: { json: { code } } })
			.then((r) => {
				setResult(readClaim(r))
				setPhase('done')
				onDone()
			})
			.catch((e) => {
				setPhase('error')
				setMessage(messageOf(e))
			})
	}, [code, returnedState, onDone])

	if (phase === 'checking') return <Loading label="Checking your Discord roles…" />
	if (phase === 'error' || !result) {
		return (
			<Callout variant="destructive" title="Couldn't verify your benefits">
				{message}
			</Callout>
		)
	}
	const who = result.discordUsername ? ` as ${result.discordUsername}` : ''
	const lines = grantedLines(result)
	const nextVip = localDate(result.vipNextDueAt)

	// An older server (no `granted`): the earlier Plus message.
	if (result.granted === null) {
		return (
			<Callout
				variant="info"
				title={
					<span className="flex items-center gap-2">
						<BadgeCheck className="size-4 text-success" /> Verified{who}, Plus is on your account
					</span>
				}
			>
				{result.tokensAwarded ? (
					<>
						A welcome gift of {result.tokensAwarded.toLocaleString()} tokens is waiting in your gift
						boxes.{' '}
					</>
				) : null}
				Restart the game and sign in again to see Plus.
			</Callout>
		)
	}
	return (
		<Callout
			variant="info"
			title={
				<span className="flex items-center gap-2">
					<BadgeCheck className="size-4 text-success" /> Verified{who}
				</span>
			}
		>
			{lines.length ? (
				<div className="grid gap-2">
					<p>Newly granted:</p>
					<ul className="list-disc pl-6">
						{lines.map((l) => (
							<li key={l}>{l}</li>
						))}
					</ul>
					<p>
						Tokens and badges arrive as gift boxes in game.
						{result.granted.includes('plus')
							? ' Restart the game and sign in again to see Plus.'
							: ''}
					</p>
				</div>
			) : (
				<p>Everything you're eligible for is already claimed.</p>
			)}
			{nextVip ? <p className="mt-2">Next VIP tokens on {nextVip}.</p> : null}
		</Callout>
	)
}
