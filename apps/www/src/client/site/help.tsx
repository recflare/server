/**
 * The help center: a static, self-serve knowledge base. `/help` is the
 * landing (search, topic blocks, promoted articles); `/help/c/:id` is a topic and `/help/:slug` is
 * one article, laid out like a help desk. No sign-in and no tickets, so
 * it renders without the game config and works for locked-out players. Content: `help-content.ts`.
 */
import { ArrowLeft, ChevronRight, Download, Search } from 'lucide-react'
import { Fragment, useMemo, useState } from 'react'

import { DiscordIcon } from '@/components/layout'
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from '@/components/ui/breadcrumb'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useConfigMaybe } from '@/lib/config'
import { useDocumentTitle } from '@/lib/hooks'
import { Link, navigate, useLocation } from '@/lib/router'
import { cn } from '@/lib/utils'

import {
	articleBySlug,
	articlesInCategory,
	categoryById,
	HELP_CATEGORIES,
	promotedArticles,
	searchArticles,
} from './help-content'

import type { ReactNode } from 'react'
import type { Block, HelpArticle } from './help-content'

const linkClass =
	'font-medium text-primary underline-offset-4 hover:underline outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 rounded-sm'

/** Inline text with `[label](href)` links, `**bold**` and `` `code` ``; nothing else. */
function renderInline(text: string): ReactNode[] {
	const nodes: ReactNode[] = []
	const re = /\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`/g
	let last = 0
	let i = 0
	let m: RegExpExecArray | null
	while ((m = re.exec(text)) !== null) {
		if (m.index > last) nodes.push(text.slice(last, m.index))
		if (m[1] !== undefined && m[2] !== undefined) {
			const href = m[2]
			if (/^https?:\/\//.test(href)) {
				nodes.push(
					<a key={i} href={href} target="_blank" rel="noopener noreferrer" className={linkClass}>
						{m[1]}
					</a>
				)
			} else {
				nodes.push(
					<Link key={i} href={href} className={linkClass}>
						{m[1]}
					</Link>
				)
			}
		} else if (m[3] !== undefined) {
			nodes.push(
				<strong key={i} className="font-semibold text-foreground">
					{m[3]}
				</strong>
			)
		} else if (m[4] !== undefined) {
			nodes.push(
				<code key={i} className="rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">
					{m[4]}
				</code>
			)
		}
		last = re.lastIndex
		i++
	}
	if (last < text.length) nodes.push(text.slice(last))
	return nodes
}

/** A URL-safe id for a heading, used by the "On this page" anchors. */
function slugify(s: string): string {
	return s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
}

function BlockView({ block }: { block: Block }) {
	switch (block.k) {
		case 'h': {
			const id = slugify(block.text)
			return (
				<h2
					id={id}
					className="group mt-8 scroll-mt-24 text-lg font-semibold tracking-tight first:mt-0"
				>
					<a href={`#${id}`} className="no-underline">
						{block.text}
						<span
							aria-hidden
							className="ml-2 text-primary opacity-0 transition-opacity group-hover:opacity-100"
						>
							#
						</span>
					</a>
				</h2>
			)
		}
		case 'p':
			return <p className="leading-relaxed text-muted-foreground">{renderInline(block.text)}</p>
		case 'ul':
			return (
				<ul className="grid list-disc gap-2 pl-5 text-muted-foreground marker:text-muted-foreground/50">
					{block.items.map((it, i) => (
						<li key={i} className="leading-relaxed">
							{renderInline(it)}
						</li>
					))}
				</ul>
			)
		case 'steps':
			return (
				<ol className="grid list-decimal gap-2 pl-5 text-muted-foreground marker:font-medium marker:text-foreground">
					{block.items.map((it, i) => (
						<li key={i} className="pl-1 leading-relaxed">
							{renderInline(it)}
						</li>
					))}
				</ol>
			)
		case 'note': {
			const tone = block.tone ?? 'note'
			const box = {
				note: 'border-border bg-muted/40',
				tip: 'border-success/30 bg-success/10',
				warning: 'border-warning/40 bg-warning/10',
			}[tone]
			const label = { note: 'Note', tip: 'Tip', warning: 'Warning' }[tone]
			const labelColor = {
				note: 'text-muted-foreground',
				tip: 'text-success-foreground',
				warning: 'text-warning-foreground',
			}[tone]
			return (
				<div className={cn('rounded-lg border px-4 py-3 text-sm leading-relaxed', box)}>
					<span className={cn('mb-1 block text-sm font-semibold', labelColor)}>{label}</span>
					<span className="text-muted-foreground">{renderInline(block.text)}</span>
				</div>
			)
		}
		case 'code':
			return (
				<pre className="overflow-x-auto rounded-lg border bg-muted/60 px-4 py-3 text-sm">
					<code className="font-mono text-foreground">{block.text}</code>
				</pre>
			)
	}
}

