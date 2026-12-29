import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Markdown } from './markdown'

function view(text: string, className?: string) {
	return render(<Markdown text={text} className={className} />)
}

describe('Markdown: syntax', () => {
	it('renders paragraphs, headings, emphasis, strikethrough, inline code and breaks', () => {
		const { container } = view(
			'## Title\n\nA **bold** and *italic* and ~~gone~~ with `code`.  \nNext line'
		)
		expect(screen.getByRole('heading', { level: 2, name: 'Title' })).toBeInTheDocument()
		expect(container.querySelector('strong')).toHaveTextContent('bold')
		expect(container.querySelector('em')).toHaveTextContent('italic')
		expect(container.querySelector('del')).toHaveTextContent('gone')
		expect(container.querySelector('p code')).toHaveTextContent('code')
		expect(container.querySelectorAll('p br')).toHaveLength(1)
	})

	it('renders bullet, numbered, nested and task lists', () => {
		view('- one\n  1. inner\n- two\n\n5. five\n6. six\n\n- [x] done\n- [ ] todo')
		const lists = screen.getAllByRole('list')
		expect(lists.length).toBeGreaterThanOrEqual(4)
		expect(screen.getAllByRole('listitem').length).toBe(7)
		const ordered = lists.find((l) => l.tagName === 'OL' && l.getAttribute('start') === '5')
		expect(ordered).toBeDefined()
		const boxes = screen.getAllByRole('checkbox')
		expect(boxes).toHaveLength(2)
		expect(boxes[0]).toBeChecked()
		expect(boxes[1]).not.toBeChecked()
		// read only: a moderator cannot tick the bot's task list
		expect(boxes[0]).toBeDisabled()
	})

	it('renders fenced code verbatim, as text', () => {
		const { container } = view('```js\nconst a = "<b>x</b>" * 2\n```')
		const code = container.querySelector('pre code')!
		expect(code.textContent).toBe('const a = "<b>x</b>" * 2')
		expect(code.querySelector('b')).toBeNull()
	})

	it('renders block quotes and rules', () => {
		const { container } = view('> quoted **text**\n\n---')
		expect(container.querySelector('blockquote strong')).toHaveTextContent('text')
		expect(screen.getByRole('separator')).toBeInTheDocument()
	})

	it('renders a GFM table with header cells, alignment and a scroll box', () => {
		view('| Name | Score |\n| :-- | --: |\n| Ann | **9** |\n| Bob | 4 |')
		const table = screen.getByRole('table')
		expect(
			within(table)
				.getAllByRole('columnheader')
				.map((c) => c.textContent)
		).toEqual(['Name', 'Score'])
		expect(within(table).getAllByRole('row')).toHaveLength(3)
		expect(within(table).getByRole('cell', { name: '9' }).querySelector('strong')).not.toBeNull()
		expect(within(table).getByRole('cell', { name: '9' })).toHaveClass('text-right')
		// wide tables scroll inside their own box instead of widening the page
		const box = table.parentElement!
		expect(box).toHaveClass('overflow-x-auto')
		expect(box).toHaveClass('min-w-0')
	})

	it('wraps long unbroken text instead of widening its box', () => {
		const { container } = view('x'.repeat(300))
		const root = container.firstElementChild!
		expect(root).toHaveClass('min-w-0')
		expect(root).toHaveClass('break-words')
	})

	it('renders nothing for empty or missing text', () => {
		const { container } = view('')
		expect(container.firstElementChild?.children).toHaveLength(0)
		const none = render(<Markdown text={null as never} />)
		expect(none.container.firstElementChild?.children).toHaveLength(0)
	})

	it('takes a class name', () => {
		const { container } = view('hi', 'max-w-prose')
		expect(container.firstElementChild).toHaveClass('max-w-prose')
	})
})

