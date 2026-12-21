import { useId } from 'react'

import { Checkbox } from '@/components/ui/checkbox'
import { Field, FieldContent, FieldDescription, FieldLabel } from '@/components/ui/field'
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'

/**
 * A labelled control with an optional description (shadcn FieldLabel/FieldDescription). Sizes to
 * its control, so it sits in flex rows as well as form columns.
 */
export function LabeledField({
	label,
	hint,
	children,
	className,
	htmlFor,
}: {
	label: ReactNode
	hint?: ReactNode
	children: ReactNode
	className?: string
	htmlFor?: string
}) {
	return (
		<div data-slot="field" className={cn('grid content-start gap-2', className)}>
			<FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
			{children}
			{hint ? <FieldDescription className="text-xs">{hint}</FieldDescription> : null}
		</div>
	)
}

/** A checkbox with its label and description. */
export function CheckRow({
	label,
	hint,
	checked,
	onCheckedChange,
	disabled,
}: {
	label: ReactNode
	hint?: ReactNode
	checked: boolean
	onCheckedChange: (v: boolean) => void
	disabled?: boolean
}) {
	const id = useId()
	return (
		<Field orientation="horizontal" className="items-start gap-3">
			<Checkbox
				id={id}
				checked={checked}
				onCheckedChange={(v) => onCheckedChange(v === true)}
				disabled={disabled}
			/>
			<FieldContent>
				<FieldLabel htmlFor={id}>{label}</FieldLabel>
				{hint ? <FieldDescription className="text-xs">{hint}</FieldDescription> : null}
			</FieldContent>
		</Field>
	)
}