/** The top-of-article download button, wired to the config link for the platform (hidden if unset). */
function DownloadBanner({ kind }: { kind: 'quest' | 'pc' }) {
	const config = useConfigMaybe()
	const url = config?.links[kind === 'quest' ? 'questDownload' : 'pcDownload'] ?? null
	const label = kind === 'quest' ? 'Download the Quest APK' : 'Download the launcher'
	if (!url) {
		return (
			<div className="rounded-2xl bg-muted/50 px-5 py-4 text-sm text-muted-foreground">
				No download link here yet. Get it from the RecFlare Discord.
			</div>
		)
	}
	return (
		<a
			href={url}
			className="inline-flex h-12 items-center gap-2 justify-self-start rounded-full bg-primary px-6 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
		>
			<Download className="size-4" /> {label}
		</a>
	)
}

/** The closing block on the landing and topic pages: the way to reach a person. */
function ContactBlock() {
	const config = useConfigMaybe()
	const invite = config?.links.discordInvite
	if (!invite) return null
	return (
		<section className="grid justify-items-center gap-4 border-t pt-10 text-center">
			<div className="grid gap-1">
				<h2 className="text-2xl font-bold tracking-tight">
					Can&apos;t find what you&apos;re looking for?
				</h2>
				<p className="text-sm text-muted-foreground">
					Ask in the RecFlare Discord. A real person will reply.
				</p>
			</div>
			<div className="flex flex-wrap justify-center gap-2">
				<a
					href={invite}
					target="_blank"
					rel="noopener noreferrer"
					className="inline-flex items-center gap-2 rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground no-underline transition-colors hover:bg-primary/90 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
				>
					<DiscordIcon /> Open Discord
				</a>
			</div>
		</section>
	)
}

/** A search result: the article's title with its one-line summary. */
function ArticleRow({ article }: { article: HelpArticle }) {
	return (
		<Link
			href={`/help/${article.slug}`}
			className="group flex items-center gap-4 rounded-2xl px-5 py-4 text-foreground no-underline transition-colors hover:bg-muted/60 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
		>
			<span className="min-w-0 flex-1">
				<span className="block text-base font-semibold group-hover:text-primary">
					{article.title}
				</span>
				<span className="block truncate text-sm text-muted-foreground">{article.summary}</span>
			</span>
			<ChevronRight className="size-5 shrink-0 text-muted-foreground group-hover:text-primary" />
		</Link>
	)
}

/** A topic block on the landing: its icon, title and one line of what is inside. */
function CategoryBlock({ cat }: { cat: (typeof HELP_CATEGORIES)[number] }) {
	const Icon = cat.icon
	return (
		<Link
			href={`/help/c/${cat.id}`}
			className="group flex h-full flex-col items-center gap-4 rounded-3xl bg-card px-5 py-7 text-center text-foreground no-underline transition-colors outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
		>
			<span className="flex size-14 items-center justify-center rounded-2xl bg-primary/15 text-primary">
				<Icon className="size-7" strokeWidth={1.5} aria-hidden />
			</span>
			<span className="grid gap-1">
				<span className="text-lg font-bold group-hover:text-primary">{cat.title}</span>
				<span className="text-sm text-muted-foreground">{cat.description}</span>
			</span>
		</Link>
	)
}

