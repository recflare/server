import { ImageIcon, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { ConfirmButton } from '@/components/app/confirm'
import { EmptyState, ErrorState, SuccessText } from '@/components/app/feedback'
import { ButtonLink } from '@/components/app/links'
import { Page } from '@/components/app/page'
import { PhotoOwnerActions } from '@/components/photo-actions'
import { PhotoFeedSkeleton, RecordFeed } from '@/components/photo-feed'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { ApiError, call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { useResource } from '@/lib/hooks'
import { useLocation } from '@/lib/router'
import { useSession } from '@/lib/session'

import type { ImageRecord } from '@/components/photo-feed'

/** `GET {api}/api/images/v6/<id>`: the raw saved image, as much of it as this page reads. */
export interface PageImage extends ImageRecord {
	Id: number
	ImageName: string
	Accessibility: number
	PlayerId: number
	/** moderation has fixed its privacy: the owner can't change it */
	AccessibilityLocked?: boolean
}

function asPageImage(v: unknown): PageImage | null {
	if (!v || typeof v !== 'object') return null
	const i = v as PageImage
	return typeof i.Id === 'number' && typeof i.ImageName === 'string' ? i : null
}

/**
 * `/image/<id>`: one photo (the game's share link). Sent with the session token when there is one:
 * the route serves a private photo to the player who took it and to staff; anyone else gets the
 * same 404 as an unknown id. The player who took it can make it private or public and delete it.
 */
export function ImagePage({ id }: { id: number }) {
	const { hosts } = useConfig()
	const { session } = useSession()
	const { pathname } = useLocation()
	const signedIn = session.status === 'signedIn'
	const me = session.status === 'signedIn' ? session.account.accountId : null
	const staff = session.status === 'signedIn' && session.roles.staff
	const [deleted, setDeleted] = useState(false)
	const res = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/images/v6/${id}`, { auth: signedIn || undefined, signal })
				.then(asPageImage)
				.catch((e: unknown) => {
					if (e instanceof ApiError && e.status === 404) return null
					throw e
				}),
		[id, signedIn],
		session.status !== 'unknown'
	)

	if (deleted)
		return (
			<Page>
				<SuccessText>The photo was deleted.</SuccessText>
				<div>
					<ButtonLink href="/account/photos" variant="outline">
						Your photos
					</ButtonLink>
				</div>
			</Page>
		)
	if (session.status === 'unknown' || (res.loading && !res.data))
		return (
			<Page className="mx-auto w-full max-w-2xl">
				<PhotoFeedSkeleton cards={1} />
			</Page>
		)
	if (res.error)
		return <ErrorState title="Couldn't load this photo" error={res.error} onRetry={res.reload} />
	const img = res.data ?? null
	const mine = !!img && img.PlayerId === me
	// the route already refuses a private photo to anyone else; checked again here
	if (!img || !(mine || staff || img.Accessibility === 1))
		return <EmptyState icon={ImageIcon}>This photo is private or doesn't exist.</EmptyState>
	return (
		<Page className="mx-auto w-full max-w-2xl">
			<RecordFeed records={[img]} next={pathname} empty="There's no photo here." />
			{mine ? (
				<Card>
					<CardHeader>
						<CardTitle>Your photo</CardTitle>
						<CardDescription>
							{img.Accessibility === 1
								? 'Anyone can see it.'
								: 'Only you can see it. Make it public to share it.'}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<PhotoOwnerActions
							imageName={img.ImageName}
							accessibility={img.Accessibility}
							locked={img.AccessibilityLocked === true}
							onAccessibility={(a) => res.set({ ...img, Accessibility: a })}
							onDeleted={() => setDeleted(true)}
						/>
					</CardContent>
				</Card>
			) : staff ? (
				<Card className="border-dashed">
					<CardHeader>
						<CardTitle>Delete photo</CardTitle>
						<CardDescription>
							Staff only. Private photos are visible to staff, so this works on those too.
						</CardDescription>
					</CardHeader>
					<CardContent>
						{/* cosmetic: `api` checks the token's role on the delete itself */}
						<ConfirmButton
							label={
								<>
									<Trash2 /> Delete photo
								</>
							}
							title="Delete this photo?"
							description="It's removed from its owner's profile, its room and every feed. This can't be undone."
							confirmLabel="Delete photo"
							pendingLabel="Deleting…"
							onConfirm={async () => {
								await call(`${hosts.api}/api/images/v1/deletesaved`, {
									auth: true,
									body: { json: { ImageName: img.ImageName } },
								})
								setDeleted(true)
							}}
						/>
					</CardContent>
				</Card>
			) : null}
		</Page>
	)
}
