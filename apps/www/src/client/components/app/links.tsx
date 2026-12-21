import { buttonVariants } from '@/components/ui/button'
import { Link } from '@/lib/router'
import { cn } from '@/lib/utils'

import type { VariantProps } from 'class-variance-authority'
import type { ComponentProps } from 'react'
import type { LinkProps } from '@/lib/router'

export type ButtonVariants = VariantProps<typeof buttonVariants>

/** An in-app link styled as a button. */
export function ButtonLink({ className, variant, size, ...props }: LinkProps & ButtonVariants) {
	return <Link className={cn(buttonVariants({ variant, size }), className)} {...props} />
}

/** An outbound link styled as a button (new tab by default). */
export function ExternalButton({
	className,
	variant,
	size,
	newTab = true,
	...props
}: ComponentProps<'a'> & ButtonVariants & { newTab?: boolean }) {
	return (
		<a
			className={cn(buttonVariants({ variant, size }), className)}
			{...(newTab ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
			{...props}
		/>
	)
}
