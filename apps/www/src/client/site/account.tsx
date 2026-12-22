import {
	AtSign,
	Bot,
	CalendarDays,
	ChevronLeft,
	ChevronRight,
	DoorOpen,
	Gift,
	Hammer,
	Image as ImageIcon,
	Images,
	KeyRound,
	Layers,
	Mail,
	MessageCircle,
	NotebookPen,
	Puzzle,
	Shield,
	ShieldCheck,
	Shirt,
	Star,
	Trash2,
	Upload,
	UserPen,
	UserRound,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { PlayerAvatar, Tip } from '@/components/app/data'
import {
	Callout,
	EmptyState,
	ErrorState,
	ErrorText,
	Loading,
	SuccessText,
} from '@/components/app/feedback'
import { Page } from '@/components/app/page'
import { StatusBadge } from '@/components/app/status'
import { PublicLayout, useActiveInView } from '@/components/layout'
import { Frame, PhotoGrid } from '@/components/media'
import { PhotoOwnerActions } from '@/components/photo-actions'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { call, messageOf } from '@/lib/api'
import { isJpegOrPng } from '@/lib/badge'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { cn, localDate, roomName } from '@/lib/format'
import { useDocumentTitle, useResource } from '@/lib/hooks'
import { accessibilityLabel } from '@/lib/labels'
import { roomHref } from '@/lib/links'
import { Link, navigate } from '@/lib/router'
import { accountName, useSession, useSignedIn } from '@/lib/session'

import {
	BioForm,
	DeleteAccountSection,
	DisplayNameForm,
	EmbedCancel,
	EmbedProvider,
	SettingsCard,
	ShowcaseSection,
	TwoFactorSection,
	useEmbed,
} from './account-settings'
import { BenefitsPanel } from './benefits'
import { EditEvent, MyEvents, NewEvent } from './event-edit'
import { InventionEdit } from './invention-edit'
import { MyInventions } from './inventions'
import { MessagesSection } from './messages'
import { MyItems, useItemSets } from './my-items'
import { toGridPhotos } from './profile'
import { ProfileSection } from './profile-banner'
import { cleanCode, CodeField, readPendingEmail } from './recover'
import { statsLine } from './room'
import { RoomieSection } from './roomie'
import { ShirtMakerSection } from './shirt-maker'
import { StudioAccessCard } from './studio-access'

import type { LucideIcon } from 'lucide-react'
import type { FormEvent, ReactNode } from 'react'
import type { Embed } from './account-settings'
import type { PendingEmail } from './recover'
import type { Room } from './rooms'

/**
 * The signed-in part of the site is one dashboard, **Account**: you (profile, messages, sign-in) and
 * what you make (rooms, items, inventions, Studio access). The menu lists its sections. A section
 * with a `row` is one setting that opens in place, under its row on that page's list; its own
 * address shows the page with the row already open. A section with a `parent` is a page opened from
 * its parent's page and left with Back.
 */
type Space = 'account'

type Section =
	| 'profile'
	| 'displayname'
	| 'bio'
	| 'showcase'
	| 'photos'
	| 'messages'
	| 'security'
	| 'username'
	| 'email'
	| 'password'
	| 'twofactor'
	| 'delete'
	| 'benefits'
	| 'roomie'
	| 'rooms'
	| 'events'
	| 'items'
	| 'my-items'
	| 'shirt'
	| 'inventions'
	| 'studio'

interface SectionSpec {
	key: Section
	space: Space
	href: string
	label: string
	icon: LucideIcon
	description: string
	/** a page opened from this section's page, not from the menu */
	parent?: Section
	/** a setting that opens in place on this page, not a page of its own */
	row?: 'profile' | 'security'
}

const SECTIONS: SectionSpec[] = [
	{
		key: 'profile',
		space: 'account',
		href: '/account',
		label: 'Profile',
		icon: UserRound,
		description: 'How other players see you.',
	},
	{
		key: 'displayname',
		space: 'account',
		href: '/account/display-name',
		row: 'profile',
		label: 'Display name',
		icon: UserPen,
		description: 'The name players see. Your sign-in username stays the same.',
	},
	{
		key: 'bio',
		space: 'account',
		href: '/account/bio',
		row: 'profile',
		label: 'Bio',
		icon: NotebookPen,
		description: 'A few words for your profile.',
	},
	{
		key: 'showcase',
		space: 'account',
		href: '/account/showcase',
		row: 'profile',
		label: 'Showcased rooms',
		icon: Star,
		description: 'Pick up to five rooms to show on your profile.',
	},
	{
		key: 'photos',
		space: 'account',
		href: '/account/photos',
		label: 'My photos',
		icon: Images,
		description: 'Open a photo to make it private, public or delete it.',
	},
	{
		key: 'messages',
		space: 'account',
		href: '/account/messages',
		label: 'Messages',
		icon: MessageCircle,
		description: 'Your in-game conversations.',
	},
	{
		key: 'security',
		space: 'account',
		href: '/account/security',
		label: 'Sign-in and security',
		icon: ShieldCheck,
		description: 'How you sign in and get back in.',
	},
	{
		key: 'username',
		space: 'account',
		href: '/account/username',
		row: 'security',
		label: 'Username',
		icon: AtSign,
		description: 'The @name you sign in with. Players see it too.',
	},
	{
		key: 'email',
		space: 'account',
		href: '/account/email',
		row: 'security',
		label: 'Email',
		icon: Mail,
		description: 'How you get back in if you forget your password.',
	},
	{
		key: 'password',
		space: 'account',
		href: '/account/password',
		row: 'security',
		label: 'Password',
		icon: KeyRound,
		description: 'Change the password you sign in with.',
	},
	{
		key: 'twofactor',
		space: 'account',
		href: '/account/two-factor',
		row: 'security',
		label: 'Two-factor sign-in',
		icon: ShieldCheck,
		description: 'A second code when you sign in, in game and here.',
	},
	{
		key: 'delete',
		space: 'account',
		href: '/account/delete',
		row: 'security',
		label: 'Delete account',
		icon: Trash2,
		description: 'Mark your account for deletion.',
	},
	{
		key: 'benefits',
		space: 'account',
		href: '/account/benefits',
		label: 'Link Discord',
		icon: Gift,
		description: 'Link your Discord to carry your server roles into the game.',
	},
	{
		key: 'roomie',
		space: 'account',
		href: '/account/roomie',
		label: 'Roomie AI',
		icon: Bot,
		description: 'Turn Roomie on in the game and give it a voice with your own OpenAI key.',
	},
	{
		key: 'rooms',
		space: 'account',
		href: '/account/rooms',
		label: 'Rooms',
		icon: DoorOpen,
		description: "Every room you made, unpublished ones included. Your dorm isn't listed.",
	},
	{
		key: 'events',
		space: 'account',
		href: '/account/events',
		label: 'Events',
		icon: CalendarDays,
		description: 'Events you host. Players RSVP on the event page.',
	},
	{
		key: 'items',
		space: 'account',
		href: '/account/items',
		label: 'Avatar items',
		icon: Shirt,
		description: 'Make something players can wear.',
	},
	{
		key: 'shirt',
		space: 'account',
		href: '/account/shirt',
		parent: 'items',
		label: 'Shirt maker',
		icon: Shirt,
		description: 'Put a picture on a shirt and wear it right away.',
	},
	{
		key: 'my-items',
		space: 'account',
		href: '/account/my-items',
		label: 'My items',
		icon: Layers,
		description: 'View your avatar items and link recolors and matching pieces in the store.',
	},
	{
		key: 'inventions',
		space: 'account',
		href: '/account/inventions',
		label: 'Inventions',
		icon: Puzzle,
		description: 'Inventions you saved in game. They stay private until you publish them there.',
	},
	{
		key: 'studio',
		space: 'account',
		href: '/account/studio',
		label: 'Studio access',
		icon: Hammer,
		description: 'What your account can build and upload in RecFlare Studio.',
	},
]

/** The sections of what you make: the menu lists them under a divider, after the account's own. */
const CREATOR: Section[] = ['rooms', 'events', 'items', 'my-items', 'inventions', 'studio']

const HOME: Record<Space, Section> = { account: 'profile' }

/**
 * What an `/account/<x>` path shows (unknown → the profile): the page, and for the address of a
 * setting (`/account/bio`) the row to open on it. A setting is found by its address or its key.
 */
export function resolveSection(
	space: Space,
	raw: string,
	benefitsEnabled: boolean
): { section: Section; open: Section | null } {
	// a section's path segment is its href's last part, which is not always its key
	const hit = SECTIONS.find(
		(s) => s.space === space && (s.href === `/${space}/${raw}` || (s.row && s.key === raw))
	)
	if (!hit || (hit.key === 'benefits' && !benefitsEnabled))
		return { section: HOME[space], open: null }
	return hit.row ? { section: hit.row, open: hit.key } : { section: hit.key, open: null }
}

/** Which page an `/account/<x>` path shows. */
export const spaceSection = (space: Space, raw: string, benefitsEnabled: boolean): Section =>
	resolveSection(space, raw, benefitsEnabled).section

export const accountSection = (raw: string, benefitsEnabled: boolean) =>
	spaceSection('account', raw, benefitsEnabled)

export function AccountPage({
	space = 'account',
	section: raw,
	threadId = null,
	inventionId = null,
	eventRef = null,
}: {
	space?: Space
	section: string
	/** the open conversation, on the Messages section */
	threadId?: number | null
	/** the invention open for editing, on the Inventions section */
	inventionId?: number | null
	/** the event open on the Events section: `'new'` for the create form */
	eventRef?: 'new' | number | null
}) {
	const config = useConfig()
	const { session } = useSession()
	useEffect(() => {
		if (session.status !== 'signedOut') return
		// Create and Studio's own button lead here signed out: come back after signing in
		const next = encodeURIComponent(window.location.pathname)
		navigate(`/login?next=${next}`, {
			replace: true,
		})
	}, [session.status, space])
	useDocumentTitle('RecFlare, Account dashboard')
	const { section, open } = resolveSection(space, raw, config.benefitsEnabled)
	const itemSets = useItemSets(session.status === 'signedIn' ? session.account.accountId : null)
	const menuRow = useActiveInView<HTMLElement>(`${session.status} ${section}`)
	if (session.status !== 'signedIn') return <Loading />

	const meta = SECTIONS.find((s) => s.key === section)!
	const editing = section === 'inventions' && inventionId !== null
	const eventPage = section === 'events' && eventRef !== null
	const parent = SECTIONS.find((s) => s.key === meta.parent)
	const entries = SECTIONS.filter(
		(s) =>
			s.space === space &&
			!s.parent &&
			!s.row &&
			!(s.key === 'benefits' && !config.benefitsEnabled) &&
			!(s.key === 'my-items' && !itemSets.data)
	)
	const accountEntries = entries.filter((s) => !CREATOR.includes(s.key))
	const creatorEntries = entries.filter((s) => CREATOR.includes(s.key))
	const profileHref = `/u/${encodeURIComponent(session.account.username)}`
	const itemClass = (active: boolean) =>
		cn(
			'inline-flex shrink-0 items-center gap-3 rounded-full px-4 py-2 text-sm font-medium no-underline transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:rounded-xl lg:px-3 [&_svg]:size-4',
			active
				? 'bg-primary/15 text-primary'
				: 'text-muted-foreground hover:bg-muted hover:text-foreground'
		)
	const menuLink = (item: SectionSpec) => {
		const active = item.key === section || item.key === meta.parent
		return (
			<Link
				key={item.href}
				href={item.href}
				aria-current={active ? 'page' : undefined}
				className={itemClass(active)}
			>
				<item.icon aria-hidden /> {item.label}
			</Link>
		)
	}
	return (
		<PublicLayout>
			<div className="grid gap-x-10 gap-y-6 pt-2 md:pt-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
				<aside className="grid min-w-0 content-start gap-3 lg:sticky lg:top-24 lg:self-start lg:rounded-3xl lg:bg-card lg:p-3">
					<p className="hidden px-3 pt-2 font-display text-xl font-bold tracking-tight lg:block">
						Account dashboard
					</p>
					<nav
						ref={menuRow}
						aria-label="Account dashboard"
						className="-mx-4 flex gap-1 overflow-x-auto px-4 [scrollbar-width:none] lg:mx-0 lg:grid lg:gap-0.5 lg:overflow-visible lg:px-0 [&::-webkit-scrollbar]:hidden"
					>
						{accountEntries.map(menuLink)}
						<div
							role="separator"
							className="mx-1 w-px self-stretch bg-border lg:mx-0 lg:my-2 lg:h-px lg:w-auto lg:self-auto"
						/>
						<p className="hidden px-3 pb-1 text-xs font-semibold tracking-wide text-muted-foreground uppercase lg:block">
							Creator
						</p>
						{creatorEntries.map(menuLink)}
						{session.roles.staff ? (
							<a href={`${config.hosts.admin}/`} className={itemClass(false)}>
								<Shield aria-hidden /> Staff site
							</a>
						) : null}
					</nav>
				</aside>
				<Page className="gap-8">
					<header className="grid gap-4">
						{editing || eventPage ? (
							<Link
								href={meta.href}
								className="-ml-1 inline-flex w-fit items-center gap-1 rounded-full text-sm font-medium text-muted-foreground no-underline outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
							>
								<ChevronLeft className="size-4" aria-hidden /> {meta.label}
							</Link>
						) : null}
						{parent ? (
							<Link
								href={parent.href}
								className="-ml-1 inline-flex w-fit items-center gap-1 rounded-full text-sm font-medium text-muted-foreground no-underline outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
							>
								<ChevronLeft className="size-4" aria-hidden /> {parent.label}
							</Link>
						) : null}
						<div className="flex flex-wrap items-end justify-between gap-4">
							<div className="grid gap-2">
								<h1 className="text-4xl leading-none font-extrabold tracking-tighter sm:text-5xl">
									{editing
										? 'Edit invention'
										: eventPage
											? eventRef === 'new'
												? 'Create event'
												: 'Edit event'
											: meta.label}
								</h1>
								<p className="max-w-prose text-muted-foreground">
									{editing
										? 'Change how it shows up for other players.'
										: eventPage
											? eventRef === 'new'
												? 'Set up a get-together in one of your rooms, or any public room.'
												: 'Change it, or cancel it.'
											: meta.description}
								</p>
							</div>
							{section === 'profile' ? (
								<Button asChild variant="outline">
									<Link href={profileHref}>
										<UserRound /> View my profile
									</Link>
								</Button>
							) : null}
						</div>
					</header>
					{section === 'profile' ? (
						<>
							<IdentityCard />
							<ProfileRows key={raw} initial={open} />
							<ProfileSection />
						</>
					) : null}
					{section === 'security' ? <SecurityRows key={raw} initial={open} /> : null}
					{section === 'items' ? <ItemMakers /> : null}
					{section === 'my-items' ? <MyItems sets={itemSets} /> : null}
					{section === 'rooms' ? <MyRooms /> : null}
					{section === 'messages' ? <MessagesSection threadId={threadId} /> : null}
					{section === 'inventions' && inventionId === null ? <MyInventions /> : null}
					{editing ? <InventionEdit key={inventionId} id={inventionId} /> : null}
					{section === 'events' && eventRef === null ? <MyEvents /> : null}
					{eventRef === 'new' ? <NewEvent /> : null}
					{typeof eventRef === 'number' ? <EditEvent key={eventRef} id={eventRef} /> : null}
					{section === 'photos' ? <MyPhotos /> : null}
					{section === 'roomie' ? <RoomieSection /> : null}
					{section === 'shirt' ? <ShirtMakerSection /> : null}
					{section === 'benefits' ? <BenefitsPanel /> : null}
					{section === 'studio' ? <StudioAccessCard /> : null}
				</Page>
			</div>
		</PublicLayout>
	)
}

/** One grouped list of settings. Its rows open in place. */
function RowList({ children }: { children: ReactNode }) {
	return <ul className="grid divide-y overflow-hidden rounded-3xl bg-card">{children}</ul>
}

/** Which setting of a page is open: one at a time, and a setting's own address opens its row. */
function useOpenRow(initial: Section | null) {
	const [open, setOpen] = useState<Section | null>(initial)
	return {
		open,
		toggle: (key: Section) => setOpen((now) => (now === key ? null : key)),
		close: (key: Section) => setOpen((now) => (now === key ? null : now)),
	}
}
type OpenRow = ReturnType<typeof useOpenRow>

/** The first field of a form that is ready to type in. */
const FIRST_FIELD =
	'input:not([disabled]), textarea:not([disabled]), button[role="combobox"]:not([disabled])'

/**
 * One setting: a row showing what it is set to now, and under it, once opened, its form. The form
 * saves with its own request; this only holds it. Esc, Cancel and a save collapse the row.
 */
function SettingRow({
	to,
	value,
	danger,
	rows,
	onSaved,
	children,
}: {
	to: Section
	value?: string
	danger?: boolean
	rows: OpenRow
	/** a save's new value, for a row that shows one the session doesn't hold */
	onSaved?: (value?: string) => void
	children: ReactNode
}) {
	const spec = SECTIONS.find((s) => s.key === to)!
	const open = rows.open === to
	const item = useRef<HTMLLIElement>(null)
	const header = useRef<HTMLButtonElement>(null)
	const panel = useRef<HTMLDivElement>(null)
	const panelId = `setting-${to}`

	useEffect(() => {
		if (!open) return
		item.current?.scrollIntoView?.({ block: 'nearest' })
		panel.current?.querySelector<HTMLElement>(FIRST_FIELD)?.focus({ preventScroll: true })
	}, [open])

	const close = () => {
		const focus = document.activeElement
		// the form is about to go: keep the keyboard on the row it came from
		if (!focus || focus === document.body || item.current?.contains(focus)) header.current?.focus()
		rows.close(to)
	}
	const embed: Embed = {
		close,
		saved: (message, next) => {
			toast.success(message)
			onSaved?.(next)
			close()
		},
	}

	return (
		<li
			ref={item}
			onKeyDown={(e) => {
				// a menu or list the form opens in a portal is not ours to close
				if (e.key !== 'Escape' || !open || e.defaultPrevented) return
				if (!item.current?.contains(e.target as Node)) return
				e.stopPropagation()
				close()
			}}
		>
			<button
				ref={header}
				type="button"
				aria-expanded={open}
				aria-controls={open ? panelId : undefined}
				onClick={() => rows.toggle(to)}
				className={cn(
					'flex w-full items-center gap-4 px-5 py-4 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset',
					danger ? 'text-destructive' : 'text-foreground'
				)}
			>
				<spec.icon className="size-5 shrink-0 opacity-70" aria-hidden />
				<span className="min-w-0 flex-1 font-medium">{spec.label}</span>
				{value ? (
					<span className="max-w-1/2 overflow-hidden text-sm text-ellipsis whitespace-nowrap text-muted-foreground">
						{value}
					</span>
				) : null}
				<ChevronRight
					className={cn(
						'size-4 shrink-0 text-muted-foreground transition-transform',
						open && 'rotate-90'
					)}
					aria-hidden
				/>
			</button>
			{open ? (
				<div
					ref={panel}
					id={panelId}
					role="region"
					aria-label={spec.label}
					className="grid gap-4 border-t bg-muted/30 px-5 py-5"
				>
					<p className="max-w-prose text-sm text-muted-foreground">{spec.description}</p>
					<EmbedProvider value={embed}>{children}</EmbedProvider>
				</div>
			) : null}
		</li>
	)
}

/** The Profile page's settings. The bio is not on the session, so the row reads it itself. */
function ProfileRows({ initial }: { initial: Section | null }) {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const rows = useOpenRow(initial)
	const [bio, setBio] = useState<string | null>(null)

	useEffect(() => {
		let live = true
		call<{ bio?: unknown }>(`${hosts.accounts}/account/${account.accountId}/bio`)
			.then((r) => live && typeof r.bio === 'string' && setBio(r.bio))
			.catch(() => {})
		return () => {
			live = false
		}
	}, [hosts.accounts, account.accountId])

	return (
		<RowList>
			<SettingRow to="displayname" value={accountName(account)} rows={rows}>
				<DisplayNameForm />
			</SettingRow>
			<SettingRow
				to="bio"
				value={bio === null ? undefined : bio.replace(/\s+/g, ' ').trim() || 'Not set'}
				rows={rows}
				onSaved={(next) => setBio(next ?? '')}
			>
				<BioForm />
			</SettingRow>
			<SettingRow to="showcase" rows={rows}>
				<ShowcaseSection />
			</SettingRow>
		</RowList>
	)
}

/** The sign-in settings, with Delete account in a list of its own below them. */
function SecurityRows({ initial }: { initial: Section | null }) {
	const { account } = useSignedIn()
	const rows = useOpenRow(initial)
	return (
		<>
			<RowList>
				<SettingRow to="username" value={`@${account.username}`} rows={rows}>
					<UsernameForm />
				</SettingRow>
				<SettingRow to="email" value={account.email || 'Not set'} rows={rows}>
					<EmailForm />
				</SettingRow>
				<SettingRow to="password" rows={rows}>
					<PasswordForm />
				</SettingRow>
				<SettingRow to="twofactor" rows={rows}>
					<TwoFactorSection />
				</SettingRow>
			</RowList>
			<RowList>
				<SettingRow to="delete" danger rows={rows}>
					<DeleteAccountSection />
				</SettingRow>
			</RowList>
		</>
	)
}

/** The two ways to make an avatar item, side by side. */
function ItemMakers() {
	return (
		<div className="grid gap-4 sm:grid-cols-2">
			{SECTIONS.filter((s) => s.parent === 'items').map((s) => (
				<Link
					key={s.key}
					href={s.href}
					className="grid content-start gap-3 rounded-3xl bg-card p-6 text-foreground no-underline transition-colors outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					<s.icon className="size-7 text-primary" aria-hidden />
					<span className="font-display text-xl font-bold">{s.label}</span>
					<span className="text-sm text-muted-foreground">{s.description}</span>
				</Link>
			))}
		</div>
	)
}

function IdentityCard() {
	const { hosts } = useConfig()
	const { account, updateAccount } = useSignedIn()
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const picker = useRef<HTMLInputElement>(null)

	const change = async (file: File | undefined) => {
		if (picker.current) picker.current.value = ''
		if (!file) return
		setError(null)
		if (!isJpegOrPng(file)) {
			setError('Pick a JPEG or PNG picture.')
			return
		}
		setPending(true)
		try {
			const fd = new FormData()
			fd.append('imgMeta', JSON.stringify({ savedImageType: 4 }))
			fd.append('image', file)
			const up = await call<{ ImageName?: unknown }>(`${hosts.api}/api/images/v4/uploadsaved`, {
				auth: true,
				body: { multipart: fd },
			})
			if (typeof up.ImageName !== 'string' || !up.ImageName)
				throw new Error("The upload didn't return an image name.")
			const res = await call<{ success?: unknown; error?: unknown }>(
				`${hosts.accounts}/account/me/profileimage`,
				{
					method: 'PUT',
					auth: true,
					body: { form: { imageName: up.ImageName } },
					emptyBadRequest: 'That picture was refused.',
				}
			)
			if (res.success !== true)
				throw new Error(
					typeof res.error === 'string' && res.error ? res.error : 'That picture was refused.'
				)
			updateAccount({ profileImage: up.ImageName })
		} catch (e) {
			setError(messageOf(e))
		} finally {
			setPending(false)
		}
	}

	const name = accountName(account)
	return (
		<Card className="rounded-3xl py-6">
			<CardContent className="flex flex-wrap items-center gap-5 px-6 sm:px-8">
				<Tip content="Change picture (JPEG or PNG)">
					<Button
						type="button"
						variant="ghost"
						onClick={() => picker.current?.click()}
						disabled={pending}
						className="group relative size-20 shrink-0 rounded-full p-0"
						aria-label="Change your profile picture"
					>
						<PlayerAvatar
							src={imageUrl(hosts.img, account.profileImage ?? null, 128)}
							name={name}
							className="size-20"
						/>
						<span className="absolute inset-0 flex items-center justify-center rounded-full bg-background/70 text-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
							{pending ? <Spinner /> : <Upload className="size-4" />}
						</span>
					</Button>
				</Tip>
				<input
					ref={picker}
					type="file"
					accept="image/jpeg,image/png"
					className="hidden"
					onChange={(e) => void change(e.target.files?.[0])}
				/>
				<div className="grid min-w-0 gap-1">
					<span className="text-xs text-muted-foreground">Signed in as</span>
					<span className="truncate font-display text-2xl font-bold">{name}</span>
					<span className="truncate text-sm text-muted-foreground">
						@{account.username} · <span className="font-mono text-xs">#{account.accountId}</span> ·{' '}
						{account.email || 'no email set'}
					</span>
					{pending ? (
						<span className="flex items-center gap-2 text-xs text-muted-foreground">
							<Spinner className="size-3" /> Uploading…
						</span>
					) : null}
					<ErrorText>{error}</ErrorText>
				</div>
			</CardContent>
		</Card>
	)
}

function RowsSkeleton() {
	return (
		<div role="status" aria-label="Loading" className="grid gap-2">
			{[0, 1, 2].map((i) => (
				<div key={i} className="flex items-center gap-4 rounded-xl border p-2">
					<Skeleton className="aspect-video w-32 shrink-0 rounded-lg" />
					<div className="grid flex-1 gap-2">
						<Skeleton className="h-4 w-1/3" />
						<Skeleton className="h-3 w-2/3" />
					</div>
				</div>
			))}
		</div>
	)
}

function MyRooms() {
	const { hosts } = useConfig()
	const rooms = useResource(
		(signal) =>
			call<unknown>(`${hosts.rooms}/rooms/ownedby/me`, { auth: true, signal }).then((r) =>
				Array.isArray(r)
					? [...(r as Room[])].sort((a, b) =>
							String(b.CreatedAt ?? '').localeCompare(String(a.CreatedAt ?? ''))
						)
					: []
			),
		[]
	)
	if (rooms.loading) return <RowsSkeleton />
	if (rooms.error)
		return (
			<ErrorState title="Couldn't load your rooms" error={rooms.error} onRetry={rooms.reload} />
		)
	if (!rooms.data?.length)
		return (
			<EmptyState icon={DoorOpen} title="No rooms yet">
				Make rooms in game. Clone one or start blank.
			</EmptyState>
		)
	return (
		<ul className="grid gap-2">
			{rooms.data.map((r) => (
				<li key={r.RoomId}>
					<Link
						href={roomHref(r.RoomId, r.Name)}
						className="flex items-center gap-4 rounded-xl border bg-card p-2 text-foreground no-underline transition-colors hover:border-foreground/20 hover:bg-accent/50"
					>
						<Frame
							src={imageUrl(hosts.img, r.ImageName || null, 256)}
							placeholder={DoorOpen}
							className="w-32 shrink-0"
						/>
						<span className="grid min-w-0 gap-1">
							<span className="flex min-w-0 flex-wrap items-center gap-2">
								<span className="truncate font-semibold">{roomName(r.Name)}</span>
								<StatusBadge tone={r.Accessibility === 1 ? 'success' : 'neutral'}>
									{accessibilityLabel(r.Accessibility)}
								</StatusBadge>
							</span>
							{r.Description ? (
								<span className="line-clamp-1 text-sm text-muted-foreground">{r.Description}</span>
							) : null}
							<span className="text-xs text-muted-foreground">
								{statsLine(r)} · made {localDate(r.CreatedAt, ', ')}
							</span>
						</span>
					</Link>
				</li>
			))}
		</ul>
	)
}

function MyPhotos() {
	const { hosts } = useConfig()
	const { account } = useSignedIn()
	const photos = useResource(
		(signal) =>
			call<unknown>(`${hosts.api}/api/images/v4/player/${account.accountId}`, {
				auth: true,
				signal,
			}).then((r) => toGridPhotos(r, 'SavedImageId')),
		[account.accountId]
	)
	if (photos.loading)
		return (
			<div
				role="status"
				aria-label="Loading"
				className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4"
			>
				{Array.from({ length: 8 }, (_, i) => (
					<Skeleton key={i} className="aspect-video rounded-lg" />
				))}
			</div>
		)
	if (photos.error)
		return (
			<ErrorState title="Couldn't load your photos" error={photos.error} onRetry={photos.reload} />
		)
	if (!photos.data?.length)
		return (
			<EmptyState icon={ImageIcon} title="No photos yet">
				Photos you take in game appear here.
			</EmptyState>
		)
	const list = photos.data
	return (
		<PhotoGrid
			photos={list}
			actions={(p, close) => (
				<PhotoOwnerActions
					imageName={p.imageName}
					accessibility={p.accessibility}
					locked={p.locked}
					onAccessibility={(a) =>
						photos.set(list.map((x) => (x.id === p.id ? { ...x, accessibility: a } : x)))
					}
					onDeleted={() => {
						photos.set(list.filter((x) => x.id !== p.id))
						close()
					}}
				/>
			)}
		/>
	)
}

export function UsernameForm() {
	const { hosts } = useConfig()
	const { account, refresh } = useSignedIn()
	const [value, setValue] = useState(account.username)
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const embed = useEmbed()
	const left = account.availableUsernameChanges
	const locked = typeof left === 'number' && left <= 0
	const same = value.trim() === account.username

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || locked || same) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			const name = value.trim()
			const res = await call<{ error?: unknown }>(`${hosts.accounts}/account/me/username`, {
				method: 'PUT',
				auth: true,
				body: { form: { username: name } },
			})
			if (typeof res.error === 'string' && res.error) throw new Error(res.error)
			await refresh().catch(() => {})
			setDone(`You are now @${name}.`)
			embed?.saved(`You are now @${name}.`)
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}

	return (
		<SettingsCard>
			<form onSubmit={submit}>
				<FieldGroup className="gap-4">
					{locked ? <Callout variant="warning">You have no username changes left.</Callout> : null}
					<Field>
						<FieldLabel htmlFor="username">New username</FieldLabel>
						<Input
							id="username"
							value={value}
							onChange={(e) => setValue(e.target.value)}
							disabled={locked}
							required
						/>
						<FieldDescription>
							{typeof left === 'number'
								? `${left} change${left === 1 ? '' : 's'} remaining. A change is permanent.`
								: 'Username changes are limited.'}
						</FieldDescription>
					</Field>
					<ErrorText>{error}</ErrorText>
					<SuccessText>{done}</SuccessText>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" disabled={pending || locked || same}>
							{pending ? <Spinner /> : null}
							{pending ? 'Saving…' : 'Change username'}
						</Button>
						<EmbedCancel disabled={pending} />
					</div>
				</FieldGroup>
			</form>
		</SettingsCard>
	)
}

