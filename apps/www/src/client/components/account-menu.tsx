import { ChevronsUpDown, ExternalLink, LogOut, Shield, UserCog, UserRound } from 'lucide-react'

import { PlayerAvatar, Tip } from '@/components/app/data'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from '@/components/ui/sidebar'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { navigate } from '@/lib/router'
import { accountName, useSignedIn } from '@/lib/session'

function useMenuActions(staffSite: boolean) {
	const { roles, signOut, account } = useSignedIn()
	const { hosts } = useConfig()
	const www = staffSite ? hosts.www : ''
	const go = (path: string, external: boolean) => {
		if (external) window.location.assign(path)
		else navigate(path)
	}
	return { account, roles, hosts, www, go, signOut }
}

/** The menu's items, the same on both sites. Crossing hosts is a full page load. */
function MenuItems({ staffSite }: { staffSite: boolean }) {
	const { account, roles, hosts, www, go, signOut } = useMenuActions(staffSite)
	const name = accountName(account)
	return (
		<>
			<DropdownMenuLabel className="p-0 font-normal">
				<div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
					<PlayerAvatar
						src={imageUrl(hosts.img, account.profileImage ?? null, 64)}
						name={name}
						className="size-8"
					/>
					<div className="grid min-w-0 flex-1 leading-tight">
						<span className="truncate font-medium">{name}</span>
						<span className="truncate text-xs text-muted-foreground">@{account.username}</span>
					</div>
				</div>
			</DropdownMenuLabel>
			<DropdownMenuSeparator />
			<DropdownMenuGroup>
				<DropdownMenuItem onSelect={() => go(`${www}/account`, staffSite)}>
					<UserCog /> Account dashboard
				</DropdownMenuItem>
				<DropdownMenuItem
					onSelect={() => go(`${www}/u/${encodeURIComponent(account.username)}`, staffSite)}
				>
					<UserRound /> Public profile
				</DropdownMenuItem>
				{roles.developer ? (
					<DropdownMenuItem onSelect={() => go(staffSite ? '/' : `${hosts.admin}/`, !staffSite)}>
						<Shield /> Staff dashboard {staffSite ? null : <ExternalLink className="ml-auto" />}
					</DropdownMenuItem>
				) : null}
			</DropdownMenuGroup>
			<DropdownMenuSeparator />
			<DropdownMenuItem
				onSelect={() => {
					signOut()
					navigate(staffSite ? '/login' : '/')
				}}
			>
				<LogOut /> Sign out
			</DropdownMenuItem>
		</>
	)
}

/** Header avatar button (player site). */
export function AccountMenu({ staffSite }: { staffSite: boolean }) {
	const { account, hosts } = useMenuActions(staffSite)
	return (
		<DropdownMenu>
			<Tip content="Account dashboard">
				<DropdownMenuTrigger asChild>
					<Button
						type="button"
						variant="ghost"
						size="icon"
						aria-label="Account menu"
						className="rounded-full"
					>
						<PlayerAvatar
							src={imageUrl(hosts.img, account.profileImage ?? null, 64)}
							name={accountName(account)}
							className="size-8"
						/>
					</Button>
				</DropdownMenuTrigger>
			</Tip>
			<DropdownMenuContent align="end" className="w-56 rounded-lg">
				<MenuItems staffSite={staffSite} />
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

/** Sidebar footer user row (shadcn NavUser pattern). */
export function NavUser({ staffSite }: { staffSite: boolean }) {
	const { account, hosts } = useMenuActions(staffSite)
	const { isMobile } = useSidebar()
	const name = accountName(account)
	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton
							size="lg"
							className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						>
							<PlayerAvatar
								src={imageUrl(hosts.img, account.profileImage ?? null, 64)}
								name={name}
								className="size-8"
							/>
							<div className="grid flex-1 text-left text-sm leading-tight">
								<span className="truncate font-medium">{name}</span>
								<span className="truncate text-xs text-muted-foreground">@{account.username}</span>
							</div>
							<ChevronsUpDown className="ml-auto size-4" />
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
						side={isMobile ? 'bottom' : 'right'}
						align="end"
						sideOffset={4}
					>
						<MenuItems staffSite={staffSite} />
					</DropdownMenuContent>
				</DropdownMenu>
			</SidebarMenuItem>
		</SidebarMenu>
	)
}
