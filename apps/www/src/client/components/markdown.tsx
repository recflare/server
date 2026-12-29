/**
 * Renders the data tree `lib/markdown.ts` parses as React elements: every piece of the source
 * becomes a text node or an element this file chose, so no markdown can inject HTML, load an
 * image or run a script. Used for text a player's report quotes, shown to staff.
 */
import { useMemo } from 'react'

import { parseMarkdown, plainText } from '@/lib/markdown'
import { cn } from '@/lib/utils'

import type { ReactNode } from 'react'
import type { Block, Inline, ListItem } from '@/lib/markdown'

const linkClass =
	'font-medium text-primary underline underline-offset-4 decoration-primary/40 hover:decoration-primary rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

export function InlineView({ nodes }: { nodes: Inline[] }): ReactNode {
	return nodes.map((n, i) => {
		switch (n.t) {
			case 'text':
				return n.v
			case 'br':
				return <br key={i} />
			case 'code':
				return (
					<code
						key={i}
						className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.85em] break-words text-foreground"
					>
						{n.v}
					</code>
				)
			case 'strong':
				return (
					<strong key={i} className="font-semibold text-foreground">
						<InlineView nodes={n.c} />
					</strong>
				)
			case 'em':
				return (
					<em key={i}>
						<InlineView nodes={n.c} />
					</em>
				)
			case 'del':
				return (
					<del key={i} className="text-muted-foreground">
						<InlineView nodes={n.c} />
					</del>
				)
			case 'link':
				// the parser only ever hands over http, https and mailto targets
				return (
					<a key={i} href={n.href} target="_blank" rel="noreferrer noopener" className={linkClass}>
						<InlineView nodes={n.c} />
					</a>
				)
		}
	})
}

const ALIGN = { left: 'text-left', center: 'text-center', right: 'text-right' } as const

function TableView({ block }: { block: Extract<Block, { type: 'table' }> }) {
	const label = block.header.map((h) => plainText(h)).join(', ')
	return (
		<div
			role="region"
			aria-label={`Table: ${label}`}
			tabIndex={0}
			className="min-w-0 overflow-x-auto rounded-xl border outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
		>
			<table className="w-full border-collapse text-sm">
				<thead className="bg-muted/60">
					<tr>
						{block.header.map((cell, c) => (
							<th
								key={c}
								scope="col"
								className={cn(
									'px-3 py-2 align-bottom font-semibold text-foreground',
									ALIGN[block.align[c] ?? 'left']
								)}
							>
								<InlineView nodes={cell} />
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{block.rows.map((row, r) => (
						<tr key={r} className="border-t even:bg-muted/20">
							{row.map((cell, c) => (
								<td
									key={c}
									className={cn(
										'px-3 py-2 align-top leading-relaxed',
										ALIGN[block.align[c] ?? 'left']
									)}
								>
									<InlineView nodes={cell} />
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	)
}

function Item({ item }: { item: ListItem }) {
	const task = item.checked !== null
	// a tight item is one paragraph: render it inline, without a <p>
	const only = item.blocks.length === 1 ? item.blocks[0] : undefined
	const body =
		only?.type === 'paragraph' ? (
			<InlineView nodes={only.content} />
		) : (
			<div className="grid min-w-0 gap-2">
				<Blocks blocks={item.blocks} />
			</div>
		)
	return (
		<li className={cn('pl-1 leading-relaxed', task && 'flex list-none items-baseline gap-2')}>
			{task ? (
				<>
					<input
						type="checkbox"
						checked={item.checked === true}
						disabled
						readOnly
						aria-label={item.checked ? 'Done' : 'Not done'}
						className="translate-y-0.5 accent-primary"
					/>
					<div className="min-w-0 flex-1">{body}</div>
				</>
			) : (
				body
			)}
		</li>
	)
}

const HEADING_CLASS = {
	1: 'text-lg font-bold tracking-tight',
	2: 'text-base font-bold tracking-tight',
	3: 'text-base font-semibold',
	4: 'text-sm font-semibold',
	5: 'text-sm font-semibold text-muted-foreground',
	6: 'text-sm font-medium text-muted-foreground',
} as const

function BlockView({ block }: { block: Block }) {
	switch (block.type) {
		case 'heading': {
			const H = `h${block.level}` as const
			return (
				<H className={cn('mt-2 text-foreground first:mt-0', HEADING_CLASS[block.level])}>
					<InlineView nodes={block.content} />
				</H>
			)
		}
		case 'paragraph':
			return (
				<p className="leading-relaxed">
					<InlineView nodes={block.content} />
				</p>
			)
		case 'list': {
			const cls = cn(
				'grid gap-1.5 pl-6',
				block.ordered
					? 'list-decimal marker:font-semibold marker:text-foreground'
					: 'list-disc marker:text-muted-foreground'
			)
			const items = block.items.map((item, i) => <Item key={i} item={item} />)
			return block.ordered ? (
				<ol className={cls} start={block.start === 1 ? undefined : block.start}>
					{items}
				</ol>
			) : (
				<ul className={cls}>{items}</ul>
			)
		}
		case 'code':
			return (
				<pre
					role="region"
					tabIndex={0}
					aria-label={block.lang ? `${block.lang} code` : 'Code'}
					className="min-w-0 overflow-x-auto rounded-xl border bg-muted/40 px-3 py-2.5 text-xs leading-5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					<code className="font-mono text-foreground">{block.code}</code>
				</pre>
			)
		case 'table':
			return <TableView block={block} />
		case 'quote':
			return (
				<blockquote className="grid gap-2 border-l-2 pl-3 text-muted-foreground">
					<Blocks blocks={block.blocks} />
				</blockquote>
			)
		case 'rule':
			return <hr className="my-1 border-border" />
	}
}

function Blocks({ blocks }: { blocks: Block[] }) {
	return blocks.map((b, i) => <BlockView key={i} block={b} />)
}

/**
 * Markdown text as a column of blocks. Long unbroken text wraps; a wide table or code block
 * scrolls inside its own box.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
	const blocks = useMemo(() => {
		try {
			return parseMarkdown(text)
		} catch {
			// nothing a parser bug could do should take the page down: show the text as it is
			return text ? ([{ type: 'paragraph', content: [{ t: 'text', v: text }] }] as Block[]) : []
		}
	}, [text])
	return (
		<div
			data-slot="markdown"
			className={cn('grid min-w-0 gap-3 text-sm break-words [overflow-wrap:anywhere]', className)}
		>
			<Blocks blocks={blocks} />
		</div>
	)
}