/** The row under the header on inner help pages: where you are on the left, search on the right. */
function HelpSubNav({ crumbs }: { crumbs: Array<{ label: string; href?: string }> }) {
	const [q, setQ] = useState('')
	return (
		<div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b pb-4">
			<Breadcrumb>
				<BreadcrumbList>
					<BreadcrumbItem>
						<BreadcrumbLink asChild>
							<Link href="/help">RecFlare Help Center</Link>
						</BreadcrumbLink>
					</BreadcrumbItem>
					{crumbs.map((c) => (
						<Fragment key={c.label}>
							<BreadcrumbSeparator />
							<BreadcrumbItem>
								{c.href ? (
									<BreadcrumbLink asChild>
										<Link href={c.href}>{c.label}</Link>
									</BreadcrumbLink>
								) : (
									<BreadcrumbPage>{c.label}</BreadcrumbPage>
								)}
							</BreadcrumbItem>
						</Fragment>
					))}
				</BreadcrumbList>
			</Breadcrumb>
			<form
				role="search"
				aria-label="Search help"
				className="relative w-full sm:w-64"
				onSubmit={(e) => {
					e.preventDefault()
					const t = q.trim()
					if (t) navigate(`/help?q=${encodeURIComponent(t)}`)
				}}
			>
				<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
				<Input
					type="search"
					value={q}
					onChange={(e) => setQ(e.target.value)}
					placeholder="Search"
					aria-label="Search the help center"
					className="pl-9"
				/>
			</form>
		</div>
	)
}

/** `/help`: a search band, the topic blocks and the promoted articles (or search results). */
export function HelpCenter() {
	useDocumentTitle('Help center · RecFlare')
	const { query: urlQuery } = useLocation()
	const [query, setQuery] = useState(() => urlQuery.get('q') ?? '')
	const trimmed = query.trim()
	const results = useMemo(() => (trimmed ? searchArticles(trimmed) : []), [trimmed])

	return (
		<div className="grid gap-12">
			<header className="grid justify-items-center gap-7 rounded-3xl bg-card px-6 py-14 text-center ring-1 ring-border sm:py-20">
				<h1 className="text-5xl leading-none font-extrabold tracking-tighter sm:text-6xl">
					How can we help?
				</h1>
				<form
					onSubmit={(e) => e.preventDefault()}
					className="relative w-full max-w-2xl"
					role="search"
					aria-label="Search help"
				>
					<Search className="pointer-events-none absolute top-1/2 left-5 size-5 -translate-y-1/2 text-muted-foreground" />
					<Input
						type="search"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder="Search for an article"
						aria-label="Search the help center"
						className="h-14 rounded-full bg-background pr-6 pl-13 text-base md:text-base dark:bg-background"
					/>
				</form>
			</header>

			{trimmed ? (
				<section aria-label="Search results" className="mx-auto grid w-full max-w-4xl gap-2">
					<p className="px-3 text-sm text-muted-foreground">
						{results.length === 0
							? `No articles match “${trimmed}”. Try fewer or different words.`
							: `${results.length} ${results.length === 1 ? 'result' : 'results'} for “${trimmed}”`}
					</p>
					{results.map((a) => (
						<ArticleRow key={a.slug} article={a} />
					))}
					{results.length === 0 ? <ContactBlock /> : null}
				</section>
			) : (
				<>
					<section aria-label="Topics" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
						{HELP_CATEGORIES.filter((c) => articlesInCategory(c.id).length > 0).map((cat) => (
							<CategoryBlock key={cat.id} cat={cat} />
						))}
					</section>
					<section aria-labelledby="promoted-articles" className="grid gap-3">
						<h2 id="promoted-articles" className="text-2xl font-bold tracking-tight">
							Promoted articles
						</h2>
						<div className="grid gap-x-4 sm:grid-cols-2 lg:grid-cols-3">
							{promotedArticles().map((a) => (
								<ArticleRow key={a.slug} article={a} />
							))}
						</div>
					</section>
					<ContactBlock />
				</>
			)}
		</div>
	)
}

