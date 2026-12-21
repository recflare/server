import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { mockFetch, renderWith, signedIn, testConfig } from '@/test/utils'

import { CLAIM_STATE_KEY, grantedLines, readClaim, readStatus, tierState } from './benefits'
import SiteApp from './SiteApp'

import type { BenefitsStatus } from './benefits'

const OPEN = testConfig({
	benefitsEnabled: true,
	discordAuthorizeUrl: 'https://discord.com/oauth2/authorize?client_id=1',
})

const STATUS = {
	hasPlus: true,
	linked: true,
	supporter: { granted: true, grantedAt: '2026-10-20T12:00:00Z' },
	vip: { lastPaidAt: '2026-10-20T12:00:00Z', nextDueAt: '2026-11-21T12:00:00Z' },
}

const day = (iso: string) => new Date(iso).toLocaleDateString()

describe('benefit tiers helpers', () => {
	it('reads an older status answer without the tier fields', () => {
		expect(readStatus({ hasPlus: true })).toEqual({
			hasPlus: true,
			linked: false,
			discordLinked: false,
			hasEmail: false,
			supporter: null,
			vip: null,
		})
		const s = readStatus({})
		for (const k of ['plus', 'supporter', 'vip'] as const) expect(tierState(k, s)).toBeNull()
	})

	it("words the player's state per tier", () => {
		const s = readStatus(STATUS)
		expect(tierState('plus', s)).toBe('Active on your account')
		expect(tierState('supporter', s)).toBe(
			`Supporter reward claimed on ${day(STATUS.supporter.grantedAt)}`
		)
		expect(tierState('vip', s)).toBe(`Next VIP tokens on ${day(STATUS.vip.nextDueAt)}`)
		const none: BenefitsStatus = {
			hasPlus: false,
			linked: false,
			discordLinked: false,
			hasEmail: false,
			supporter: { granted: false, grantedAt: null },
			vip: { lastPaidAt: null, nextDueAt: null },
		}
		expect(tierState('supporter', none)).toBeNull()
		expect(tierState('vip', none)).toBeNull()
	})

	it('lists what a claim newly granted', () => {
		expect(
			grantedLines(readClaim({ granted: ['plus', 'supporter', 'vip', 'role:123'], vipBadge: true }))
		).toEqual([
			'Rec Room Plus is now on your account.',
			'Supporter reward: 20,000 tokens and the Supporter Badge.',
			'VIP Supporter: 15,000 tokens and the VIP Supporter Badge.',
		])
		expect(grantedLines(readClaim({ granted: [], tokensAwarded: 500 }))).toEqual([
			'A welcome gift of 500 tokens.',
		])
		expect(readClaim({}).granted).toBeNull()
	})
})

