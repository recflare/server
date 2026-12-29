import { BadgeCheck, Check, Cookie, DoorOpen, Drama, MonitorPlay, Shirt } from 'lucide-react'
import { useEffect } from 'react'

import { ErrorState } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Page } from '@/components/app/page'
import { StatusBadge } from '@/components/app/status'
import { StaffNotice } from '@/components/media'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { useResource } from '@/lib/hooks'
import { STUDIO_PERMISSIONS } from '@/lib/labels'
import { navigate } from '@/lib/router'
import { useSession } from '@/lib/session'

import type { LucideIcon } from 'lucide-react'
import type { StudioPermission } from '@/lib/labels'

/** The "your access" card, also shown on the staff site's Studio access page. */
export function StudioAccessCard() {
	const { session } = useSession()
	return (
		<Card>
			<CardHeader>
				<CardTitle>Your access</CardTitle>
			</CardHeader>
			<CardContent>
				{session.status === 'unknown' ? (
					<StateSkeleton />
				) : session.status === 'signedOut' ? (
					<ButtonLink href="/login?next=%2Fsettings%2Frecroomstudio">Sign in</ButtonLink>
				) : (
					<AccessState username={session.account.username} />
				)}
			</CardContent>
		</Card>
	)
}

function StateSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-2">
			<Skeleton className="h-5 w-28" />
			<Skeleton className="h-4 w-3/4" />
		</div>
	)
}

/** What `/api/studio-access` answers: Studio itself, screen sharing, and each Avatar Studio part. */
type StudioAccess = Partial<Record<'granted' | 'screenshare' | StudioPermission, boolean>>

function AccessState({ username }: { username: string }) {
	const res = useResource(
		(signal) => call<StudioAccess>('/api/studio-access', { auth: true, signal }),
		[]
	)
	if (res.loading) return <StateSkeleton />
	if (res.error)
		return <ErrorState title="Couldn't check your access" error={res.error} onRetry={res.reload} />
	const access = res.data ?? {}
	const studio = access.granted === true
	// only what this account can do: nothing locked, nothing to explain
	const tiles: Array<{ label: string; hint: string; on: boolean; icon: LucideIcon }> = [
		{ label: 'Rooms', hint: 'Build and upload rooms', on: studio, icon: DoorOpen },
		// its own list: off until staff add the account, with or without Studio
		{
			label: 'Screenshare',
			hint: 'Video players in rooms',
			on: access.screenshare === true,
			icon: MonitorPlay,
		},
		...STUDIO_PERMISSIONS.map(([k, label, hint]) => ({
			label,
			hint: `Upload ${hint}`,
			// an Avatar Studio part needs Studio upload access too
			on: studio && access[k] === true,
			icon: EXTRA_ICONS[k],
		})),
	].filter((t) => t.on)
	return (
		<div className="grid gap-5">
			{studio ? (
				<div className="flex flex-wrap items-center gap-3 text-sm">
					<StatusBadge tone="success">Studio on</StatusBadge>
					<span>
						<strong>@{username}</strong>
					</span>
				</div>
			) : (
				<div className="grid justify-items-start gap-2 text-sm">
					<StatusBadge tone="warning">Studio turned off</StatusBadge>
					<p>
						Studio is turned off for <strong>@{username}</strong>. Ask a staff member if you think
						that's a mistake.
					</p>
				</div>
			)}
			{tiles.length ? (
				<ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
					{tiles.map((t) => (
						<li
							key={t.label}
							className="flex items-center gap-4 rounded-2xl bg-primary/10 p-4 ring-1 ring-primary/30"
						>
							<span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground">
								<t.icon className="size-5" aria-hidden />
							</span>
							<span className="grid min-w-0 gap-0.5">
								<span className="font-semibold">{t.label}</span>
								<span className="flex items-center gap-1 text-xs text-muted-foreground">
									<Check className="size-3.5 text-success" aria-hidden />
									{t.hint}
								</span>
							</span>
						</li>
					))}
				</ul>
			) : null}
		</div>
	)
}

const EXTRA_ICONS: Record<StudioPermission, LucideIcon> = {
	'avatar-items': Shirt,
	'avatar-costumes': Drama,
	'avatar-badges': BadgeCheck,
	'avatar-consumables': Cookie,
}

/**
 * `/settings/recroomstudio`, the address RecFlare Studio opens. Signed in, the same card lives under
 * Create; signed out, this page says what to do.
 */
export function StudioAccessPage() {
	const { hosts } = useConfig()
	const { session } = useSession()
	const signedIn = session.status === 'signedIn'
	useEffect(() => {
		if (signedIn) navigate('/account/studio', { replace: true })
	}, [signedIn])
	return (
		<Page className="gap-8">
			<section className="relative isolate overflow-hidden rounded-3xl bg-scrim p-8 text-scrim-foreground md:p-12">
				<div
					aria-hidden
					className="absolute inset-0 -z-10 bg-[url(/brand/nav-logos.png)] bg-[length:51px_102px] bg-center bg-repeat opacity-10"
				/>
				<div
					aria-hidden
					className="absolute inset-0 -z-10 bg-linear-to-r from-scrim via-scrim/80 to-primary/30"
				/>
				<div className="grid max-w-2xl gap-3">
					<h1 className="text-5xl leading-none font-extrabold tracking-tighter sm:text-6xl">
						Studio access
					</h1>
					<p className="text-lg opacity-80">
						What your account can build and upload in RecFlare Studio.
					</p>
				</div>
			</section>
			<StudioAccessCard />
			{session.status === 'signedIn' && session.roles.developer ? (
				<StaffNotice href={`${hosts.admin}/access/studio`}>
					Extra Studio permissions are managed on the staff site.
				</StaffNotice>
			) : null}
		</Page>
	)
}
