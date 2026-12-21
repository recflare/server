import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { HOSTS, mockFetch, renderWith, signedIn, testConfig } from '@/test/utils'

import SiteApp from './SiteApp'

const CHAT = 'https://chat.test'
const config = testConfig({ hosts: { ...testConfig().hosts, chat: CHAT } })

const text = (s: string) => JSON.stringify({ Type: 0, Version: 1, Data: s })
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString()
const message = (id: number, sender: number, s: string, minutesAgo: number) => ({
	chatMessageId: id,
	senderPlayerId: sender,
	contents: text(s),
	timeSent: iso(minutesAgo),
	moderationState: 0,
})

// Newest first, as the server sends them: two from player 9, then one from the viewer (7).
const thread = {
	chatThreadId: 5,
	chatThreadName: null,
	playerIds: [7, 9],
	lastReadMessageId: 3,
	messages: [message(3, 7, 'yo', 1), message(2, 9, 'second', 3), message(1, 9, 'first', 4)],
}

function setup(sendResult: number = 0) {
	const calls = mockFetch(({ url, method }) => {
		if (url === `${CHAT}/thread?MessageCount=50`)
			return { json: [{ ...thread, latestMessage: thread.messages[0] }] }
		if (url === `${HOSTS.api}/api/relationships/v2/get`) return { json: [] }
		if (url.startsWith(`${HOSTS.accounts}/account/bulk`))
			return { json: [{ accountId: 9, username: 'pal', displayName: 'Pal' }] }
		if (url === `${CHAT}/thread/5?messageCount=100`) return { json: thread }
		if (url === `${CHAT}/thread/5/read`) return { json: {} }
		if (url === `${CHAT}/thread/5` && method === 'POST') {
			return {
				json: {
					ChatResult: sendResult,
					chatThread: { ...thread, messages: [message(4, 7, 'sent', 0), ...thread.messages] },
				},
			}
		}
		return undefined
	})
	renderWith(<SiteApp />, {
		path: '/account/messages/5',
		session: signedIn([]),
		config,
	})
	return calls
}

describe('Messages pane', () => {
	it('heads the thread with the person, groups by sender and marks the day', async () => {
		setup()
		const log = await screen.findByRole('log', { name: 'Messages' })
		await within(log).findByText('first')
		expect(within(log).getByText('Today')).toBeInTheDocument()
		// Pal's two messages share one group, so three bubbles but two time labels.
		expect(log.querySelectorAll('time')).toHaveLength(2)
		const header = screen.getByRole('region', { name: 'Conversation' })
		expect(within(header).getByRole('link', { name: /@pal/ })).toHaveAttribute('href', '/u/pal')
	})

	it('sends on Enter, keeps Shift+Enter for a new line and clears the box', async () => {
		const user = userEvent.setup()
		const calls = setup()
		await screen.findByText('first')
		const box = screen.getByRole('textbox', { name: 'Message' })
		const send = screen.getByRole('button', { name: 'Send' })
		expect(send).toBeDisabled()
		await user.type(box, 'hello{Shift>}{Enter}{/Shift}there')
		expect(box).toHaveValue('hello\nthere')
		expect(send).toBeEnabled()
		await user.keyboard('{Enter}')
		await waitFor(() => expect(box).toHaveValue(''))
		const posted = calls.filter((c) => c.method === 'POST' && c.url === `${CHAT}/thread/5`)
		expect(posted).toHaveLength(1)
		expect(posted[0]!.body).toEqual({ messageContents: text('hello\nthere') })
		expect(await screen.findByText('sent')).toBeInTheDocument()
		expect(box).toHaveFocus()
	})

	it('shows a failed send inline and keeps the draft to retry', async () => {
		const user = userEvent.setup()
		setup(1)
		await screen.findByText('first')
		const box = screen.getByRole('textbox', { name: 'Message' })
		await user.type(box, 'oops{Enter}')
		const alert = await screen.findByRole('alert')
		expect(alert).toHaveTextContent("That message couldn't be sent.")
		expect(within(alert).getByRole('button', { name: /Retry/ })).toBeInTheDocument()
		expect(box).toHaveValue('oops')
	})
})