describe('benefits panel', () => {
	it('says what linking Discord does, in the original short wording', async () => {
		mockFetch(({ url }) => (url === '/api/benefits/status' ? { json: STATUS } : { json: {} }))
		renderWith(<SiteApp />, { path: '/claim', config: OPEN, session: signedIn([]) })
		expect(
			await screen.findByText(/carry the roles you hold in our server into the game/)
		).toBeInTheDocument()
		expect(screen.getByText(/also get Rec Room Plus on their account/)).toBeInTheDocument()
		expect(screen.getByText(/can claim on one RecFlare account only/)).toBeInTheDocument()
		// no tier breakdown any more
		expect(screen.queryByText('What each tier gives')).toBeNull()
		expect(screen.queryByRole('list', { name: 'Tiers' })).toBeNull()
		expect(screen.getByRole('button', { name: 'Re-verify with Discord' })).toBeInTheDocument()
	})

	it('unlinks Discord after a confirm and shows the new status', async () => {
		const calls = mockFetch(({ url }) => {
			if (url === '/api/benefits/status')
				return { json: { ...STATUS, discordLinked: true, hasEmail: true } }
			if (url === '/api/benefits/unlink')
				return { json: { hasPlus: false, linked: false, discordLinked: false, hasEmail: true } }
			return { json: {} }
		})
		const user = userEvent.setup()
		renderWith(<SiteApp />, { path: '/claim', config: OPEN, session: signedIn([]) })
		await user.click(await screen.findByRole('button', { name: 'Unlink Discord' }))
		const dialog = await screen.findByRole('alertdialog')
		await user.click(within(dialog).getByRole('button', { name: 'Unlink' }))
		expect(
			await screen.findByText('Your Discord has been unlinked from this account.')
		).toBeInTheDocument()
		const unlink = calls.find((c) => c.url === '/api/benefits/unlink')!
		expect(unlink.method).toBe('POST')
		expect(unlink.body).toEqual({})
		expect(unlink.headers.Authorization).toMatch(/^Bearer /)
		await waitFor(() =>
			expect(screen.queryByRole('button', { name: 'Unlink Discord' })).not.toBeInTheDocument()
		)
	})

	it('asks for an email before unlinking', async () => {
		const calls = mockFetch(({ url }) =>
			url === '/api/benefits/status'
				? { json: { ...STATUS, discordLinked: true, hasEmail: false } }
				: { json: {} }
		)
		renderWith(<SiteApp />, { path: '/claim', config: OPEN, session: signedIn([]) })
		expect(await screen.findByText(/Add an email to this account/)).toBeInTheDocument()
		expect(screen.queryByRole('button', { name: 'Unlink Discord' })).not.toBeInTheDocument()
		expect(calls.some((c) => c.url === '/api/benefits/unlink')).toBe(false)
	})

	it('shows what a claim newly granted', async () => {
		sessionStorage.setItem(CLAIM_STATE_KEY, 'st8')
		const calls = mockFetch(({ url }) => {
			if (url === '/api/benefits/claim') {
				return {
					json: {
						hasPlus: true,
						discordUsername: 'player',
						tokensAwarded: null,
						granted: ['supporter', 'vip'],
						supporterBadge: true,
						vipBadge: true,
						vipNextDueAt: '2026-11-21T12:00:00Z',
					},
				}
			}
			if (url === '/api/benefits/status') return { json: STATUS }
			return { json: {} }
		})
		renderWith(<SiteApp />, {
			path: '/claim?code=abc&state=st8',
			config: OPEN,
			session: signedIn([]),
		})
		expect(await screen.findByText('Verified as player')).toBeInTheDocument()
		const result = screen.getByText('Newly granted:').closest('[role=status]') as HTMLElement
		expect(result).toHaveTextContent('Supporter reward: 20,000 tokens and the Supporter Badge.')
		expect(result).toHaveTextContent('VIP Supporter: 15,000 tokens and the VIP Supporter Badge.')
		expect(result).toHaveTextContent(`Next VIP tokens on ${day('2026-11-21T12:00:00Z')}`)
		expect(calls.find((c) => c.url === '/api/benefits/claim')!.body).toEqual({ code: 'abc' })
		expect(window.location.search).toBe('')
	})

	it('says when everything is already claimed', async () => {
		sessionStorage.setItem(CLAIM_STATE_KEY, 'st9')
		mockFetch(({ url }) =>
			url === '/api/benefits/claim'
				? { json: { hasPlus: true, discordUsername: 'player', tokensAwarded: null, granted: [] } }
				: { json: {} }
		)
		renderWith(<SiteApp />, {
			path: '/claim?code=def&state=st9',
			config: OPEN,
			session: signedIn([]),
		})
		expect(
			await screen.findByText("Everything you're eligible for is already claimed.")
		).toBeInTheDocument()
	})

	it('keeps the earlier message for a server without `granted`', async () => {
		sessionStorage.setItem(CLAIM_STATE_KEY, 'st10')
		mockFetch(({ url }) =>
			url === '/api/benefits/claim'
				? { json: { hasPlus: true, discordUsername: 'player', tokensAwarded: 250 } }
				: { json: {} }
		)
		renderWith(<SiteApp />, {
			path: '/claim?code=ghi&state=st10',
			config: OPEN,
			session: signedIn([]),
		})
		expect(await screen.findByText(/Plus is on your account/)).toBeInTheDocument()
		expect(screen.getByText(/A welcome gift of 250 tokens/)).toBeInTheDocument()
	})
})
