import { type ReactNode } from 'react'

import { ConfirmButton } from '@/components/app/confirm'
import { Tip } from '@/components/app/data'
import { call } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { useNames } from '@/lib/names'
import { Link } from '@/lib/router'

import type { ButtonVariants } from '@/components/app/links'
import type { Body } from '@/lib/api'
import type { PlayerSummary } from '@/lib/names'

/** A call to the www staff API (same origin, authed). */
export function staffCall<T = Record<string, unknown>>(
	path: string,
	opts: { method?: string; json?: unknown; multipart?: FormData; signal?: AbortSignal } = {}
): Promise<T> {
	let body: Body | undefined
	if (opts.multipart) body = { multipart: opts.multipart }
	else if (opts.json !== undefined) body = { json: opts.json }
	return call<T>(`/api/staff${path}`, {
		method: opts.method ?? (body ? 'POST' : 'GET'),
		auth: true,
		body,
		signal: opts.signal,
	})
}

/** `@username` (id as a tooltip) or `#id`, linking to the player's moderation history. */
export function PlayerLink({
	id,
	person,
	link = true,
}: {
	id: number | null | undefined
	person?: { username?: string | null } | PlayerSummary
	link?: boolean
}) {
	if (id === null || id === undefined) return <span className="text-muted-foreground">unknown</span>
	const label = person?.username ? `@${person.username}` : `#${id}`
	const inner = <span title={`#${id}`}>{label}</span>
	if (!link) return inner
	return (
		<Tip content={`#${id}`}>
			<Link href={`/players/${id}?tab=moderation`}>{label}</Link>
		</Tip>
	)
}

/** Names for a table's ids (bulk lookup, merged), as a lookup function. */
export function useStaffNames(ids: Array<number | null | undefined>) {
	const { hosts } = useConfig()
	return useNames(hosts.accounts, ids)
}

/** The confirm button now lives with the shared blocks. */
export { ConfirmButton } from '@/components/app/confirm'

/**
 * A confirm button for a staff action: the dialog says what will happen, and the action runs on
 * confirm (the server audits it). `children` adds extra controls to the dialog.
 */
export function ActionButton({
	label,
	title,
	description,
	confirmLabel,
	variant,
	confirmVariant,
	disabled,
	size,
	run,
	children,
	'aria-label': ariaLabel,
}: {
	label: ReactNode
	title: ReactNode
	description: ReactNode
	confirmLabel: string
	variant?: ButtonVariants['variant']
	confirmVariant?: ButtonVariants['variant']
	disabled?: boolean
	size?: ButtonVariants['size']
	run: () => Promise<unknown>
	children?: ReactNode
	'aria-label'?: string
}) {
	return (
		<ConfirmButton
			label={label}
			variant={variant}
			confirmVariant={confirmVariant}
			size={size}
			aria-label={ariaLabel}
			title={title}
			description={description}
			confirmLabel={confirmLabel}
			pendingLabel="Saving…"
			disabled={disabled}
			onConfirm={async () => {
				await run()
			}}
		>
			{children}
		</ConfirmButton>
	)
}

/** The `match` service: from `/api/config`, else guessed from `api` (`https://api.x` → `https://match.x`). */
export function matchHostOf(hosts: { api: string; match: string }): string {
	return hosts.match || hosts.api.replace(/(\/\/(?:[^/]*\.)?)api\./, '$1match.')
}