/**
 * The account's email. Saving an address STAGES it: `accounts` emails a six-digit code to the
 * current address first when there is one (so a stolen session can't move it), then to the new one
 * (so a typo is never stored). The code step shows whenever a change is waiting, asked on mount so
 * a reload, or arriving from the email's link, resumes there.
 */
function EmailForm() {
	const { hosts } = useConfig()
	const { account, updateAccount } = useSignedIn()
	const [value, setValue] = useState(account.email ?? '')
	const [waiting, setWaiting] = useState<PendingEmail | null>(null)
	const [code, setCode] = useState('')
	const [pending, setPending] = useState<'save' | 'confirm' | null>(null)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const [codeError, setCodeError] = useState<string | null>(null)
	const embed = useEmbed()

	const readWaiting = () =>
		call<unknown>(`${hosts.accounts}/account/me/email/pending`, { auth: true })
			.then(readPendingEmail)
			.catch(() => null)

	useEffect(() => {
		let live = true
		void readWaiting().then((p) => live && setWaiting(p))
		return () => {
			live = false
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [hosts.accounts])

	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending) return
		setPending('save')
		setError(null)
		setDone(null)
		setCodeError(null)
		try {
			const email = value.trim()
			await call(`${hosts.accounts}/account/me/email`, {
				auth: true,
				body: { form: { email } },
				emptyBadRequest: 'That email address looks wrong, or another account already uses it.',
			})
			// Saving the current address again applies at once; anything else waits on a code.
			const now = await readWaiting()
			setWaiting(now)
			setCode('')
			if (now === null) {
				updateAccount({ email })
				setDone('Email saved.')
				embed?.saved('Email saved.')
			} else {
				setDone(`A six-digit code was emailed to ${now.sentTo ?? 'you'}. Enter it below.`)
			}
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(null)
		}
	}

	const confirm = async (e: FormEvent) => {
		e.preventDefault()
		if (pending || !waiting) return
		setPending('confirm')
		setCodeError(null)
		setError(null)
		setDone(null)
		try {
			const r = await call<Record<string, unknown>>(`${hosts.accounts}/account/me/email/confirm`, {
				auth: true,
				body: { form: { code: cleanCode(code) } },
				emptyBadRequest:
					"That code didn't work, and the change was cancelled. Save the address again for a new code.",
			})
			setCode('')
			if (r.applied !== true) {
				// Step one done: the current address approved, and the second code is out.
				const next = readPendingEmail(r)
				setWaiting(next)
				setDone(
					`Approved. A second code was emailed to ${next?.sentTo ?? 'your new address'}. Enter it to finish.`
				)
				return
			}
			const applied = waiting.pending ?? ''
			updateAccount({ email: applied })
			setValue(applied)
			setWaiting(null)
			setDone('Email changed.')
			embed?.saved('Email changed.')
		} catch (err) {
			setCodeError(messageOf(err))
			// a wrong code voids the change, so ask where things stand now
			setWaiting(await readWaiting())
		} finally {
			setPending(null)
		}
	}

	return (
		<div className="grid max-w-2xl gap-6">
			<SettingsCard>
				<form onSubmit={submit}>
					<FieldGroup className="gap-4">
						<Field>
							<FieldLabel htmlFor="email">Email address</FieldLabel>
							<Input
								id="email"
								type="email"
								autoComplete="email"
								value={value}
								onChange={(e) => setValue(e.target.value)}
								required
							/>
							<FieldDescription>
								Used to recover your password. Changing it needs a code from your current address,
								then one from the new one.
							</FieldDescription>
						</Field>
						<ErrorText>{error}</ErrorText>
						<SuccessText>{done}</SuccessText>
						<div className="flex flex-wrap gap-2">
							<Button type="submit" disabled={pending !== null}>
								{pending === 'save' ? <Spinner /> : null}
								{pending === 'save' ? 'Saving…' : 'Save email'}
							</Button>
							<EmbedCancel disabled={pending !== null} />
						</div>
					</FieldGroup>
				</form>
			</SettingsCard>
			{waiting ? (
				<SettingsCard>
					<form onSubmit={confirm}>
						<FieldGroup className="gap-4">
							<p className="text-sm text-muted-foreground">
								Changing to <strong className="text-foreground">{waiting.pending}</strong>. Enter
								the code sent to <strong className="text-foreground">{waiting.sentTo}</strong>.
								Mistyped the address? Save it again for a new code.
							</p>
							<CodeField
								id="email-code"
								value={code}
								onChange={setCode}
								hint="It works once, for 30 minutes. A wrong code cancels the change."
							/>
							<ErrorText>{codeError}</ErrorText>
							<div>
								<Button type="submit" disabled={pending !== null}>
									{pending === 'confirm' ? <Spinner /> : null}
									{pending === 'confirm' ? 'Confirming…' : 'Confirm'}
								</Button>
							</div>
						</FieldGroup>
					</form>
				</SettingsCard>
			) : null}
			<ErrorText>{waiting ? null : codeError}</ErrorText>
		</div>
	)
}

