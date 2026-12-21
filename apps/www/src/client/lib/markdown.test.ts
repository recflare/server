import { describe, expect, it } from 'vitest'

import { parseInline, parseMarkdown, plainText, safeHref } from './markdown'

import type { Block } from './markdown'

type ListBlock = Extract<Block, { type: 'list' }>
type ParagraphBlock = Extract<Block, { type: 'paragraph' }>
type TableBlock = Extract<Block, { type: 'table' }>

describe('safeHref', () => {
	it('keeps only http, https and mailto', () => {
		expect(safeHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1')
		expect(safeHref('HTTP://example.com')).toBe('HTTP://example.com')
		expect(safeHref('mailto:a@example.com')).toBe('mailto:a@example.com')
		for (const bad of [
			'javascript:alert(1)',
			'JaVaScRiPt:alert(1)',
			' javascript:alert(1)',
			'java\nscript:alert(1)',
			'data:text/html,<script>alert(1)</script>',
			'vbscript:msgbox(1)',
			'file:///etc/passwd',
			'//evil.example',
			'/relative',
			'#anchor',
			'https://',
			'',
		]) {
			expect(safeHref(bad), bad).toBeNull()
		}
	})
})

describe('parseInline', () => {
	it('handles code, bold, italic, strikethrough and escapes', () => {
		expect(parseInline('**Status: beta.** use `rf.net` or *this* \\*not\\* ~~old~~')).toEqual([
			{ t: 'strong', c: [{ t: 'text', v: 'Status: beta.' }] },
			{ t: 'text', v: ' use ' },
			{ t: 'code', v: 'rf.net' },
			{ t: 'text', v: ' or ' },
			{ t: 'em', c: [{ t: 'text', v: 'this' }] },
			{ t: 'text', v: ' *not* ' },
			{ t: 'del', c: [{ t: 'text', v: 'old' }] },
		])
	})

	it('leaves snake_case, lone stars and unclosed markers as text', () => {
		expect(parseInline('snake_case_name stays')).toEqual([
			{ t: 'text', v: 'snake_case_name stays' },
		])
		expect(parseInline('2 * 3 and ~~open')).toEqual([{ t: 'text', v: '2 * 3 and ~~open' }])
		expect(parseInline('`q * v` and 2 * 3')).toEqual([
			{ t: 'code', v: 'q * v' },
			{ t: 'text', v: ' and 2 * 3' },
		])
	})

	it('nests emphasis', () => {
		expect(parseInline('**bold *and italic***')).toEqual([
			{
				t: 'strong',
				c: [
					{ t: 'text', v: 'bold ' },
					{ t: 'em', c: [{ t: 'text', v: 'and italic' }] },
				],
			},
		])
	})

	it('links only safe targets; the rest become their label as text', () => {
		expect(parseInline('[docs](https://example.com/a)')).toEqual([
			{ t: 'link', href: 'https://example.com/a', c: [{ t: 'text', v: 'docs' }] },
		])
		expect(parseInline('[x](javascript:alert(1))')).toEqual([{ t: 'text', v: 'x' }])
		expect(parseInline('[x](data:text/html,hi)')).toEqual([{ t: 'text', v: 'x' }])
		expect(parseInline('[x](vbscript:msgbox)')).toEqual([{ t: 'text', v: 'x' }])
		expect(parseInline('[x](/relative)')).toEqual([{ t: 'text', v: 'x' }])
	})

	it('turns an image into a link to its URL, labelled with the alt text, never an image node', () => {
		expect(parseInline('![a cat](https://evil.example/a.png)')).toEqual([
			{ t: 'link', href: 'https://evil.example/a.png', c: [{ t: 'text', v: 'a cat' }] },
		])
		expect(parseInline('![](https://evil.example/a.png)')).toEqual([
			{ t: 'link', href: 'https://evil.example/a.png', c: [{ t: 'text', v: 'image' }] },
		])
		// an image with an unsafe target is just its alt text
		expect(parseInline('![x](javascript:alert(1))')).toEqual([{ t: 'text', v: 'x' }])
		expect(JSON.stringify(parseInline('![x](https://evil.example/a.png)'))).not.toContain('"img"')
	})

	it('autolinks bare http(s) URLs and <url>, without trailing punctuation', () => {
		expect(parseInline('see https://example.com/a.')).toEqual([
			{ t: 'text', v: 'see ' },
			{
				t: 'link',
				href: 'https://example.com/a',
				c: [{ t: 'text', v: 'https://example.com/a' }],
			},
			{ t: 'text', v: '.' },
		])
		expect(parseInline('<https://example.com/b>')).toEqual([
			{
				t: 'link',
				href: 'https://example.com/b',
				c: [{ t: 'text', v: 'https://example.com/b' }],
			},
		])
		expect(parseInline('(https://example.com/w_(x))')).toEqual([
			{ t: 'text', v: '(' },
			{
				t: 'link',
				href: 'https://example.com/w_(x)',
				c: [{ t: 'text', v: 'https://example.com/w_(x)' }],
			},
			{ t: 'text', v: ')' },
		])
		// not a link label inside a link
		expect(parseInline('[https://a.example](https://b.example)')).toEqual([
			{
				t: 'link',
				href: 'https://b.example',
				c: [{ t: 'text', v: 'https://a.example' }],
			},
		])
	})

	it('keeps raw HTML as text', () => {
		expect(parseInline('Hi <script>alert(1)</script> <img src=x onerror=alert(1)>')).toEqual([
			{ t: 'text', v: 'Hi <script>alert(1)</script> <img src=x onerror=alert(1)>' },
		])
		expect(parseInline('<javascript:alert(1)>')).toEqual([
			{ t: 'text', v: '<javascript:alert(1)>' },
		])
	})

	it('makes hard line breaks of two spaces or a backslash, soft ones a space', () => {
		expect(parseInline('a  \nb')).toEqual([
			{ t: 'text', v: 'a' },
			{ t: 'br' },
			{ t: 'text', v: 'b' },
		])
		expect(parseInline('a\\\nb')).toEqual([
			{ t: 'text', v: 'a' },
			{ t: 'br' },
			{ t: 'text', v: 'b' },
		])
		expect(parseInline('a\nb')).toEqual([{ t: 'text', v: 'a b' }])
	})

	it('gives plain text of nested content', () => {
		expect(plainText(parseInline('a **b `c`** [d](https://e.example)'))).toBe('a b c d')
	})
})

describe('parseMarkdown', () => {
	it('parses paragraphs and joins wrapped lines', () => {
		expect(parseMarkdown('one\ntwo\n\nthree')).toEqual([
			{ type: 'paragraph', content: [{ t: 'text', v: 'one two' }] },
			{ type: 'paragraph', content: [{ t: 'text', v: 'three' }] },
		])
		expect(parseMarkdown('')).toEqual([])
		expect(parseMarkdown('   \n\n')).toEqual([])
	})

	it('parses headings of every level, and a hard break inside a paragraph', () => {
		const blocks = parseMarkdown('# One\n\n### Three\n\n###### Six\n\nline  \nbreak')
		expect(blocks.map((b) => (b.type === 'heading' ? b.level : b.type))).toEqual([
			1,
			3,
			6,
			'paragraph',
		])
		expect(blocks[3]).toEqual({
			type: 'paragraph',
			content: [{ t: 'text', v: 'line' }, { t: 'br' }, { t: 'text', v: 'break' }],
		})
	})

	it('parses fenced code verbatim, with its language, and runs an unclosed fence to the end', () => {
		const [code] = parseMarkdown(
			'```csharp\nvoid Update() { x = a * b; }\n  // **not bold** <b>x</b>\n```'
		)
		expect(code).toEqual({
			type: 'code',
			lang: 'csharp',
			code: 'void Update() { x = a * b; }\n  // **not bold** <b>x</b>',
		})
		expect(parseMarkdown('~~~\nopen\nstill code')).toEqual([
			{ type: 'code', lang: '', code: 'open\nstill code' },
		])
	})

	it('parses block quotes (with lazy lines and nested blocks) and rules', () => {
		const [quote, rule] = parseMarkdown('> **Tip:** a note\nmore\n> - item\n\n---')
		expect(quote?.type).toBe('quote')
		expect((quote as Extract<Block, { type: 'quote' }>).blocks.map((b) => b.type)).toEqual([
			'paragraph',
			'list',
		])
		expect(rule).toEqual({ type: 'rule' })
		expect(parseMarkdown('***')).toEqual([{ type: 'rule' }])
	})

	it('parses bullet and numbered lists, keeping the start number', () => {
		const [ul, ol] = parseMarkdown('- one\n- two\n  wrapped\n\n3. three\n4. four') as [
			ListBlock,
			ListBlock,
		]
		expect(ul.ordered).toBe(false)
		expect(ul.items).toHaveLength(2)
		expect(ul.items[1]).toEqual({
			checked: null,
			blocks: [{ type: 'paragraph', content: [{ t: 'text', v: 'two wrapped' }] }],
		})
		expect(ol.ordered).toBe(true)
		expect(ol.start).toBe(3)
		expect(ol.items).toHaveLength(2)
	})

	it('nests lists', () => {
		const [list] = parseMarkdown('- a\n  - b\n    1. c\n- d') as [ListBlock]
		expect(list.items).toHaveLength(2)
		const inner = list.items[0]!.blocks[1] as ListBlock
		expect(inner.type).toBe('list')
		expect(inner.items[0]!.blocks[0]).toEqual({
			type: 'paragraph',
			content: [{ t: 'text', v: 'b' }],
		})
		const innermost = inner.items[0]!.blocks[1] as ListBlock
		expect(innermost.ordered).toBe(true)
	})

	it('parses task list items', () => {
		const [list] = parseMarkdown('- [x] done\n- [ ] todo\n- [X] also\n- plain\n- [x]nospace') as [
			ListBlock,
		]
		expect(list.items.map((i) => i.checked)).toEqual([true, false, true, null, null])
		expect(list.items[0]!.blocks).toEqual([
			{ type: 'paragraph', content: [{ t: 'text', v: 'done' }] },
		])
	})

	it('parses a GFM table with alignment, escaped pipes, code pipes and short rows', () => {
		const [table] = parseMarkdown(
			'| a | b | c |\n| :-- | :-: | --: |\n| `x | y` | 1 \\| 2 | |\n| only |'
		) as [TableBlock]
		expect(table.type).toBe('table')
		expect(table.align).toEqual(['left', 'center', 'right'])
		expect(table.header).toHaveLength(3)
		expect(table.rows[0]![0]).toEqual([{ t: 'code', v: 'x | y' }])
		expect(table.rows[0]![1]).toEqual([{ t: 'text', v: '1 | 2' }])
		expect(table.rows[0]![2]).toEqual([])
		expect(table.rows[1]).toHaveLength(3)
	})

	it('does not read a lone pipe line as a table', () => {
		expect(parseMarkdown('a | b\nplain')[0]?.type).toBe('paragraph')
	})

	it('keeps raw HTML blocks as paragraph text', () => {
		expect(parseMarkdown('<script>alert(1)</script>')).toEqual([
			{ type: 'paragraph', content: [{ t: 'text', v: '<script>alert(1)</script>' }] },
		])
		expect(parseMarkdown('<img src=x onerror=alert(1)>')).toEqual([
			{ type: 'paragraph', content: [{ t: 'text', v: '<img src=x onerror=alert(1)>' }] },
		])
	})

	it('copes with odd input: CRLF, BOM, tabs, null-ish, huge and unicode', () => {
		expect(parseMarkdown('\uFEFFa\r\n\r\nb')).toHaveLength(2)
		// a tab is four spaces: too deep to start a list, so plain text
		expect(parseMarkdown('\t- a')[0]?.type).toBe('paragraph')
		expect(parseMarkdown(null as never)).toEqual([])
		expect(parseMarkdown(undefined as never)).toEqual([])
		expect(plainText((parseMarkdown('héllo 🚀 **ж**')[0] as ParagraphBlock).content)).toBe(
			'héllo 🚀 ж'
		)
		const big = Array.from({ length: 12_000 }, (_, i) => `- item ${i} **b**`).join('\n')
		const [list] = parseMarkdown(big) as [ListBlock]
		expect(list.items).toHaveLength(12_000)
	})

	it('does not blow up on pathological nesting or unbalanced markers', () => {
		const start = Date.now()
		parseMarkdown('*'.repeat(5000))
		parseMarkdown('['.repeat(3000) + '](x)')
		parseMarkdown('> '.repeat(200) + 'deep')
		parseMarkdown('`'.repeat(4000))
		expect(Date.now() - start).toBeLessThan(5000)
	})
})
