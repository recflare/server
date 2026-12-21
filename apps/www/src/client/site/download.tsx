import { Download, Headset, Monitor, MonitorSmartphone, Package } from 'lucide-react'

import { ExternalButton } from '@/components/app/links'
import { LogoMark } from '@/components/brand'
import { DiscordIcon } from '@/components/layout'
import { useConfigMaybe } from '@/lib/config'
import { useDocumentTitle } from '@/lib/hooks'
import { Link } from '@/lib/router'

import type { LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { ButtonVariants } from '@/components/app/links'

/**
 * `/download`: one page for every way to get RecFlare. A wide panel for the
 * PC launcher, then a tile per other target (Linux / Steam Deck, Meta Quest store, Quest sideload APK).
 * Each has a download button plus a small "Need help installing?" link to the matching help article.
 * Download URLs come from the site config (`links.*Download` / `questSideload`); an unset link falls
 * back to the Discord. Renders without the game config.
 */

const helpLink =
	'text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 rounded-sm'

/** The version in a download filename, e.g. `…Setup-1.0.24.exe` → `1.0.24`; null when none. */
function versionFromUrl(url: string | null | undefined): string | null {
	if (!url) return null
	const file = (url.split('?')[0] ?? '').split('/').pop() ?? ''
	const m = file.match(/(\d+\.\d+(?:\.\d+)*)/)
	return m ? m[1]! : null
}

/** A download button for `url` (Discord fallback when unset), its version and a "need help" link. */
function DownloadAction({
	url,
	discord,
	label,
	icon,
	version,
	helpHref,
	variant,
	size,
	align = 'start',
}: {
	url: string | null
	discord: string | null
	label: string
	icon?: ReactNode
	version?: string | null
	helpHref: string
	variant?: ButtonVariants['variant']
	size?: ButtonVariants['size']
	align?: 'center' | 'start'
}) {
	return (
		<div className={`flex flex-col gap-1.5 ${align === 'center' ? 'items-center' : 'items-start'}`}>
			{url ? (
				<ExternalButton href={url} variant={variant} size={size}>
					{icon} {label}
				</ExternalButton>
			) : discord ? (
				<ExternalButton href={discord} variant="secondary" size={size}>
					<DiscordIcon /> Get it from the Discord
				</ExternalButton>
			) : (
				<span className="text-sm text-muted-foreground">Link coming soon.</span>
			)}
			{url && version ? (
				<span className="text-xs text-muted-foreground tabular-nums">{version}</span>
			) : null}
			<Link href={helpHref} className={helpLink}>
				Need help installing?
			</Link>
		</div>
	)
}

function PlatformTile({
	icon: Icon,
	title,
	description,
	children,
}: {
	icon: LucideIcon
	title: string
	description?: string
	children: ReactNode
}) {
	return (
		<section className="flex flex-col justify-between gap-8 rounded-3xl bg-card p-6 ring-1 ring-border sm:p-8">
			<div className="grid gap-3">
				<Icon className="size-10 text-primary" strokeWidth={1.5} aria-hidden />
				<div className="min-w-0">
					<h2 className="text-xl font-bold">{title}</h2>
					{description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
				</div>
			</div>
			<div>{children}</div>
		</section>
	)
}

export function DownloadPage() {
	useDocumentTitle('Download · RecFlare')
	const config = useConfigMaybe()
	const l = config?.links
	const discord = l?.discordInvite ?? null
	const pcVer = versionFromUrl(l?.pcDownload)
	const linuxVer = versionFromUrl(l?.linuxDownload)

	return (
		<div className="grid gap-8">
			<header className="grid gap-2 pt-2 md:pt-6">
				<h1 className="text-5xl leading-none font-extrabold tracking-tighter sm:text-6xl">
					Download RecFlare
				</h1>
				<p className="max-w-prose text-muted-foreground">
					The Rec Room 2026 client, patched for RecFlare.
				</p>
			</header>

			<section className="relative isolate overflow-hidden rounded-3xl bg-card px-6 py-12 ring-1 ring-border sm:px-12 sm:py-16">
				<LogoMark className="pointer-events-none absolute top-1/2 -right-6 -z-10 hidden h-96 -translate-y-1/2 opacity-10 md:block" />
				<div className="grid max-w-xl justify-items-start gap-5">
					<Monitor className="size-12 text-primary" strokeWidth={1.5} aria-hidden />
					<div>
						<h2 className="text-3xl font-bold tracking-tight sm:text-4xl">RecFlare for PC</h2>
						<p className="mt-2 text-muted-foreground">Windows 10 or 11, 64-bit</p>
					</div>
					<DownloadAction
						url={l?.pcDownload ?? null}
						discord={discord}
						label="Download for Windows"
						icon={<Download className="size-4" />}
						version={pcVer ? `Version ${pcVer}` : null}
						helpHref="/help/install-pc"
						size="lg"
						align="start"
					/>
				</div>
			</section>

			<div className="grid gap-6 md:grid-cols-3">
				<PlatformTile
					icon={MonitorSmartphone}
					title="Linux & Steam Deck"
					description="The RecFlare Launcher for Linux (AppImage)."
				>
					<DownloadAction
						url={l?.linuxDownload ?? null}
						discord={discord}
						label="Download for Linux"
						icon={<Download className="size-4" />}
						version={linuxVer ? `Version ${linuxVer}` : null}
						helpHref="/help/install-linux"
						variant="secondary"
						align="start"
					/>
				</PlatformTile>

				<PlatformTile
					icon={Headset}
					title="Meta Quest"
					description="Quest 2, 3 and 3S, from the Meta Horizon Store."
				>
					<DownloadAction
						url={l?.questDownload ?? null}
						discord={discord}
						label="Get it on Meta Quest"
						icon={<Download className="size-4" />}
						version="versionCode 3715176"
						helpHref="/help/install-quest"
						variant="secondary"
						align="start"
					/>
				</PlatformTile>

				<PlatformTile
					icon={Package}
					title="Quest sideload (APK)"
					description="One APK, no OBB. SideQuest or adb."
				>
					<DownloadAction
						url={l?.questSideload ?? null}
						discord={discord}
						label="Download the APK"
						icon={<Download className="size-4" />}
						version="versionCode 3715176"
						helpHref="/help/sideload-quest"
						variant="secondary"
						align="start"
					/>
				</PlatformTile>
			</div>
		</div>
	)
}
