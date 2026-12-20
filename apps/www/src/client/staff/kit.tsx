/**
 * The staff site's page kit: one way to lay out every page, all of it composed from shadcn/ui
 * (Card, Item, Field, InputGroup, ButtonGroup, Tabs, Empty…). Rules the pages follow:
 * - a page is a `PageHeader` then `Panel`s, `gap-6` apart;
 * - a table sits in a `flush` Panel (edge to edge, header row tinted);
 * - a setting that applies at once is a Switch in a `SettingsList` row (`SettingSwitch`); inside
 *   a form that is saved with a button, flags are Checkboxes (a dialog's lone on/off may stay a
 *   Switch);
 * - one-line "type a value and act" forms are an `ActionField` (Input + Button, attached);
 * - record forms open in a Sheet, small edits in a Dialog, confirmations in an AlertDialog.
 */
import { ChevronLeft, Search, SlidersHorizontal } from 'lucide-react'
import {
	Children,
	createContext,
	Fragment,
	isValidElement,
	useContext,
	useId,
	useState,
} from 'react'

import { CopyButton } from '@/components/app/data'
import { EmptyState, ErrorText, SuccessText } from '@/components/app/feedback'
import { PageHeader as PlainPageHeader } from '@/components/app/page'
import { LINE_TABS_LIST, LINE_TABS_TRIGGER, LinkTabs } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemSeparator,
	ItemTitle,
} from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { goBack, Link, navigate, useLocation } from '@/lib/router'
import { cn } from '@/lib/utils'

import type { LucideIcon } from 'lucide-react'
import type { ComponentProps, FormEvent, ReactNode } from 'react'
import type { Place } from './routes'

/* ---------- Page ---------- */

/* Page, PageHeader, Section, StatusBadge and CopyButton are the shared blocks;
   the kit re-exports them under the names the staff pages use. */
export { Page, Section as SectionHeading } from '@/components/app/page'
export { StateBadge, StatusBadge as StatusChip, type Tone } from '@/components/app/status'

/** The place the current page is a section of (StaffApp sets it); null on a record's page. */
export const PlaceContext = createContext<{ place: Place; href: string } | null>(null)

/**
 * The top of a staff page. On a section of a place it shows the place's name and its section bar,
 * with the page's own description and actions; elsewhere (a record, a form) it is the plain header.
 */
export function PageHeader({ ...props }: ComponentProps<typeof PlainPageHeader>) {
	const at = useContext(PlaceContext)
	if (!at || props.back) return <PlainPageHeader {...props} />
	const { place, href } = at
	const bar =
		place.sections.length > 1 ? (
			<LinkTabs
				tabs={place.sections.map((s) => ({
					key: s.href,
					href: s.href,
					label: s.label,
				}))}
				active={href}
			/>
		) : null
	return (
		<PlainPageHeader
			{...props}
			title={place.title}
			tabs={
				bar && props.tabs ? (
					<div className="grid min-w-0 gap-3">
						{bar}
						{props.tabs}
					</div>
				) : (
					(bar ?? props.tabs)
				)
			}
		/>
	)
}

/** A Back control: browser Back, or `fallback` when there's no history. */
export function BackButton({ fallback, label = 'Back' }: { fallback: string; label?: string }) {
	return (
		<Button
			variant="ghost"
			size="sm"
			className="-ml-2 w-fit text-muted-foreground"
			onClick={() => goBack(fallback)}
		>
			<ChevronLeft /> {label}
		</Button>
	)
}

/** A link back to a parent page. */
export function BackLink({ href, label }: { href: string; label: string }) {
	return (
		<Button asChild variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground">
			<Link href={href}>
				<ChevronLeft /> {label}
			</Link>
		</Button>
	)
}

/* ---------- Panels ---------- */

/**
 * A titled section (shadcn Card). `action` sits top-right (CardAction); `footer` is a
 * bordered row at the bottom (actions right-aligned). `flush` lets a table or list run edge to
 * edge.
 */