describe('Markdown: safety', () => {
	it('shows a script tag as text, never as an element', () => {
		const { container } = view('before <script>alert(1)</script> after')
		expect(container.querySelector('script')).toBeNull()
		expect(container).toHaveTextContent('before <script>alert(1)</script> after')
	})

	it('shows an img tag with an onerror handler as text', () => {
		const { container } = view('<img src=x onerror=alert(1)>')
		expect(container.querySelector('img')).toBeNull()
		expect(container.querySelector('[onerror]')).toBeNull()
		expect(container).toHaveTextContent('<img src=x onerror=alert(1)>')
	})

	it('shows other raw HTML (iframe, style, a, event handlers) as text', () => {
		const { container } = view(
			'<iframe src="//evil.example"></iframe>\n\n<a href="javascript:alert(1)" onclick="x()">hi</a>\n\n<style>*{display:none}</style>'
		)
		expect(container.querySelector('iframe, style, a, [onclick]')).toBeNull()
		expect(container).toHaveTextContent('<iframe src="//evil.example"></iframe>')
	})

	it('shows HTML inside code spans, fences, table cells and headings as text', () => {
		const { container } = view(
			'# <b>h</b>\n\n`<i>c</i>`\n\n```\n<u>f</u>\n```\n\n| <s>h</s> |\n| --- |\n| <em>c</em> |'
		)
		expect(container.querySelector('b, i, u, s')).toBeNull()
		expect(container.querySelectorAll('em')).toHaveLength(0)
	})

	it('drops javascript:, data: and vbscript: link targets to plain text', () => {
		const { container } = view(
			'[a](javascript:alert(1)) [b](data:text/html,<script>alert(1)</script>) [c](vbscript:msgbox(1)) [d](JaVaScRiPt:alert(1))'
		)
		expect(container.querySelector('a')).toBeNull()
		expect(container.querySelector('[href]')).toBeNull()
		expect(container).toHaveTextContent('a b c d')
	})

	it('opens safe links in a new tab without referrer or opener', () => {
		view('[site](https://example.com/x) [mail](mailto:a@example.com) [http](http://example.com)')
		for (const name of ['site', 'mail', 'http']) {
			const a = screen.getByRole('link', { name })
			expect(a).toHaveAttribute('target', '_blank')
			expect(a).toHaveAttribute('rel', 'noreferrer noopener')
		}
		expect(screen.getByRole('link', { name: 'site' })).toHaveAttribute(
			'href',
			'https://example.com/x'
		)
	})

	it('links a bare URL the same safe way', () => {
		view('go to https://example.com/a now')
		const a = screen.getByRole('link', { name: 'https://example.com/a' })
		expect(a).toHaveAttribute('target', '_blank')
		expect(a).toHaveAttribute('rel', 'noreferrer noopener')
	})

	it('never loads an image: a link to its URL labelled with the alt text', () => {
		const { container } = view('![evil pic](https://evil.example/a.png)')
		expect(container.querySelector('img, picture, source, video, audio, object, embed')).toBeNull()
		const a = screen.getByRole('link', { name: 'evil pic' })
		expect(a).toHaveAttribute('href', 'https://evil.example/a.png')
		expect(a).toHaveAttribute('target', '_blank')
		expect(a).toHaveAttribute('rel', 'noreferrer noopener')
	})

	it('never loads an image inside a link either', () => {
		const { container } = view('[![alt](https://evil.example/a.png)](https://example.com)')
		expect(container.querySelector('img')).toBeNull()
	})

	it('renders an image with an unsafe target as plain text', () => {
		const { container } = view('![x](javascript:alert(1)) ![y](data:image/png;base64,AAAA)')
		expect(container.querySelector('img, a')).toBeNull()
		expect(container).toHaveTextContent('x y')
	})

	it('creates no event handler or style attribute anywhere, whatever the input', () => {
		const { container } = view(
			'**<b onmouseover=alert(1)>x</b>** [l](https://e.example "t\\" onmouseover=\\"alert(1)") `<img onerror=1>` ![i](https://e.example/a.png)'
		)
		for (const el of container.querySelectorAll('*')) {
			for (const attr of el.getAttributeNames()) {
				expect(attr.startsWith('on'), `${el.tagName} ${attr}`).toBe(false)
				expect(attr).not.toBe('style')
			}
		}
	})

	it('has no dangerouslySetInnerHTML in the source', async () => {
		const src = await import('./markdown.tsx?raw')
		expect(src.default).not.toMatch(/dangerouslySetInnerHTML|innerHTML/)
	})
})
