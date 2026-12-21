/**
 * A small, safe markdown parser for text that somebody else wrote (the AI moderation bot's report
 * details). It turns text into a plain data tree that `components/markdown.tsx` renders as React
 * elements, so nothing in the source is ever treated as HTML: a `<script>` in the text stays the
 * characters `<script>`.
 *
 * Covers what GitHub-flavoured markdown gives that text: headings, paragraphs (with hard line
 * breaks), bullet, numbered and task lists (nested, with continuation lines), fenced code blocks,
 * tables, block quotes, rules, and inline `code`, **bold**, *italic*, ~~strikethrough~~, links and
 * bare URLs. Images are not loaded: `![alt](url)` becomes a link to the URL. Anything else is kept
 * as text.
 */

export type Inline =
	| { t: 'text'; v: string }
	| { t: 'code'; v: string }
	| { t: 'br' }
	| { t: 'strong'; c: Inline[] }
	| { t: 'em'; c: Inline[] }
	| { t: 'del'; c: Inline[] }
	| { t: 'link'; href: string; c: Inline[] }

export type Align = 'left' | 'center' | 'right' | null

export interface ListItem {
	/** a task-list item's box: ticked or not; null for an ordinary item */
	checked: boolean | null
	blocks: Block[]
}

export type Block =
	| { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; content: Inline[] }
	| { type: 'paragraph'; content: Inline[] }
	| { type: 'list'; ordered: boolean; start: number; items: ListItem[] }
	| { type: 'code'; lang: string; code: string }
	| { type: 'table'; align: Align[]; header: Inline[][]; rows: Inline[][][] }
	| { type: 'quote'; blocks: Block[] }
	| { type: 'rule' }

// ---- Inline --------------------------------------------------------------------------------