export function Panel({
	title,
	description,
	action,
	footer,
	flush,
	tone,
	className,
	contentClassName,
	children,
}: {
	title?: ReactNode
	description?: ReactNode
	action?: ReactNode
	footer?: ReactNode
	flush?: boolean
	tone?: 'destructive'
	className?: string
	contentClassName?: string
	children?: ReactNode
}) {
	const header = title || description || action
	return (
		<Card
			className={cn(
				'min-w-0 rounded-3xl',
				flush && 'gap-0 overflow-hidden py-0',
				tone === 'destructive' && 'border-destructive/40',
				className
			)}
		>
			{header ? (
				<CardHeader className={cn(flush && 'py-5', !description && 'items-center gap-0')}>
					{title ? (
						<CardTitle className={cn(tone === 'destructive' && 'text-destructive')}>
							{title}
						</CardTitle>
					) : null}
					{description ? <CardDescription>{description}</CardDescription> : null}
					{action ? (
						<CardAction className="flex flex-wrap items-center gap-2">{action}</CardAction>
					) : null}
				</CardHeader>
			) : null}
			{children !== undefined && children !== null && children !== false ? (
				<CardContent
					className={cn(
						flush && 'px-0 [&_tr>*:first-child]:pl-6 [&_tr>*:last-child]:pr-6',
						contentClassName
					)}
				>
					{children}
				</CardContent>
			) : null}
			{footer ? (
				<CardFooter
					className={cn(
						'flex-wrap justify-end gap-2 border-t',
						flush ? 'py-3 [.border-t]:pt-3' : '[.border-t]:pt-6'
					)}
				>
					{footer}
				</CardFooter>
			) : null}
		</Card>
	)
}

/**
 * A Panel that is one form: fields in the body, the submit button bottom-right and the
 * form's error/result bottom-left.
 */
export function FormPanel({
	onSubmit,
	error,
	result,
	submit,
	className,
	...panel
}: {
	onSubmit: () => void
	error?: ReactNode
	result?: ReactNode
	submit: ReactNode
	title?: ReactNode
	description?: ReactNode
	action?: ReactNode
	tone?: 'destructive'
	className?: string
	contentClassName?: string
	children: ReactNode
}) {
	return (
		<form
			className={cn('flex min-w-0 flex-col', className)}
			onSubmit={(e: FormEvent) => {
				e.preventDefault()
				onSubmit()
			}}
		>
			<Panel
				{...panel}
				className="flex-1"
				contentClassName={cn('grid flex-1 content-start gap-4', panel.contentClassName)}
				footer={
					<>
						<div className="mr-auto min-w-0 flex-1">
							<ErrorText>{error}</ErrorText>
							<SuccessText>{result}</SuccessText>
						</div>
						{submit}
					</>
				}
			/>
		</form>
	)
}

/**
 * A list's filters, folded away until they're wanted: the list is what the page is for. `active`
 * (some filter is in the address) keeps them open, so it's clear why rows are missing.
 */
export function FilterPanel({
	active,
	...form
}: Omit<ComponentProps<typeof FormPanel>, 'title'> & { active: boolean }) {
	const [open, setOpen] = useState(active)
	return (
		<div className="grid gap-3">
			<Button
				type="button"
				variant="outline"
				className="w-fit"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<SlidersHorizontal /> {open ? 'Hide filters' : active ? 'Filters (on)' : 'Filters'}
			</Button>
			{open ? <FormPanel {...form} /> : null}
		</div>
	)
}

/** An empty state inside a flush Panel (no second border). */
export function PanelEmpty({ children, icon }: { children: ReactNode; icon?: LucideIcon }) {
	return (
		<EmptyState icon={icon} className="rounded-none border-0">
			{children}
		</EmptyState>
	)
}

/** Padding for loading/error/notes inside a flush Panel. */
export function PanelBody({ children, className }: { children: ReactNode; className?: string }) {
	return <div className={cn('grid gap-3 px-6 py-4', className)}>{children}</div>
}

/* ---------- Settings rows ---------- */

/** A grouped list of setting rows with dividers (shadcn ItemGroup). */
export function SettingsList({ children, className }: { children: ReactNode; className?: string }) {
	const rows = Children.toArray(children).filter(isValidElement)
	return (
		<ItemGroup className={cn('rounded-xl bg-muted/50', className)}>
			{rows.map((row, i) => (
				<Fragment key={row.key ?? i}>
					{i > 0 ? <ItemSeparator /> : null}
					{row}
				</Fragment>
			))}
		</ItemGroup>
	)
}

/** A setting that applies at once: title and description on the left, the switch beside it. */
export function SettingSwitch({
	title,
	description,
	badge,
	checked,
	onCheckedChange,
	disabled,
	loading,
	error,
	className,
}: {
	title: ReactNode
	description?: ReactNode
	badge?: ReactNode
	checked: boolean
	onCheckedChange: (v: boolean) => void
	disabled?: boolean
	/** the state isn't known yet: a placeholder instead of the switch */
	loading?: boolean
	/** the state couldn't be read: the reason instead of the switch */
	error?: string | null
	className?: string
}) {
	const id = useId()
	const off = disabled || loading || !!error
	return (
		<Item size="sm" role="listitem" className={className}>
			<ItemContent>
				<ItemTitle>
					<label htmlFor={id} className={cn(!off && 'cursor-pointer')}>
						{title}
					</label>
					{badge}
				</ItemTitle>
				{description ? (
					<ItemDescription id={`${id}-d`} className="line-clamp-none text-pretty">
						{description}
					</ItemDescription>
				) : null}
				{error ? <ErrorText>{error}</ErrorText> : null}
			</ItemContent>
			<ItemActions>
				{loading ? (
					<Skeleton className="h-[1.15rem] w-8 rounded-full" aria-label="Loading" />
				) : (
					<Switch
						id={id}
						checked={checked}
						onCheckedChange={onCheckedChange}
						disabled={off}
						aria-describedby={description ? `${id}-d` : undefined}
					/>
				)}
			</ItemActions>
		</Item>
	)
}

