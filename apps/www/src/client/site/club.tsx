import { CalendarDays, Users } from 'lucide-react'

import { Facts, PlayerAvatar } from '@/components/app/data'
import { EmptyState } from '@/components/app/feedback'
import { Page } from '@/components/app/page'
import { BLEED, FadeBackdrop } from '@/components/backdrop'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, plural } from '@/lib/format'
import { useResource } from '@/lib/hooks'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'

/** The club object. */
export interface ClubRecord {
	ClubId: number
	Name: string
	Description?: string
	Category?: string
	Visibility?: number
	MainImageName?: string | null
	CreatorAccountId?: number
	MemberCount?: number
	CreatedAt?: string
}

/** `/clubs/<id>`: a public club page, the room page's photo hero without tabs. */
export function ClubPage({ id }: { id: number }) {
	const { hosts } = useConfig()
	const res = useResource(
		(signal) =>
			hosts.clubs
				? call<unknown>(`${hosts.clubs}/club/${id}`, { signal })
						.then((c) =>
							c && typeof (c as ClubRecord).ClubId === 'number' ? (c as ClubRecord) : null
						)
						.catch(() => null)
				: Promise.resolve(null),
		[id, hosts.clubs]
	)
	const club = res.data ?? null
	const names = useNames(hosts.accounts, [club?.CreatorAccountId])
	if (res.loading) return <ClubSkeleton />
	if (!club || club.Visibility === 0) {
		return <EmptyState icon={Users}>This club is private or doesn't exist.</EmptyState>
	}
	const creator = club.CreatorAccountId ? names(club.CreatorAccountId) : undefined
	return (
		<Page className="gap-10">
			<section className={cn(BLEED, 'flex min-h-112 flex-col justify-end lg:min-h-144')}>
				<FadeBackdrop
					src={imageUrl(hosts.img, club.MainImageName ?? null, 1024)}
					imageKey={club.ClubId}
				>
					<Users
						aria-hidden
						className="absolute top-1/3 right-24 hidden size-48 -translate-y-1/2 opacity-10 md:block"
					/>
				</FadeBackdrop>
				<div className="mx-auto grid w-full max-w-screen-2xl justify-items-start gap-4 px-4 pt-24 pb-36 md:px-8 lg:pb-44 xl:px-12">
					{club.Category ? (
						<Badge className="bg-scrim/60 text-scrim-foreground backdrop-blur">
							{club.Category}
						</Badge>
					) : null}
					<h1 className="max-w-full text-5xl leading-none font-extrabold tracking-tighter break-words sm:text-6xl xl:text-7xl">
						{club.Name}
					</h1>
					<div className="flex flex-wrap items-center gap-3">
						{creator ? (
							<Link
								href={`/u/${encodeURIComponent(creator.username)}`}
								className="inline-flex items-center gap-2 rounded-full bg-scrim/60 py-1 pr-3 pl-1 text-sm font-medium text-scrim-foreground no-underline backdrop-blur hover:bg-scrim/80"
							>
								<PlayerAvatar
									src={imageUrl(hosts.img, creator.profileImage, 48)}
									name={creator.displayName || creator.username}
									className="size-6"
								/>
								by {creator.displayName || creator.username}
							</Link>
						) : null}
						<span className="inline-flex items-center gap-1.5 text-sm tabular-nums opacity-90">
							<Users className="size-4" aria-hidden /> {plural(club.MemberCount ?? 0, 'member')}
						</span>
					</div>
				</div>
			</section>
			<div className="relative -mt-28 grid gap-10 lg:-mt-36 lg:grid-cols-[minmax(0,1fr)_22rem]">
				<p
					className={cn(
						'max-w-prose text-base whitespace-pre-line md:text-lg',
						!club.Description && 'text-muted-foreground'
					)}
				>
					{club.Description || 'No description.'}
				</p>
				<aside className="grid min-w-0 content-start gap-6">
					<Card>
						<CardHeader>
							<CardTitle>About this club</CardTitle>
						</CardHeader>
						<CardContent>
							<Facts
								items={[
									['Members', (club.MemberCount ?? 0).toLocaleString()],
									['Category', club.Category || 'None'],
									[
										'Started by',
										creator ? (
											<Link key="c" href={`/u/${encodeURIComponent(creator.username)}`}>
												@{creator.username}
											</Link>
										) : (
											'—'
										),
									],
									...(club.CreatedAt
										? ([
												[
													'Created',
													<span key="d" className="inline-flex items-center gap-1.5">
														<CalendarDays className="size-4" aria-hidden />
														{new Date(club.CreatedAt).toLocaleDateString()}
													</span>,
												],
											] as Array<[string, React.ReactNode]>)
										: []),
								]}
							/>
						</CardContent>
					</Card>
				</aside>
			</div>
		</Page>
	)
}

/** A placeholder shaped like the club page. */
function ClubSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-10">
			<Skeleton className={cn(BLEED, 'h-112 rounded-none lg:h-144')} />
			<div className="grid gap-2">
				<Skeleton className="h-6 w-96 max-w-full" />
				<Skeleton className="h-4 w-64 max-w-full" />
			</div>
		</div>
	)
}
