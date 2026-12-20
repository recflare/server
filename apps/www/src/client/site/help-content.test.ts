import { describe, expect, it } from 'vitest'

import {
	articleBySlug,
	articlesInCategory,
	HELP_ARTICLES,
	HELP_CATEGORIES,
	searchArticles,
} from './help-content'

describe('help content', () => {
	it('every article has a known category and a unique slug', () => {
		const catIds = new Set(HELP_CATEGORIES.map((c) => c.id))
		const slugs = new Set<string>()
		for (const a of HELP_ARTICLES) {
			expect(catIds.has(a.category), `${a.slug} → ${a.category}`).toBe(true)
			expect(slugs.has(a.slug), `duplicate slug ${a.slug}`).toBe(false)
			expect(/^[a-z0-9-]+$/.test(a.slug), `slug ${a.slug}`).toBe(true)
			slugs.add(a.slug)
		}
	})

	it('every category has at least one article', () => {
		for (const c of HELP_CATEGORIES) {
			expect(articlesInCategory(c.id).length, c.id).toBeGreaterThan(0)
		}
	})

	it('every internal /help link points at a real article', () => {
		const slugs = new Set(HELP_ARTICLES.map((a) => a.slug))
		const re = /\]\((\/help\/[a-z0-9-]+)\)/g
		for (const a of HELP_ARTICLES) {
			const text = a.body
				.map((b) => (b.k === 'ul' || b.k === 'steps' ? b.items.join(' ') : b.text))
				.join(' ')
			let m: RegExpExecArray | null
			while ((m = re.exec(text)) !== null) {
				const slug = m[1]!.slice('/help/'.length)
				expect(slugs.has(slug), `${a.slug} links to missing ${m[1]}`).toBe(true)
			}
		}
	})

	it('search matches title, keywords and body, and ANDs terms', () => {
		expect(searchArticles('')).toStrictEqual([])
		expect(searchArticles('quest').map((a) => a.slug)).toContain('install-quest')
		// keyword-only hit (not in title/summary)
		expect(searchArticles('turnstile').map((a) => a.slug)).toContain('create-account')
		// both terms must appear in the same article
		const two = searchArticles('quest crash')
		expect(two.map((a) => a.slug)).toContain('quest-crash')
		expect(searchArticles('zzzznotathing')).toStrictEqual([])
	})

	it('articleBySlug finds and misses', () => {
		expect(articleBySlug('bans-appeals')?.title).toBe('Bans')
		expect(articleBySlug('nope')).toBeUndefined()
	})
})