/** A row with a title, a description and its own actions (buttons, links). */
export function SettingRow({
	title,
	description,
	actions,
	children,
}: {
	title: ReactNode
	description?: ReactNode
	actions?: ReactNode
	children?: ReactNode
}) {
	return (
		<Item size="sm" role="listitem">
			<ItemContent>
				<ItemTitle>{title}</ItemTitle>
				{description ? (
					<ItemDescription className="line-clamp-none text-pretty">{description}</ItemDescription>
				) : null}
				{children}
			</ItemContent>
			{actions ? <ItemActions className="flex-wrap">{actions}</ItemActions> : null}
		</Item>
	)
}

/* ---------- Ids ---------- */

/** A record id in monospace; a click copies it. */
export function IdChip({ id, prefix = '#' }: { id: number | string; prefix?: string }) {
	return (
		<CopyButton value={String(id)} label="Copy id">
			{prefix}
			{id}
		</CopyButton>
	)
}

/* ---------- Forms ---------- */

/** A one-line form: a labelled input with its submit button attached (shadcn ButtonGroup). */
export function ActionField({
	label,
	htmlFor,
	hint,
	input,
	button,
	className,
}: {
	label: ReactNode
	htmlFor: string
	hint?: ReactNode
	input: ReactNode
	button: ReactNode
	className?: string
}) {
	return (
		<Field className={className}>
			<FieldLabel htmlFor={htmlFor}>{label}</FieldLabel>
			<ButtonGroup className="w-full">
				{input}
				{button}
			</ButtonGroup>
			{hint ? <FieldDescription className="text-xs">{hint}</FieldDescription> : null}
		</Field>
	)
}

/**
 * A search box (shadcn InputGroup with a search icon) and its button; `children` are filters
 * shown after it on the same row.
 */
export function SearchForm({
	value,
	onChange,
	onSubmit,
	placeholder,
	label = 'Search',
	submitLabel = 'Search',
	pending,
	children,
	className,
}: {
	value: string
	onChange: (v: string) => void
	onSubmit: () => void
	placeholder: string
	label?: string
	submitLabel?: ReactNode
	pending?: boolean
	children?: ReactNode
	className?: string
}) {
	return (
		<form
			role="search"
			className={cn('flex flex-wrap items-center gap-2', className)}
			onSubmit={(e: FormEvent) => {
				e.preventDefault()
				onSubmit()
			}}
		>
			<ButtonGroup className="min-w-64 flex-1 sm:max-w-xl">
				<InputGroup>
					<InputGroupAddon>
						<Search />
					</InputGroupAddon>
					<InputGroupInput
						aria-label={label}
						placeholder={placeholder}
						value={value}
						onChange={(e) => onChange(e.target.value)}
					/>
				</InputGroup>
				<Button type="submit" variant="outline" disabled={pending}>
					{submitLabel}
				</Button>
			</ButtonGroup>
			{children}
		</form>
	)
}

/* ---------- Records ---------- */

/* ---------- Tabs in the URL ---------- */

/** The `?tab=` of the current URL, when it's one of `keys`; else `fallback`. */
export function useTabParam<K extends string>(keys: readonly K[], fallback: K): K {
	const { query } = useLocation()
	const t = query.get('tab')
	return keys.includes(t as K) ? (t as K) : fallback
}

/** `?tab=` tabs: each switch replaces the URL (Back leaves the page, not the tab). */
export function QueryTabs<K extends string>({
	tabs,
	active,
	fallback,
	className,
}: {
	tabs: Array<[K, ReactNode]>
	active: K
	fallback: K
	className?: string
}) {
	const { pathname, query } = useLocation()
	const go = (k: string) => {
		const p = new URLSearchParams(query)
		if (k === fallback) p.delete('tab')
		else p.set('tab', k)
		const s = p.toString()
		navigate(`${pathname}${s ? `?${s}` : ''}`, { replace: true })
	}
	return (
		<Tabs value={active} onValueChange={go} className={cn('min-w-0 max-w-full', className)}>
			<TabsList className={LINE_TABS_LIST}>
				{tabs.map(([k, label]) => (
					<TabsTrigger key={k} value={k} className={LINE_TABS_TRIGGER}>
						{label}
					</TabsTrigger>
				))}
			</TabsList>
		</Tabs>
	)
}