/** `/help/c/:id`, one topic's articles. */
export function HelpCategoryPage({ id }: { id: string }) {
	const cat = categoryById(id)
	useDocumentTitle(cat ? `${cat.title} · Help · RecFlare` : 'Help · RecFlare')

	if (!cat) {
		return (
			<div className="mx-auto grid max-w-2xl gap-4 py-16 text-center">
				<h1 className="text-5xl leading-none font-extrabold tracking-tighter">Topic not found</h1>
				<p className="text-muted-foreground">That help topic doesn&apos;t exist or was moved.</p>
				<Link href="/help" className={cn(linkClass, 'mx-auto inline-flex items-center gap-1')}>
					<ArrowLeft className="size-4" /> Back to the help center
				</Link>
			</div>
		)
	}

	const Icon = cat.icon
	return (
		<div className="mx-auto grid w-full max-w-4xl gap-8">
			<HelpSubNav crumbs={[{ label: cat.title }]} />
			<header className="flex flex-wrap items-center gap-5">
				<span className="flex size-16 shrink-0 items-center justify-center rounded-2xl bg-primary/15 text-primary">
					<Icon className="size-8" strokeWidth={1.5} aria-hidden />
				</span>
				<div className="grid gap-2">
					<h1 className="text-4xl leading-none font-extrabold tracking-tighter sm:text-5xl">
						{cat.title}
					</h1>
					<p className="max-w-prose text-lg text-muted-foreground">{cat.description}</p>
				</div>
			</header>
			<Card className="gap-1 p-2">
				{articlesInCategory(cat.id).map((a) => (
					<ArticleRow key={a.slug} article={a} />
				))}
			</Card>
			<ContactBlock />
		</div>
	)
}

