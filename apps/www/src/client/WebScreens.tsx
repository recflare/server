import { useCallback, useEffect, useState } from 'react'

import { call, useAction } from './api'

/**
 * The in-game Browser's whitelists, developer-only (`/admin`). The server checks every screen
 * against both, so removing a site or a player blanks the screens that depend on it within
 * seconds. Refused attempts are listed at the bottom.
 */

interface Named {
	accountId: number
	username: string | null
}
interface State {
	sites: string[]
	accounts: Named[]
	screens: Array<Named & { screenId: string; url: string; roomId: number; createdAt: string }>
	flags: Array<Named & { flagId: number; reason: string; url: string; date: string }>
}

const BASE = '/api/staff/web-screens'

const who = (row: Named) => (row.username ? `@${row.username}` : `#${row.accountId}`)

export function WebScreensPanel() {
	const [state, setState] = useState<State>({ sites: [], accounts: [], screens: [], flags: [] })
	const [site, setSite] = useState('')
	const [username, setUsername] = useState('')
	const action = useAction()

	const load = useCallback(async () => {
		setState(await call<State>(BASE, { authed: true }))
	}, [])

	const { run } = action
	useEffect(() => {
		void run(async () => {
			await load()
			return ''
		})
	}, [load, run])

	/** One change, then the lists again so they show what the server now holds. */
	const change = (done: string, url: string, opts: { method?: 'DELETE'; json?: unknown }) =>
		action.run(async () => {
			await call(url, { authed: true, ...opts })
			await load()
			return done
		})

	const remove = (done: string, path: string) =>
		change(done, `${BASE}/${path}`, { method: 'DELETE' })

	return (
		<>
			<h2>In-game Browser</h2>
			<p>Only listed players who are developers can place a Browser, and only for listed sites.</p>
			{action.error && <p className="warn">{action.error}</p>}
			{action.done && <p>{action.done}</p>}

			<h3>Allowed sites</h3>
			<form
				onSubmit={(e) => {
					e.preventDefault()
					void change('Site added.', `${BASE}/sites`, { json: { site } }).then(() => setSite(''))
				}}
			>
				<input value={site} onChange={(e) => setSite(e.target.value)} placeholder="example.com" />
				<button disabled={action.pending || !site.trim()}>Add site</button>
			</form>
			<ul>
				{state.sites.map((s) => (
					<li key={s}>
						{s}{' '}
						<button
							disabled={action.pending}
							onClick={() => void remove('Site removed.', `sites/${encodeURIComponent(s)}`)}
						>
							Remove
						</button>
					</li>
				))}
			</ul>

			<h3>Players who can place one</h3>
			<form
				onSubmit={(e) => {
					e.preventDefault()
					void change('Player added.', `${BASE}/accounts`, { json: { username } }).then(() =>
						setUsername('')
					)
				}}
			>
				<input
					value={username}
					onChange={(e) => setUsername(e.target.value)}
					placeholder="username"
				/>
				<button disabled={action.pending || !username.trim()}>Add player</button>
			</form>
			<ul>
				{state.accounts.map((row) => (
					<li key={row.accountId}>
						{who(row)}{' '}
						<button
							disabled={action.pending}
							onClick={() => void remove('Player removed.', `accounts/${row.accountId}`)}
						>
							Remove
						</button>
					</li>
				))}
			</ul>

			<h3>Placed Browsers</h3>
			<ul>
				{state.screens.map((row) => (
					<li key={row.screenId}>
						{who(row)} · room {row.roomId} · {row.url}{' '}
						<button
							disabled={action.pending}
							onClick={() => void remove('Browser turned off.', `screens/${row.screenId}`)}
						>
							Turn off
						</button>
					</li>
				))}
			</ul>

			<h3>Refused attempts</h3>
			<ul>
				{state.flags.map((row) => (
					<li key={row.flagId}>
						{new Date(row.date).toLocaleString()} · {who(row)} · {row.url || 'no address'}
					</li>
				))}
			</ul>
		</>
	)
}
