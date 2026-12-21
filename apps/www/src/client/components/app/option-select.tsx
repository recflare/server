import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'

/**
 * A shadcn Select over a fixed list of `[value, label]` options. The trigger takes `id` (so a
 * `<label htmlFor>` names it) or `aria-label`. Radix can't use `''` as a value: give "any"-style
 * options a real value (e.g. `'any'`) and map it at the call site.
 */
export function OptionSelect<V extends string>({
	id,
	value,
	onValueChange,
	options,
	className,
	placeholder,
	disabled,
	size,
	'aria-label': ariaLabel,
}: {
	id?: string
	value: V
	onValueChange: (v: V) => void
	options: ReadonlyArray<readonly [V, string]>
	className?: string
	placeholder?: string
	disabled?: boolean
	size?: 'sm' | 'default'
	'aria-label'?: string
}) {
	return (
		<Select value={value} onValueChange={(v) => onValueChange(v as V)} disabled={disabled}>
			<SelectTrigger id={id} aria-label={ariaLabel} size={size} className={cn('w-full', className)}>
				<SelectValue placeholder={placeholder} />
			</SelectTrigger>
			<SelectContent>
				{options.map(([v, label]) => (
					<SelectItem key={v} value={v}>
						{label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	)
}