/** `/help/:slug`, one article, or a not-found notice. */
export function HelpArticlePage({ slug }: { slug: string }) {
	const article = articleBySlug(slug)
	const invite = useConfigMaybe()?.links.discordInvite
	useDocumentTitle(article ? `${article.title} · Help · RecFlare` : 'Help · RecFlare')

	if (!article) {
		return (
			<div className="mx-auto grid max-w-2xl gap-4 py-16 text-center">
				<h1 className="text-5xl leading-none font-extrabold tracking-tighter">Article not found</h1>
				<p className="text-muted-foreground">That help article doesn&apos;t exist or was moved.</p>
				<Link href="/help" className={cn(linkClass, 'mx-auto inline-flex items-center gap-1')}>
					<ArrowLeft className="size-4" /> Back to the help center
				</Link>
			</div>
		)
	}

	const cat = categoryById(article.category)
	const section = articlesInCategory(article.category)
	const related = section.filter((a) => a.slug !== article.slug).slice(0, 5)
	const headings = article.body
		.filter((b): b is Extract<Block, { k: 'h' }> => b.k === 'h')
		.map((b) => ({ id: slugify(b.text), text: b.text }))
	const words = article.body.reduce((n, b) => {
		const t = b.k === 'ul' || b.k === 'steps' ? b.items.join(' ') : b.text
		return n + t.trim().split(/\s+/).filter(Boolean).length
	}, article.title.split(/\s+/).length)
	const minutes = Math.max(1, Math.round(words / 200))
	const sideLink =
		'block rounded-sm py-1.5 text-sm no-underline outline-none hover:text-primary focus-visible:ring-[3px] focus-visible:ring-ring/50'

	return (
		<div className="mx-auto grid w-full max-w-6xl gap-8">
			<HelpSubNav
				crumbs={[
					...(cat ? [{ label: cat.title, href: `/help/c/${cat.id}` }] : []),
					{ label: article.title },
				]}
			/>
			<div className="flex flex-col gap-10 lg:flex-row lg:items-start">
				<aside className="hidden w-60 shrink-0 lg:block">
					<div className="sticky top-24 grid gap-8">
						<nav aria-labelledby="section-articles" className="grid gap-2">
							<h2 id="section-articles" className="text-base font-bold">
								Articles in this section
							</h2>
							<ul className="grid">
								{section.map((a) => (
									<li key={a.slug}>
										<Link
											href={`/help/${a.slug}`}
											aria-current={a.slug === article.slug ? 'page' : undefined}
											className={cn(
												sideLink,
												a.slug === article.slug
													? 'font-semibold text-primary'
													: 'text-muted-foreground'
											)}
										>
											{a.title}
										</Link>
									</li>
								))}
							</ul>
						</nav>
						{headings.length >= 2 ? (
							<nav aria-labelledby="on-this-page" className="grid gap-2">
								<h2 id="on-this-page" className="text-base font-bold">
									On this page
								</h2>
								<ul className="grid">
									{headings.map((h) => (
										<li key={h.id}>
											<a href={`#${h.id}`} className={cn(sideLink, 'text-muted-foreground')}>
												{h.text}
											</a>
										</li>
									))}
								</ul>
							</nav>
						) : null}
					</div>
				</aside>

				<div className="grid min-w-0 flex-1 gap-6">
					<header className="grid gap-3 border-b pb-8">
						<h1 className="text-4xl leading-none font-extrabold tracking-tighter break-words sm:text-5xl">
							{article.title}
						</h1>
						<p className="max-w-prose text-lg text-muted-foreground md:text-xl">
							{article.summary}
						</p>
						<p className="text-sm text-muted-foreground">{minutes} min read</p>
					</header>

					{article.download ? <DownloadBanner kind={article.download} /> : null}

					<article className="grid max-w-prose gap-5 text-base leading-relaxed md:text-lg">
						{article.body.map((b, i) => (
							<BlockView key={i} block={b} />
						))}
					</article>

					<HelpfulFooter />
					{invite ? (
						<p className="text-center text-sm text-muted-foreground">
							Have more questions?{' '}
							<a href={invite} target="_blank" rel="noopener noreferrer" className={linkClass}>
								Ask in the Discord
							</a>
						</p>
					) : null}

					{related.length > 0 ? (
						<section aria-labelledby="related-articles" className="grid gap-2 border-t pt-8">
							<h2 id="related-articles" className="text-xl font-bold tracking-tight">
								Related articles
							</h2>
							<ul className="grid">
								{related.map((a) => (
									<li key={a.slug}>
										<Link href={`/help/${a.slug}`} className={cn(linkClass, 'inline-block py-1.5')}>
											{a.title}
										</Link>
									</li>
								))}
							</ul>
						</section>
					) : null}
				</div>
			</div>
		</div>
	)
}

/** A local-only "was this helpful?", no backend; it just acknowledges. */
function HelpfulFooter() {
	const [answered, setAnswered] = useState<boolean | null>(null)
	const btn =
		'min-w-20 rounded-full bg-muted px-5 py-1.5 font-medium transition-colors hover:bg-muted/70 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
	return (
		<div className="mt-2 grid justify-items-center gap-3 border-t pt-8 text-center text-sm">
			{answered === null ? (
				<>
					<span className="text-base font-medium">Was this article helpful?</span>
					<div className="flex gap-2">
						<button type="button" className={btn} onClick={() => setAnswered(true)}>
							Yes
						</button>
						<button type="button" className={btn} onClick={() => setAnswered(false)}>
							No
						</button>
					</div>
				</>
			) : (
				<span className="text-muted-foreground">
					{answered
						? 'Thanks for the feedback!'
						: 'Thanks. If you still need a hand, ask in the Discord.'}
				</span>
			)}
		</div>
	)
}
