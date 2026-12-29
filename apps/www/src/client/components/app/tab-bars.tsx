/**
 * URL tab rows used by the player site. Both render the one tab style: underline
 * tabs with an icon and a visible label. (`BigTabs` and `IconTabs` were two earlier looks.)
 */
import { LinkTabs } from '@/components/layout'

import type { LucideIcon } from 'lucide-react'

export interface TabLink {
	key: string
	label: string
	icon: LucideIcon
	href: string
}

/** The section tabs of a list page (Rooms, Events). */
export function BigTabs({ tabs, active }: { tabs: TabLink[]; active: string }) {
	return <LinkTabs tabs={tabs} active={active} />
}

/** The section tabs of a detail page (profile, room). */
export function IconTabs({ tabs, active }: { tabs: TabLink[]; active: string }) {
	return <LinkTabs tabs={tabs} active={active} />
}
