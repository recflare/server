import { useEffect, useState } from 'react'

import { Tip } from '@/components/app/data'
import { ErrorText } from '@/components/app/feedback'
import { type ButtonVariants } from '@/components/app/links'
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { messageOf } from '@/lib/api'

import type { ReactNode } from 'react'

/**
 * A button that asks first: an AlertDialog naming the target and consequence;
 * the confirming button is on the right; the dialog stays open while the call runs and shows a
 * refusal inside it.
 */

export function ConfirmButton({
	label,
	title,
	description,
	confirmLabel,
	pendingLabel,
	dismissLabel,
	onConfirm,
	variant = 'outline',
	confirmVariant = 'destructive',
	size = 'sm',
	disabled,
	confirmDisabled,
	children,
	'aria-label': ariaLabel,
	tooltip,
}: {
	label: ReactNode
	title: ReactNode
	description: ReactNode
	confirmLabel: string
	pendingLabel?: string
	/** the button that closes without acting (default "Cancel") */
	dismissLabel?: string
	onConfirm: () => Promise<unknown>
	variant?: ButtonVariants['variant']
	confirmVariant?: ButtonVariants['variant']
	size?: ButtonVariants['size']
	disabled?: boolean
	/** holds the confirming button back while the dialog is open (e.g. until a name is typed) */
	confirmDisabled?: boolean
	children?: ReactNode
	/** a name for an icon-only trigger */
	'aria-label'?: string
	/** hover text for the trigger (icon-only triggers need one) */
	tooltip?: string
}) {
	const [open, setOpen] = useState(false)
	const trigger = (
		<Button
			type="button"
			variant={variant}
			size={size}
			disabled={disabled}
			aria-label={ariaLabel}
			onClick={() => setOpen(true)}
		>
			{label}
		</Button>
	)
	return (
		<>
			{tooltip ? <Tip content={tooltip}>{trigger}</Tip> : trigger}
			<ConfirmDialog
				open={open}
				onOpenChange={setOpen}
				title={title}
				description={description}
				confirmLabel={confirmLabel}
				pendingLabel={pendingLabel}
				dismissLabel={dismissLabel}
				confirmVariant={confirmVariant}
				confirmDisabled={confirmDisabled}
				onConfirm={onConfirm}
			>
				{children}
			</ConfirmDialog>
		</>
	)
}

/**
 * The same AlertDialog, opened by the caller (a menu item, say). `confirmDisabled` holds the
 * confirming button back (e.g. until the username is typed).
 */
export function ConfirmDialog({
	open,
	onOpenChange,
	title,
	description,
	confirmLabel,
	pendingLabel,
	dismissLabel = 'Cancel',
	onConfirm,
	confirmVariant = 'destructive',
	confirmDisabled,
	children,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	title: ReactNode
	description: ReactNode
	confirmLabel: string
	pendingLabel?: string
	dismissLabel?: string
	onConfirm: () => Promise<unknown>
	confirmVariant?: ButtonVariants['variant']
	confirmDisabled?: boolean
	children?: ReactNode
}) {
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	useEffect(() => {
		if (open) setError(null)
	}, [open])
	return (
		<AlertDialog open={open} onOpenChange={(v) => !pending && onOpenChange(v)}>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>{title}</AlertDialogTitle>
					<AlertDialogDescription render={<div />}>{description}</AlertDialogDescription>
				</AlertDialogHeader>
				{children}
				<ErrorText>{error}</ErrorText>
				<AlertDialogFooter>
					<AlertDialogCancel disabled={pending}>{dismissLabel}</AlertDialogCancel>
					<AlertDialogAction
						variant={confirmVariant}
						disabled={pending || confirmDisabled}
						onClick={async (e) => {
							// stay open while the call runs, and show a refusal inside the dialog
							e.preventDefault()
							setPending(true)
							setError(null)
							try {
								await onConfirm()
								onOpenChange(false)
							} catch (err) {
								setError(messageOf(err))
							} finally {
								setPending(false)
							}
						}}
					>
						{pending ? <Spinner /> : null}
						{pending ? (pendingLabel ?? 'Working…') : confirmLabel}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	)
}
