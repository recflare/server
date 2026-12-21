import { lazy, Suspense, useEffect } from 'react'

import { Loading } from '@/components/app/feedback'
import { PublicLayout } from '@/components/layout'
import { useConfigMaybe } from '@/lib/config'
import { useDocumentTitle } from '@/lib/hooks'
import { navigate, useLocation } from '@/lib/router'

import { AccountPage } from './account'
import { ClaimPage } from './benefits'
import { ClubPage } from './club'
import { DevicePage } from './device'
import { DownloadPage } from './download'
import { EventPage } from './event'
import { EventsPage } from './events'
import { HelpArticlePage, HelpCategoryPage, HelpCenter } from './help'
import { HomePage } from './home'
import { ImagePage } from './image'
import { InventionPage } from './invention'
import { ItemPage } from './item'
import { LoginPage } from './login'
import { ProfilePage } from './profile'
import { ConfirmEmailPage, DiscordLoginPage, RecoverPasswordPage } from './recover'
import { RoomPage } from './room'
import { RoomsGallery } from './rooms'
import { matchSiteRoute } from './routes'
import { StudioAccessPage } from './studio-access'

// The stats chart is loaded only when /stats is opened.
const StatsPage = lazy(() => import('./stats'))

/** Old staff URLs on www go to the staff site once the config is known. */
function StaffRedirect({ target }: { target: string }) {
	const config = useConfigMaybe()
	useEffect(() => {
		if (config && config.hosts.admin) window.location.replace(`${config.hosts.admin}${target}`)
	}, [config, target])
	return <Loading label="Opening the staff site…" />
}

/** An address that moved inside the site: go to the new one without a history entry. */
function Redirect({ to }: { to: string }) {
	useEffect(() => {
		navigate(to, { replace: true })
	}, [to])
	return <Loading />
}

export default function SiteApp() {
	const { pathname, search } = useLocation()
	const route = matchSiteRoute(pathname, search)
	const config = useConfigMaybe()
	useDocumentTitle('RecFlare')

	if (route.page === 'staffRedirect') return <StaffRedirect target={route.target} />
	// The help center is static (no game services), so it renders before the config lands and still
	// works when a player is locked out or the server is unreachable.
	if (route.page === 'help')
		return (
			<PublicLayout>
				<HelpCenter />
			</PublicLayout>
		)
	if (route.page === 'helpCategory')
		return (
			<PublicLayout>
				<HelpCategoryPage key={route.id} id={route.id} />
			</PublicLayout>
		)
	if (route.page === 'helpArticle')
		return (
			<PublicLayout>
				<HelpArticlePage key={route.slug} slug={route.slug} />
			</PublicLayout>
		)
	if (route.page === 'download')
		return (
			<PublicLayout>
				<DownloadPage />
			</PublicLayout>
		)
	// No page may call a game service before the config has landed.
	if (!config) {
		return (
			<PublicLayout>
				<Loading />
			</PublicLayout>
		)
	}
	switch (route.page) {
		case 'account':
			return (
				<AccountPage
					section={route.section}
					threadId={route.threadId ?? null}
					inventionId={route.inventionId ?? null}
					eventRef={route.eventRef ?? null}
				/>
			)
		case 'redirect':
			return <Redirect to={route.to} />
		default:
			break
	}

	let page
	switch (route.page) {
		case 'login':
			page = <LoginPage tab={route.tab} staffSite={false} />
			break
		case 'device':
			page = <DevicePage />
			break
		case 'claim':
			page = <ClaimPage />
			break
		case 'recoverPassword':
			page = <RecoverPasswordPage />
			break
		case 'confirmEmail':
			page = <ConfirmEmailPage />
			break
		case 'discordLogin':
			page = <DiscordLoginPage />
			break
		case 'studioAccess':
			page = <StudioAccessPage />
			break
		case 'rooms':
			page = <RoomsGallery />
			break
		case 'events':
			page = <EventsPage />
			break
		case 'club':
			page = <ClubPage key={route.id} id={route.id} />
			break
		case 'stats':
			page = (
				<Suspense fallback={<Loading />}>
					<StatsPage />
				</Suspense>
			)
			break
		case 'item':
			page = <ItemPage id={route.id} />
			break
		case 'invention':
			page = <InventionPage key={route.id} id={route.id} />
			break
		case 'image':
			page = <ImagePage key={route.id} id={route.id} />
			break
		case 'profile':
			page = <ProfilePage key={route.username} username={route.username} />
			break
		case 'event':
			page = <EventPage key={route.id} id={route.id} />
			break
		case 'room':
			page = <RoomPage key={route.name ?? route.id} id={route.id} name={route.name} />
			break
		default:
			page = <HomePage />
	}
	return <PublicLayout>{page}</PublicLayout>
}
