import { Check, Monitor, Moon, Sun } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

import type { ThemeChoice } from '@/lib/theme'

/**
 * The RecFlare logo face (public/brand/nav-mark.png), drawn as a mask so it takes the current
 * text colour: orange on the page, dark ink on the header banner.
 */
export function LogoMark({ className }: { className?: string }) {
	return <span aria-hidden className={cn('brand-mark h-7 shrink-0 text-primary', className)} />
}

export function Wordmark({ staff, className }: { staff?: boolean; className?: string }) {
	return (
		<span
			className={cn(
				'flex items-center gap-2 font-display text-lg font-bold tracking-tight',
				className
			)}
		>
			<LogoMark />
			<span>RecFlare</span>
			{staff ? (
				<Badge variant="outline" className="font-sans font-semibold opacity-80">
					Staff
				</Badge>
			) : null}
		</span>
	)
}

const THEMES: Array<[ThemeChoice, string, typeof Sun]> = [
	['light', 'Light', Sun],
	['dark', 'Dark', Moon],
	['system', 'System', Monitor],
]

export function ThemeToggle({ className }: { className?: string }) {
	const [choice, setChoice] = useTheme()
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon" className={className} aria-label="Theme">
					<Sun className="scale-100 rotate-0 transition-all dark:scale-0 dark:-rotate-90" />
					<Moon className="absolute scale-0 rotate-90 transition-all dark:scale-100 dark:rotate-0" />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				{THEMES.map(([c, label, Icon]) => (
					<DropdownMenuItem key={c} onSelect={() => setChoice(c)}>
						<Icon /> {label}
						{choice === c ? <Check className="ml-auto" /> : null}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
