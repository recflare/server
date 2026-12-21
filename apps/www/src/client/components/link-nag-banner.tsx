import { TriangleAlert } from 'lucide-react'

import { ButtonLink } from '@/components/app/links'
import { DiscordIcon } from '@/components/layout'
import { call } from '@/lib/api'
import { banEnd, localDate } from '@/lib/format'
import { useNow, useResource } from '@/lib/hooks'
import { useSession } from '@/lib/session'

/** The slice of `GET /api/benefits/status` the Discord-link nag reads (decisions 1 and 2). */
interface LinkStatus {
	mustLink: boolean
	linkBlockedNow: boolean
	linkDeadline: string | null
}

function readLinkStatus(r: unknown): LinkStatus {
	const o = r && typeof r === 'object' ? (r as Record<string, unknown>) : {}
	return {
		mustLink: o.mustLink === true,
		linkBlockedNow: o.linkBlockedNow === true,
		linkDeadline:
			typeof o.linkDeadline === 'string' && o.linkDeadline !== '' ? o.linkDeadline : null,
	}
}

/**
 * The site-wide Discord-link nag for a signed-in player who must link and hasn't (decision 2). While
 * within the grace period it counts down to the deadline; once the account is blocked it says so.
 * Renders nothing for signed-out, exempt, or already-linked accounts.
 */
export function LinkNagBanner() {
	const { session } = useSession()
	const accountId = session.status === 'signedIn' ? session.account.accountId : null
	const res = useResource(
		(signal) => call<unknown>('/api/benefits/status', { auth: true, signal }).then(readLinkStatus),
		[accountId],
		accountId !== null
	)
	const now = useNow(60_000)
	const s = res.data
	if (accountId === null || !s || !s.mustLink) return null

	const blocked = s.linkBlockedNow
	const deadline = s.linkDeadline
	const remaining = !blocked && deadline ? banEnd(deadline, now) : null
	const tone = blocked
		? 'border-destructive/30 bg-destructive/10'
		: 'border-primary/30 bg-primary/10'
	return (
		<div role="alert" className={`border-b ${tone}`}>
			<div className="mx-auto flex max-w-screen-2xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 text-sm">
				{blocked ? (
					<TriangleAlert className="size-5 shrink-0 text-destructive" aria-hidden />
				) : (
					<DiscordIcon className="size-5 shrink-0" aria-hidden />
				)}
				<div className="grid min-w-0 flex-1 gap-1">
					<span className={`font-semibold ${blocked ? 'text-destructive' : 'text-foreground'}`}>
						{blocked
							? 'Link your Discord to play'
							: remaining
								? `Link your Discord to keep playing, ${remaining.label}`
								: 'Link your Discord to keep playing'}
					</span>
					<span className="text-muted-foreground">
						{blocked
							? "You can't enter the game until your RecFlare account is linked to Discord."
							: deadline
								? `After ${localDate(deadline)} you won't be able to sign in to the game until you link your Discord.`
								: 'Your account needs to be linked to Discord soon.'}
					</span>
				</div>
				<ButtonLink href="/claim" size="sm" variant={blocked ? 'default' : 'outline'}>
					<DiscordIcon /> Link Discord
				</ButtonLink>
			</div>
		</div>
	)
}
