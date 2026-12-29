import { Globe, Lock, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { ConfirmButton } from '@/components/app/confirm'
import { ErrorText, SuccessText } from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'

/**
 * The photo owner's own controls (ported from the previous client's photo page): make it private or public
 * with `POST {api}/api/images/v2/modifyaccessibility` `{ImageName, Accessibility}` (refused when
 * moderation has locked its privacy), and delete it with `POST {api}/api/images/v1/deletesaved`
 * `{ImageName}`, after a confirm. `accessibility` is 1 for public, anything else private.
 */
export function PhotoOwnerActions({
	imageName,
	accessibility,
	locked = false,
	onAccessibility,
	onDeleted,
}: {
	imageName: string
	accessibility: number | undefined
	/** moderation has fixed its privacy: the owner can't change it */
	locked?: boolean
	onAccessibility: (accessibility: number) => void
	onDeleted: () => void
}) {
	const { hosts } = useConfig()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const isPublic = accessibility === 1

	const toggle = async () => {
		if (pending) return
		const next = isPublic ? 0 : 1
		setPending(true)
		setError(null)
		setDone(null)
		try {
			await call(`${hosts.api}/api/images/v2/modifyaccessibility`, {
				auth: true,
				body: { json: { ImageName: imageName, Accessibility: next } },
			})
			onAccessibility(next)
			setDone(next === 1 ? 'Anyone can see this photo now.' : 'Only you can see this photo now.')
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	return (
		<div className="grid gap-2">
			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					size="sm"
					variant="outline"
					disabled={pending || locked}
					onClick={() => void toggle()}
				>
					{pending ? <Spinner aria-hidden /> : isPublic ? <Lock /> : <Globe />}
					{isPublic ? 'Make private' : 'Make public'}
				</Button>
				<ConfirmButton
					label={
						<>
							<Trash2 /> Delete
						</>
					}
					title="Delete this photo?"
					description="It's removed from your profile, its room and every feed. This can't be undone."
					confirmLabel="Delete photo"
					pendingLabel="Deleting…"
					onConfirm={async () => {
						await call(`${hosts.api}/api/images/v1/deletesaved`, {
							auth: true,
							body: { json: { ImageName: imageName } },
						})
						onDeleted()
					}}
				/>
			</div>
			{locked ? (
				<p className="text-xs text-muted-foreground">
					A moderator has locked who can see this photo.
				</p>
			) : null}
			<ErrorText>{error}</ErrorText>
			<SuccessText>{done}</SuccessText>
		</div>
	)
}

/** Staff takedown of a photo, after a confirm. `api` checks the token's role and audits it. */
export function StaffDeletePhotoButton({
	imageName,
	onDeleted,
}: {
	imageName: string
	onDeleted: () => void
}) {
	const { hosts } = useConfig()
	return (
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
					body: { json: { ImageName: imageName } },
				})
				onDeleted()
			}}
		/>
	)
}