function PasswordForm() {
	const { hosts } = useConfig()
	const [oldPassword, setOld] = useState('')
	const [newPassword, setNew] = useState('')
	const [pending, setPending] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [done, setDone] = useState<string | null>(null)
	const embed = useEmbed()
	const submit = async (e: FormEvent) => {
		e.preventDefault()
		if (pending) return
		setPending(true)
		setError(null)
		setDone(null)
		try {
			await call(`${hosts.auth}/account/me/changepassword`, {
				auth: true,
				// `auth` checks the current password when the account has one; an account made by
				// Discord sign-in or in the game has none yet and sends it empty.
				body: { form: { oldPassword, newPassword } },
				emptyBadRequest: "That didn't work. Check your current password and try again.",
			})
			setOld('')
			setNew('')
			setDone('Password changed.')
			embed?.saved('Password changed.')
		} catch (err) {
			setError(messageOf(err))
		} finally {
			setPending(false)
		}
	}
	return (
		<SettingsCard>
			<form onSubmit={submit}>
				<FieldGroup className="gap-4">
					<Field>
						<FieldLabel htmlFor="old-password">Current password</FieldLabel>
						<Input
							id="old-password"
							type="password"
							autoComplete="current-password"
							value={oldPassword}
							onChange={(e) => setOld(e.target.value)}
						/>
						<FieldDescription>
							Leave this empty if you never set one. <Link href="/reset-password">Forgot it?</Link>
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="new-password">New password</FieldLabel>
						<Input
							id="new-password"
							type="password"
							autoComplete="new-password"
							value={newPassword}
							onChange={(e) => setNew(e.target.value)}
							required
						/>
					</Field>
					<ErrorText>{error}</ErrorText>
					<SuccessText>{done}</SuccessText>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" disabled={pending}>
							{pending ? <Spinner /> : null}
							{pending ? 'Changing…' : 'Change password'}
						</Button>
						<EmbedCancel disabled={pending} />
					</div>
				</FieldGroup>
			</form>
		</SettingsCard>
	)
}