const ESCAPABLE = /[\\`*_{}[\]()#+\-.!|<>~"']/

/**
 * Only these link targets are kept as links: http, https and mailto. Anything else
 * (`javascript:`, `data:`, `vbscript:`, relative paths) is shown as text.
 */
export function safeHref(href: string): string | null {
	const h = href.trim()
	if (/^https?:\/\/[^\s]/i.test(h) || /^mailto:[^\s]/i.test(h)) return h
	return null
}

function pushText(out: Inline[], v: string) {
	if (!v) return
	const last = out[out.length - 1]
	if (last?.t === 'text') last.v += v
	else out.push({ t: 'text', v })
}

const isWordChar = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c)

/** Where the closing `delim` of an emphasis run opened at `from` is, or -1. */
function findClose(s: string, delim: string, from: number): number {
	let i = from
	while (i < s.length) {
		const ch = s[i]!
		if (ch === '\\') {
			i += 2
			continue
		}
		if (ch === '`') {
			// skip a code span so its contents can't close the run
			const run = /^`+/.exec(s.slice(i))![0]
			const end = s.indexOf(run, i + run.length)
			i = end === -1 ? i + run.length : end + run.length
			continue
		}
		if (s.startsWith(delim, i) && i > from && s[i - 1] !== ' ') {
			// `*` closes only when it is not the start of a `**`, and `_` only at a word's end
			if (delim.length === 1 && s[i + 1] === delim[0]) {
				i += 2
				continue
			}
			// in a run of three, the last two close (`**bold *and italic***`)
			if (delim.length === 2 && s[i + 2] === delim[0]) {
				i++
				continue
			}
			if (delim[0] === '_' && isWordChar(s[i + delim.length])) {
				i += delim.length
				continue
			}
			return i
		}
		i++
	}
	return -1
}

const IMAGE_OR_LINK = /^(!?)\[([^\]]*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\)/
const BARE_URL = /^https?:\/\/[^\s<]+/i
const ANGLE_URL = /^<((?:https?:\/\/|mailto:)[^\s<>]+)>/i

/** A bare URL's end: sentence punctuation and an unmatched `)` are not part of it. */
function trimUrl(url: string): string {
	let u = url
	for (;;) {
		const last = u[u.length - 1]
		if (last && /[?!.,:;*_~'"]/.test(last)) {
			u = u.slice(0, -1)
			continue
		}
		if (last === ')') {
			const open = u.split('(').length - 1
			const close = u.split(')').length - 1
			if (close > open) {
				u = u.slice(0, -1)
				continue
			}
		}
		return u
	}
}

/** Pull what is inside a failed link or image out as ordinary inline content. */
function pushAll(out: Inline[], nodes: Inline[]) {
	for (const n of nodes) {
		if (n.t === 'text') pushText(out, n.v)
		else out.push(n)
	}
}

/**
 * Parse one line (or a joined paragraph) of inline markdown. `links` is false inside a link's
 * label, where a nested link is not allowed.
 */
export function parseInline(s: string, links = true): Inline[] {
	const out: Inline[] = []
	let i = 0
	while (i < s.length) {
		const ch = s[i]!
		if (ch === '\\' && s[i + 1] === '\n') {
			out.push({ t: 'br' })
			i += 2
			continue
		}
		if (ch === '\\' && i + 1 < s.length && ESCAPABLE.test(s[i + 1]!)) {
			pushText(out, s[i + 1]!)
			i += 2
			continue
		}
		if (ch === '\n') {
			const last = out[out.length - 1]
			if (last?.t === 'text' && / {2,}$/.test(last.v)) {
				last.v = last.v.replace(/ +$/, '')
				if (!last.v) out.pop()
				out.push({ t: 'br' })
			} else {
				if (last?.t === 'text') last.v = last.v.replace(/ +$/, '')
				pushText(out, ' ')
			}
			i++
			continue
		}
		if (ch === '`') {
			const run = /^`+/.exec(s.slice(i))![0]
			const end = s.indexOf(run, i + run.length)
			if (end !== -1) {
				let v = s.slice(i + run.length, end)
				if (v.length > 2 && v.startsWith(' ') && v.endsWith(' ') && v.trim()) v = v.slice(1, -1)
				out.push({ t: 'code', v })
				i = end + run.length
				continue
			}
			pushText(out, run)
			i += run.length
			continue
		}
		if (ch === '*' || ch === '_' || ch === '~') {
			const double = s[i + 1] === ch
			// a lone `~` is just a tilde ("~5 minutes")
			if (ch === '~' && !double) {
				pushText(out, ch)
				i++
				continue
			}
			const delim = double ? ch + ch : ch
			const opensWord = !(ch === '_' && isWordChar(s[i - 1]))
			const next = s[i + delim.length]
			if (opensWord && next !== undefined && next !== ' ' && next !== '\n' && next !== ch) {
				const close = findClose(s, delim, i + delim.length)
				if (close !== -1) {
					const inner = parseInline(s.slice(i + delim.length, close), links)
					if (ch === '~') out.push({ t: 'del', c: inner })
					else out.push(double ? { t: 'strong', c: inner } : { t: 'em', c: inner })
					i = close + delim.length
					continue
				}
			}
			pushText(out, delim)
			i += delim.length
			continue
		}
		if (ch === '[' || (ch === '!' && s[i + 1] === '[')) {
			const m = IMAGE_OR_LINK.exec(s.slice(i))
			if (m) {
				const image = m[1] === '!'
				const href = safeHref(m[3]!)
				if (image) {
					// an image is never loaded: it is a link to where it lives, named by its alt text
					const alt = m[2]!.trim()
					const label: Inline[] = [{ t: 'text', v: alt || 'image' }]
					if (href && links) out.push({ t: 'link', href, c: label })
					else pushText(out, alt)
				} else {
					const label = parseInline(m[2]!, false)
					if (href && links) out.push({ t: 'link', href, c: label })
					else pushAll(out, label)
				}
				i += m[0].length
				continue
			}
		}
		if (links && ch === '<') {
			const m = ANGLE_URL.exec(s.slice(i))
			const href = m && safeHref(m[1]!)
			if (m && href) {
				out.push({ t: 'link', href, c: [{ t: 'text', v: m[1]! }] })
				i += m[0].length
				continue
			}
		}
		if (links && (ch === 'h' || ch === 'H') && !isWordChar(s[i - 1])) {
			const m = BARE_URL.exec(s.slice(i))
			if (m) {
				const url = trimUrl(m[0])
				const href = safeHref(url)
				if (href) {
					out.push({ t: 'link', href, c: [{ t: 'text', v: url }] })
					i += url.length
					continue
				}
			}
		}
		pushText(out, ch)
		i++
	}
	return out
}

/** The plain text of inline content (for labels). */
export function plainText(nodes: Inline[]): string {
	return nodes
		.map((n) => {
			if (n.t === 'text' || n.t === 'code') return n.v
			if (n.t === 'br') return ' '
			return plainText(n.c)
		})
		.join('')
}

// ---- Blocks --------------------------------------------------------------------------------

const FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*([^`\s]*)[^`]*$/
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
const RULE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/
const QUOTE = /^ {0,3}>[ \t]?/
const ITEM = /^( *)([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/
const DELIM_ROW = /^ *\|? *:?-+:? *(?:\| *:?-+:? *)*\|? *$/
const TASK = /^\[([ xX])\](?:[ \t]+|$)/

const isBlank = (l: string) => l.trim() === ''
const indentOf = (l: string) => /^ */.exec(l)![0].length

/** Split a table row on `|`, ignoring escaped pipes and pipes inside code spans. */
function splitRow(line: string): string[] {
	let s = line.trim()
	if (s.startsWith('|')) s = s.slice(1)
	if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1)
	const cells: string[] = []
	let cur = ''
	let inCode = ''
	for (let i = 0; i < s.length; i++) {
		const ch = s[i]!
		if (ch === '\\' && s[i + 1] === '|') {
			cur += '|'
			i++
			continue
		}
		if (ch === '`') {
			const run = /^`+/.exec(s.slice(i))![0]
			if (!inCode) inCode = run
			else if (run === inCode) inCode = ''
			cur += run
			i += run.length - 1
			continue
		}
		if (ch === '|' && !inCode) {
			cells.push(cur.trim())
			cur = ''
			continue
		}
		cur += ch
	}
	cells.push(cur.trim())
	return cells
}

function isTableStart(lines: string[], i: number) {
	const l = lines[i]!
	const next = lines[i + 1]
	return l.includes('|') && next !== undefined && next.includes('-') && DELIM_ROW.test(next)
}

/** Whether `line` starts a block that interrupts a paragraph. */
function startsBlock(lines: string[], i: number) {
	const l = lines[i]!
	return (
		FENCE.test(l) ||
		HEADING.test(l) ||
		RULE.test(l) ||
		QUOTE.test(l) ||
		(ITEM.test(l) && indentOf(l) < 4 && !isBlank(ITEM.exec(l)![4]!)) ||
		isTableStart(lines, i)
	)
}

/** A list item's body, with a leading `[ ]` / `[x]` taken off as its task box. */
function listItem(body: string[]): ListItem {
	const first = body[0] ?? ''
	const task = TASK.exec(first)
	if (!task) return { checked: null, blocks: parseLines(body) }
	return {
		checked: task[1] !== ' ',
		blocks: parseLines([first.slice(task[0].length), ...body.slice(1)]),
	}
}

function parseLines(lines: string[]): Block[] {
	const blocks: Block[] = []
	let i = 0
	while (i < lines.length) {
		const line = lines[i]!
		if (isBlank(line)) {
			i++
			continue
		}

		// fenced code
		const fence = FENCE.exec(line)
		if (fence) {
			const marker = fence[1]!
			const pad = indentOf(line)
			const code: string[] = []
			i++
			while (i < lines.length) {
				const l = lines[i]!
				const t = l.trim()
				if (t.startsWith(marker) && /^[`~]+$/.test(t) && t[0] === marker[0]) {
					i++
					break
				}
				code.push(l.slice(Math.min(pad, indentOf(l))))
				i++
			}
			blocks.push({ type: 'code', lang: fence[2]!.toLowerCase(), code: code.join('\n') })
			continue
		}

		const heading = HEADING.exec(line)
		if (heading) {
			const level = heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6
			blocks.push({ type: 'heading', level, content: parseInline(heading[2]!) })
			i++
			continue
		}

		if (RULE.test(line)) {
			blocks.push({ type: 'rule' })
			i++
			continue
		}

		if (QUOTE.test(line)) {
			const inner: string[] = []
			while (i < lines.length && !isBlank(lines[i]!)) {
				const l = lines[i]!
				if (QUOTE.test(l)) inner.push(l.replace(QUOTE, ''))
				else if (startsBlock(lines, i)) break
				else inner.push(l) // lazy continuation
				i++
			}
			blocks.push({ type: 'quote', blocks: parseLines(inner) })
			continue
		}

		if (isTableStart(lines, i)) {
			const header = splitRow(line)
			const align: Align[] = splitRow(lines[i + 1]!).map((c) =>
				c.startsWith(':') && c.endsWith(':')
					? 'center'
					: c.endsWith(':')
						? 'right'
						: c.startsWith(':')
							? 'left'
							: null
			)
			i += 2
			const rows: Inline[][][] = []
			while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.includes('|')) {
				const cells = splitRow(lines[i]!)
				rows.push(header.map((_, c) => parseInline(cells[c] ?? '')))
				i++
			}
			blocks.push({ type: 'table', align, header: header.map((h) => parseInline(h)), rows })
			continue
		}

		const item = ITEM.exec(line)
		if (item && indentOf(line) < 4) {
			const ordered = /\d/.test(item[2]!)
			const kind = (m: RegExpExecArray) => (/\d/.test(m[2]!) ? m[2]!.slice(-1) : m[2]!)
			const myKind = kind(item)
			const baseIndent = item[1]!.length
			const items: ListItem[] = []
			let start = ordered ? Number.parseInt(item[2]!, 10) : 1
			if (!Number.isFinite(start)) start = 1
			while (i < lines.length) {
				const m = ITEM.exec(lines[i]!)
				if (!m || m[1]!.length !== baseIndent || kind(m) !== myKind) break
				const contentIndent = baseIndent + m[2]!.length + Math.max(1, Math.min(m[3]!.length, 4))
				const body: string[] = [m[4]!]
				i++
				while (i < lines.length) {
					const l = lines[i]!
					if (isBlank(l)) {
						// a blank line continues the item only if indented content follows
						let j = i + 1
						while (j < lines.length && isBlank(lines[j]!)) j++
						if (j < lines.length && indentOf(lines[j]!) >= contentIndent) {
							for (; i < j; i++) body.push('')
							continue
						}
						break
					}
					if (indentOf(l) >= contentIndent) {
						body.push(l.slice(contentIndent))
						i++
						continue
					}
					const sib = ITEM.exec(l)
					if (sib && sib[1]!.length <= baseIndent) break
					if (indentOf(l) > baseIndent) {
						body.push(l.trimStart())
						i++
						continue
					}
					// lazy paragraph continuation
					if (!startsBlock(lines, i) && !isBlank(body[body.length - 1] ?? '')) {
						body.push(l.trimStart())
						i++
						continue
					}
					break
				}
				items.push(listItem(body))
				// a blank line between sibling items
				let j = i
				while (j < lines.length && isBlank(lines[j]!)) j++
				const next = j < lines.length ? ITEM.exec(lines[j]!) : null
				if (next && next[1]!.length === baseIndent && kind(next) === myKind) i = j
				else break
			}
			blocks.push({ type: 'list', ordered, start, items })
			continue
		}

		// paragraph: lines keep their trailing spaces (two make a hard break) until the last
		const para: string[] = [line.trimStart()]
		i++
		while (i < lines.length && !isBlank(lines[i]!) && !startsBlock(lines, i)) {
			para.push(lines[i]!.trimStart())
			i++
		}
		blocks.push({ type: 'paragraph', content: parseInline(para.join('\n').trimEnd()) })
	}
	return blocks
}

/** Parse a markdown document. Anything that is not a string parses to nothing. */
export function parseMarkdown(source: string): Block[] {
	if (typeof source !== 'string') return []
	// a leading byte-order mark (U+FEFF) is not text
	const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source
	const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
	return parseLines(lines)
}
