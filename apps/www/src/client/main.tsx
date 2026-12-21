import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'

import { ConfigProvider, isStaffHost, isStaffPath, STAFF_PATH } from '@/lib/config'
import { setRouterBase } from '@/lib/router'
import { SessionProvider } from '@/lib/session'

import './styles.css'

import { Loading } from '@/components/app/feedback'
import { TooltipProvider } from '@/components/ui/tooltip'

// One app, two hosts: `admin.` is the staff site. Each site is its own chunk, so players
// never download the staff pages.
// …or `/admin` on the player site's own host, where the server has no `admin.` host.
const staffByPath = !isStaffHost(window.location.hostname) && isStaffPath(window.location.pathname)
const staff = staffByPath || isStaffHost(window.location.hostname)
if (staffByPath) setRouterBase(STAFF_PATH)
// the staff site's look (staff.css); on <html> so dialogs and menus get it too
if (staff) document.documentElement.dataset.site = 'staff'
const Site = lazy(() => (staff ? import('./staff/StaffApp') : import('./site/SiteApp')))

createRoot(document.getElementById('root')!).render(
	<StrictMode>
		<ConfigProvider>
			<SessionProvider>
				<TooltipProvider>
					<Suspense fallback={<Loading />}>
						<Site />
					</Suspense>
					<Toaster richColors closeButton position="bottom-right" />
				</TooltipProvider>
			</SessionProvider>
		</ConfigProvider>
	</StrictMode>
)
