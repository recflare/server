/**
 * Messages (the dashboard's `/account/messages`, `/account/messages/<threadId>`): the same chat threads the game shows, read and
 * posted through the `chat` service's own endpoints (ported from the previous client).
 *
 * It polls rather than holding the game's notification socket. A message sent here still reaches
 * players in game live, because `chat` pushes it to them whoever posted it.
 *
 * New conversations are offered with FRIENDS only. `Friends` is the default chat privacy a player
 * has, and `chat` stores that setting without enforcing it, so the picker is what keeps the website
 * from being a way to message strangers. For the same reason messages from a player the viewer has
 * blocked are not shown.
 */
import { ArrowLeft, ChevronDown, MessageCircle, RotateCw, Search, Send, Users } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { PlayerAvatar } from '@/components/app/data'
import { EmptyState, ErrorState, ErrorText } from '@/components/app/feedback'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { ApiError, call, messageOf } from '@/lib/api'
import { useConfig } from '@/lib/config'
import { imageUrl } from '@/lib/domain'
import { localDateTime } from '@/lib/format'
import { Link, navigate } from '@/lib/router'
import { useSignedIn } from '@/lib/session'
import { cn } from '@/lib/utils'

import { clockTime, groupMessages, listTime } from './messages-format'

import type { FormEvent, RefObject } from 'react'

const THREAD_POLL_MS = 15_000
const MESSAGE_POLL_MS = 4_000
const THREAD_COUNT = 50
const MESSAGE_COUNT = 100
const MAX_LENGTH = 500

/** `senderPlayerId` of the join and leave notices. */
const SYSTEM_SENDER = -5
/** `RelationshipType.Friend`. */
const FRIEND = 3
/** `ChatModerationState.Hidden`. */
const HIDDEN = 2
/** The `ChatResult` a banned sender is refused with. */
const PLAYER_BANNED = 14
/** How close to the end, in pixels, still counts as reading the newest message. */
const STICK_PX = 80

interface ChatMessage {
	chatMessageId: number
	senderPlayerId: number
	contents: string
	timeSent: string
	moderationState: number
}

interface Thread {
	chatThreadId: number
	chatThreadName?: string | null
	playerIds: number[]
	lastReadMessageId: number
	latestMessage?: ChatMessage | null
}

type OpenThread = Thread & { messages: ChatMessage[] }

interface Relationship {
	PlayerID: number
	RelationshipType: number
	Ignored: number
}

interface PublicAccount {
	accountId: number
	username: string
	displayName?: string
	profileImage?: string | null
}

type Names = Map<number, PublicAccount>

const nameOf = (id: number, names: Names) => names.get(id)?.username ?? `player ${id}`

/**
 * The words in a message, or null for one only the game can draw (an invite, an image).
 * `contents` is the client's `{ Type, Version, Data }` envelope; Type 0 is text, and a Version 2
 * `Data` opens with a `<=>` marker the game strips.
 */
export function messageText(contents: string, names: Names): string | null {
	let envelope: { Type?: unknown; Version?: unknown; Data?: unknown }
	try {
		envelope = JSON.parse(contents) as typeof envelope
	} catch {
		return contents
	}
	if (envelope?.Type !== 0 || typeof envelope.Data !== 'string') return null
	const data = envelope.Version === 2 ? envelope.Data.replace(/^<=>/, '') : envelope.Data
	return data.replace(/<@U(\d+)>/g, (_, id: string) => `@${nameOf(Number(id), names)}`)
}

function titleOf(thread: Thread, me: number, names: Names): string {
	if (thread.chatThreadName) return thread.chatThreadName
	const others = thread.playerIds.filter((id) => id !== me)
	return others.length === 0 ? 'You' : others.map((id) => `@${nameOf(id, names)}`).join(', ')
}

/**
 * A thread's newer page laid over what is already shown, newest first. The send answers with a
 * shorter page than the poll asks for, and taking it alone would drop the older messages until the
 * next poll.
 */
function mergeMessages(next: ChatMessage[], shown: ChatMessage[]): ChatMessage[] {
	const byId = new Map([...shown, ...next].map((m) => [m.chatMessageId, m]))
	return [...byId.values()]
		.sort((a, b) => b.chatMessageId - a.chatMessageId)
		.slice(0, MESSAGE_COUNT)
}

/** Run `load` now and then every `ms`, skipping turns while the tab is hidden. */
function usePoll(load: (stale: () => boolean) => Promise<void>, ms: number, key: unknown) {
	const [error, setError] = useState('')
	const latest = useRef(load)
	latest.current = load
	useEffect(() => {
		let stopped = false
		let timer: number | undefined
		const stale = () => stopped
		const turn = async (first: boolean) => {
			if (first || document.visibilityState === 'visible') {
				try {
					await latest.current(stale)
					if (!stopped) setError('')
				} catch (err) {
					if (!stopped) setError(messageOf(err))
				}
			}
			// Chained rather than an interval, so a slow answer can't overlap the next request.
			if (!stopped) timer = window.setTimeout(() => void turn(false), ms)
		}
		void turn(true)
		return () => {
			stopped = true
			window.clearTimeout(timer)
		}
	}, [ms, key])
	return error
}

/** Where the inbox lives, and one conversation in it. */
export const MESSAGES_PATH = '/account/messages'
export const threadPath = (id: number) => `${MESSAGES_PATH}/${id}`

/** The dashboard's Messages section; `threadId` is the open conversation, if any. */
export function MessagesSection({ threadId }: { threadId: number | null }) {
	const { account } = useSignedIn()
	const { hosts } = useConfig()
	if (!hosts.chat) {
		return (
			<EmptyState icon={MessageCircle} title="Messages aren't available on this server">
				This server doesn&apos;t list a chat service.
			</EmptyState>
		)
	}
	return <Inbox me={account.accountId} openId={threadId} />
}

/** What a thread is called and drawn as: a person, a named or larger group, or just the viewer. */
function describe(thread: Thread, me: number, names: Names) {
	const others = thread.playerIds.filter((id) => id !== me)
	const group = !!thread.chatThreadName || others.length > 1
	const account = group ? undefined : names.get(others[0] ?? me)
	return { title: titleOf(thread, me, names), group, others, account }
}

/** A thread's picture: the other player's avatar, or a group glyph. */
function ThreadAvatar({
	info,
	className,
}: {
	info: ReturnType<typeof describe>
	className?: string
}) {
	const { hosts } = useConfig()
	if (info.group) {
		return (
			<span
				aria-hidden
				className={cn(
					'grid size-10 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground',
					className
				)}
			>
				<Users className="size-1/2" />
			</span>
		)
	}
	return (
		<PlayerAvatar
			src={imageUrl(hosts.img, info.account?.profileImage ?? null, 64)}
			name={info.account?.username ?? info.title}
			className={cn('size-10 shrink-0', className)}
		/>
	)
}

function ListSkeleton() {
	return (
		<div role="status" aria-label="Loading conversations" className="grid gap-1 px-2">
			{Array.from({ length: 7 }, (_, i) => (
				<div key={i} className="flex items-center gap-3 px-3 py-2.5">
					<Skeleton className="size-10 shrink-0 rounded-full" />
					<div className="grid flex-1 gap-2">
						<Skeleton className="h-3.5 w-1/2" />
						<Skeleton className="h-3 w-4/5" />
					</div>
				</div>
			))}
		</div>
	)
}

function Inbox({ me, openId }: { me: number; openId: number | null }) {
	const { hosts } = useConfig()
	const [threads, setThreads] = useState<Thread[] | null>(null)
	const [relationships, setRelationships] = useState<Relationship[]>([])
	const [names, setNames] = useState<Names>(new Map())
	const [starting, setStarting] = useState(false)
	const [startError, setStartError] = useState('')
	const [query, setQuery] = useState('')
	const [attempt, setAttempt] = useState(0)

	/** Add the names of any of these players not looked up yet. */
	const learn = async (ids: number[]) => {
		const unknown = [
			...new Set(ids.filter((id) => Number.isInteger(id) && id > 0 && !names.has(id))),
		]
		if (unknown.length === 0) return
		const found = await call<PublicAccount[]>(
			`${hosts.accounts}/account/bulk?id=${unknown.join(',')}`
		).catch(() => [])
		if (!Array.isArray(found)) return
		setNames((known) => new Map([...known, ...found.map((a) => [a.accountId, a] as const)]))
	}

	/** Loaded with the first thread list and kept: retried by the poll only until it succeeds. */
	const loaded = useRef<Relationship[] | null>(null)

	const error = usePoll(
		async (stale) => {
			// Together, so no preview is drawn before the blocked list is known.
			const [list, related] = await Promise.all([
				call<Thread[]>(`${hosts.chat}/thread?MessageCount=${THREAD_COUNT}`, { auth: true }),
				loaded.current ??
					call<Relationship[]>(`${hosts.api}/api/relationships/v2/get`, { auth: true }),
			])
			if (!Array.isArray(list) || !Array.isArray(related))
				throw new Error("The server's answer couldn't be read. Try again in a minute.")
			loaded.current = related
			if (stale()) return
			setThreads(list)
			setRelationships(related)
			await learn([...list.flatMap((t) => t.playerIds), ...related.map((r) => r.PlayerID)])
		},
		THREAD_POLL_MS,
		`${openId}:${attempt}`
	)

	const blocked = new Set(relationships.filter((r) => r.Ignored === 1).map((r) => r.PlayerID))
	const friends = relationships
		.filter((r) => r.RelationshipType === FRIEND && r.Ignored !== 1)
		.map((r) => r.PlayerID)
		.sort((a, b) => nameOf(a, names).localeCompare(nameOf(b, names)))

	const startWith = async (friendId: number) => {
		if (starting) return
		setStarting(true)
		setStartError('')
		try {
			const thread = await call<OpenThread>(`${hosts.chat}/thread/withmembers`, {
				auth: true,
				body: { form: { ids: String(friendId), messageCount: '1' } },
			})
			navigate(threadPath(thread.chatThreadId))
		} catch (err) {
			setStartError(messageOf(err))
		} finally {
			setStarting(false)
		}
	}

	const rows = (threads ?? []).map((thread) => {
		const latest = thread.latestMessage
		const unread =
			!!latest &&
			latest.senderPlayerId !== me &&
			latest.chatMessageId > thread.lastReadMessageId &&
			thread.chatThreadId !== openId
		const shown =
			!!latest && latest.moderationState !== HIDDEN && !blocked.has(latest.senderPlayerId)
		const text = shown
			? (messageText(latest.contents, names) ?? 'Sent something to view in game')
			: ''
		const preview =
			shown && latest.senderPlayerId === me ? `You: ${text}` : text.replace(/\s+/g, ' ').trim()
		return { thread, info: describe(thread, me, names), unread, preview, latest }
	})
	const needle = query.trim().toLowerCase()
	const visible = needle
		? rows.filter((r) => `${r.info.title} ${r.preview}`.toLowerCase().includes(needle))
		: rows
	const openSummary = threads?.find((t) => t.chatThreadId === openId)

	return (
		<div
			className={cn(
				'flex overflow-hidden bg-card ring-1 ring-foreground/10 md:h-[calc(100dvh-17rem)] md:min-h-[30rem] md:rounded-3xl',
				openId === null
					? 'h-[calc(100dvh-15rem)] min-h-[26rem] rounded-3xl'
					: 'max-md:fixed max-md:inset-0 max-md:z-[60] max-md:rounded-none'
			)}
		>
			<aside
				aria-label="Conversations"
				className={cn(
					'min-h-0 w-full min-w-0 flex-col md:flex md:w-80 md:shrink-0 md:border-r',
					openId === null ? 'flex' : 'hidden'
				)}
			>
				<div className="grid gap-2 p-3">
					<div className="relative">
						<Search
							className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
							aria-hidden
						/>
						<Input
							type="search"
							aria-label="Search conversations"
							placeholder="Search"
							autoComplete="off"
							className="rounded-full pl-9"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>
					<Select
						value=""
						disabled={starting || friends.length === 0}
						onValueChange={(v) => void startWith(Number(v))}
					>
						<SelectTrigger aria-label="New message" className="w-full rounded-full">
							<SelectValue
								placeholder={
									friends.length === 0 ? 'Add friends in game to message them' : 'New message to…'
								}
							/>
						</SelectTrigger>
						<SelectContent>
							{friends.map((id) => (
								<SelectItem key={id} value={String(id)}>
									@{nameOf(id, names)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<ErrorText>{startError}</ErrorText>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2">
					{threads === null && error ? (
						<div className="px-3">
							<ErrorState
								title="Couldn't load your conversations"
								error={error}
								onRetry={() => setAttempt((n) => n + 1)}
							/>
						</div>
					) : null}
					{threads === null && !error ? <ListSkeleton /> : null}
					{threads !== null && error ? (
						<p role="alert" className="px-5 pb-2 text-xs text-destructive">
							{error}
						</p>
					) : null}
					{threads?.length === 0 ? (
						<p className="px-5 py-8 text-center text-sm text-muted-foreground">
							No conversations yet. Pick a friend above to start one.
						</p>
					) : null}
					{threads && threads.length > 0 && visible.length === 0 ? (
						<p className="px-5 py-8 text-center text-sm text-muted-foreground">
							No conversations match &ldquo;{query.trim()}&rdquo;.
						</p>
					) : null}
					<ul className="grid gap-0.5 px-2">
						{visible.map(({ thread, info, unread, preview, latest }) => {
							const open = thread.chatThreadId === openId
							return (
								<li key={thread.chatThreadId}>
									<button
										type="button"
										aria-current={open ? 'true' : undefined}
										onClick={() => navigate(threadPath(thread.chatThreadId))}
										className={cn(
											'flex w-full items-center gap-3 rounded-2xl px-3 py-2.5 text-left transition-colors outline-none hover:bg-muted/70 focus-visible:ring-[3px] focus-visible:ring-ring/50',
											open && 'bg-muted hover:bg-muted'
										)}
									>
										<ThreadAvatar info={info} />
										<span className="grid min-w-0 flex-1 gap-0.5">
											<span className="flex items-baseline gap-2">
												<span
													className={cn(
														'min-w-0 flex-1 truncate text-sm',
														unread ? 'font-bold' : 'font-medium'
													)}
												>
													{info.title}
												</span>
												{latest ? (
													<time
														dateTime={latest.timeSent}
														title={localDateTime(latest.timeSent)}
														className={cn(
															'shrink-0 text-xs tabular-nums',
															unread ? 'font-medium text-primary' : 'text-muted-foreground'
														)}
													>
														{listTime(latest.timeSent)}
													</time>
												) : null}
											</span>
											<span className="flex items-center gap-2">
												<span
													className={cn(
														'min-w-0 flex-1 truncate text-sm',
														unread ? 'text-foreground' : 'text-muted-foreground'
													)}
												>
													{preview || ' '}
												</span>
												{unread ? (
													<span className="size-2.5 shrink-0 rounded-full bg-primary">
														<span className="sr-only">Unread</span>
													</span>
												) : null}
											</span>
										</span>
									</button>
								</li>
							)
						})}
					</ul>
				</div>
			</aside>
			{openId === null ? (
				<div className="hidden flex-1 place-items-center p-6 md:grid">
					<EmptyState icon={MessageCircle} className="border-0">
						Pick a conversation to read it here.
					</EmptyState>
				</div>
			) : (
				<Conversation
					key={openId}
					threadId={openId}
					me={me}
					names={names}
					blocked={blocked}
					learn={learn}
					summary={openSummary}
				/>
			)}
		</div>
	)
}

function ThreadSkeleton() {
	return (
		<div role="status" aria-label="Loading messages" className="grid gap-3">
			{[
				['w-2/5', false],
				['w-3/5', true],
				['w-1/3', false],
				['w-1/2', true],
				['w-2/5', false],
			].map(([w, mine], i) => (
				<Skeleton
					key={i}
					className={cn('h-9 rounded-2xl', w as string, mine ? 'justify-self-end' : '')}
				/>
			))}
		</div>
	)
}

/** One bubble's corners: the sender's side is squared where it joins its neighbours in a group. */
export function bubbleShape(mine: boolean, index: number, count: number) {
	const [top, bottom] = mine
		? ['rounded-tr-md', 'rounded-br-md']
		: ['rounded-tl-md', 'rounded-bl-md']
	return cn(index > 0 && top, index < count - 1 && bottom)
}

/** The composer's tallest, in pixels: about five lines. */
const COMPOSER_MAX_PX = 128

export function Composer({
	disabled,
	sending,
	error,
	onRetry,
	onSend,
	draft,
	setDraft,
	focusRef,
}: {
	disabled: boolean
	sending: boolean
	error: string
	onRetry: () => void
	onSend: () => void
	draft: string
	setDraft: (v: string) => void
	focusRef: RefObject<HTMLTextAreaElement | null>
}) {
	useLayoutEffect(() => {
		const el = focusRef.current
		if (!el) return
		el.style.height = 'auto'
		el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_PX)}px`
	}, [draft, focusRef])

	const empty = draft.trim() === ''
	return (
		<div className="border-t bg-card p-3">
			{error ? (
				<div role="alert" className="mb-2 flex items-center gap-2 text-sm text-destructive">
					<span className="min-w-0 flex-1">{error}</span>
					<Button size="sm" variant="outline" onClick={onRetry} disabled={sending || disabled}>
						<RotateCw /> Retry
					</Button>
				</div>
			) : null}
			<form
				className="flex items-end gap-2"
				onSubmit={(e: FormEvent) => {
					e.preventDefault()
					onSend()
				}}
			>
				<textarea
					ref={focusRef}
					aria-label="Message"
					placeholder="Write a message"
					rows={1}
					maxLength={MAX_LENGTH}
					value={draft}
					disabled={disabled}
					onChange={(e) => setDraft(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
							e.preventDefault()
							onSend()
						}
					}}
					className="max-h-32 min-h-10 min-w-0 flex-1 resize-none rounded-3xl border border-input bg-transparent px-4 py-2 text-base leading-6 shadow-xs transition-[color,box-shadow] outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
				/>
				<Button
					type="submit"
					size="icon"
					className="size-10 shrink-0 rounded-full"
					aria-label="Send"
					disabled={disabled || sending || empty}
				>
					{sending ? <Spinner /> : <Send />}
				</Button>
			</form>
			{draft.length >= MAX_LENGTH * 0.8 ? (
				<p className="mt-1 pr-14 text-right text-xs text-muted-foreground tabular-nums">
					{draft.length}/{MAX_LENGTH}
				</p>
			) : null}
		</div>
	)
}

function Conversation({
	threadId,
	me,
	names,
	blocked,
	learn,
	summary,
}: {
	threadId: number
	me: number
	names: Names
	blocked: Set<number>
	learn: (ids: number[]) => Promise<void>
	/** The thread as the list knows it, to head the pane before the messages arrive. */
	summary?: Thread
}) {
	const { hosts } = useConfig()
	const [thread, setThread] = useState<OpenThread | null>(null)
	const [draft, setDraft] = useState('')
	const [sending, setSending] = useState(false)
	const [sendError, setSendError] = useState('')
	const [attempt, setAttempt] = useState(0)
	const [away, setAway] = useState(false)
	const log = useRef<HTMLOListElement>(null)
	const input = useRef<HTMLTextAreaElement>(null)
	const read = useRef(0)
	/** Whether the log follows new messages: off while the viewer has scrolled up to read. */
	const stick = useRef(true)

	const error = usePoll(
		async (stale) => {
			let next: OpenThread
			try {
				next = await call<OpenThread>(
					`${hosts.chat}/thread/${threadId}?messageCount=${MESSAGE_COUNT}`,
					{ auth: true }
				)
			} catch (err) {
				// Gone, or left in game: leaving this view is what ends the poll.
				if (err instanceof ApiError && err.status === 404) {
					if (!stale()) navigate(MESSAGES_PATH, { replace: true })
					return
				}
				throw err
			}
			if (stale()) return
			setThread(next)
			await learn([...next.playerIds, ...next.messages.map((m) => m.senderPlayerId)])
			// Newest first, so the head is the one to mark. Only for a tab someone is looking at.
			const newest = next.messages[0]?.chatMessageId ?? 0
			if (newest > read.current && document.visibilityState === 'visible') {
				await call(`${hosts.chat}/thread/${threadId}/read`, { auth: true, method: 'PUT' })
				read.current = newest
			}
		},
		MESSAGE_POLL_MS,
		`${threadId}:${attempt}`
	)

	const newestId = thread?.messages[0]?.chatMessageId
	useEffect(() => {
		const el = log.current
		if (el && stick.current) el.scrollTop = el.scrollHeight
	}, [newestId])

	const send = async () => {
		const text = draft.trim()
		if (text === '' || sending) return
		setSending(true)
		setSendError('')
		try {
			const res = await call<{ ChatResult: number; chatThread: OpenThread | null }>(
				`${hosts.chat}/thread/${threadId}`,
				{
					auth: true,
					body: { form: { messageContents: JSON.stringify({ Type: 0, Version: 1, Data: text }) } },
				}
			)
			if (res.ChatResult === PLAYER_BANNED) throw new Error("You can't send messages while banned.")
			if (res.ChatResult !== 0) throw new Error("That message couldn't be sent.")
			const sent = res.chatThread
			// Your own message is always scrolled to.
			stick.current = true
			setAway(false)
			if (sent) {
				setThread((current) => ({
					...sent,
					messages: mergeMessages(sent.messages, current?.messages ?? []),
				}))
			}
			setDraft('')
		} catch (err) {
			setSendError(messageOf(err))
		} finally {
			setSending(false)
			input.current?.focus()
		}
	}

	const shown = (thread?.messages ?? [])
		.filter((m) => m.moderationState !== HIDDEN && !blocked.has(m.senderPlayerId))
		.reverse()
	const rows = groupMessages(shown, { me, systemSender: SYSTEM_SENDER })

	const head = thread ?? summary
	const info = head ? describe(head, me, names) : null
	const profile = info?.account && !info.group ? info.account : undefined
	const subtitle = !info
		? ''
		: info.group
			? info.others.map((id) => `@${nameOf(id, names)}`).join(', ')
			: profile?.displayName && profile.displayName !== profile.username
				? profile.displayName
				: ''
	const heading = info ? (
		<>
			<ThreadAvatar info={info} />
			<span className="grid min-w-0">
				<h2 className="truncate font-display text-base leading-tight font-bold">{info.title}</h2>
				{subtitle ? (
					<span className="truncate text-xs text-muted-foreground">{subtitle}</span>
				) : null}
			</span>
		</>
	) : (
		<>
			<Skeleton className="size-10 rounded-full" />
			<Skeleton className="h-4 w-32" />
		</>
	)

	const retry = () => setAttempt((n) => n + 1)

	return (
		<section aria-label="Conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
			<header className="flex items-center gap-2 border-b px-3 py-2.5 md:px-4">
				<Button
					variant="ghost"
					size="icon"
					className="shrink-0 rounded-full md:hidden"
					aria-label="All conversations"
					onClick={() => navigate(MESSAGES_PATH)}
				>
					<ArrowLeft />
				</Button>
				{profile ? (
					<Link
						href={`/u/${encodeURIComponent(profile.username)}`}
						title={`View @${profile.username}'s profile`}
						className="-mx-1.5 flex min-w-0 items-center gap-3 rounded-2xl px-1.5 py-1 text-foreground no-underline outline-none hover:bg-muted/70 focus-visible:ring-[3px] focus-visible:ring-ring/50"
					>
						{heading}
					</Link>
				) : (
					<div className="flex min-w-0 items-center gap-3">{heading}</div>
				)}
			</header>
			<div className="relative min-h-0 flex-1">
				<ol
					ref={log}
					role="log"
					aria-label="Messages"
					aria-live="polite"
					aria-relevant="additions"
					className="flex h-full flex-col gap-3 overflow-y-auto overscroll-contain p-4 pt-2"
					onScroll={(e) => {
						const el = e.currentTarget
						const near = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_PX
						stick.current = near
						setAway(!near)
					}}
				>
					{thread === null && !error ? (
						<li className="list-none">
							<ThreadSkeleton />
						</li>
					) : null}
					{thread === null && error ? (
						<li className="list-none">
							<ErrorState title="Couldn't load this conversation" error={error} onRetry={retry} />
						</li>
					) : null}
					{thread && rows.length === 0 ? (
						<li className="m-auto text-center text-sm text-muted-foreground">
							No messages yet. Say hello.
						</li>
					) : null}
					{rows.map((row) => {
						if (row.kind === 'day') {
							return (
								<li key={row.key} className="sticky top-1 z-10 flex justify-center">
									<span className="rounded-full bg-muted/90 px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs ring-1 ring-foreground/5 backdrop-blur">
										{row.label}
									</span>
								</li>
							)
						}
						if (row.kind === 'notice') {
							const text = messageText(row.message.contents, names)
							return text ? (
								<li
									key={row.key}
									className="px-6 text-center text-xs text-muted-foreground [overflow-wrap:anywhere]"
								>
									{text}
								</li>
							) : null
						}
						const last = row.messages[row.messages.length - 1]!
						const who = row.mine ? 'You' : `@${nameOf(row.senderId, names)}`
						return (
							<li
								key={row.key}
								className={cn('flex flex-col gap-0.5', row.mine ? 'items-end' : 'items-start')}
							>
								<span
									className={cn(
										info?.group && !row.mine
											? 'mb-0.5 px-1 text-xs font-medium text-muted-foreground'
											: 'sr-only'
									)}
								>
									{who}
								</span>
								{row.messages.map((m, i) => (
									<p
										key={m.chatMessageId}
										title={localDateTime(m.timeSent)}
										className={cn(
											'w-fit max-w-[min(85%,36rem)] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap [overflow-wrap:anywhere]',
											row.mine ? 'bg-primary text-primary-foreground' : 'bg-muted',
											bubbleShape(row.mine, i, row.messages.length)
										)}
									>
										{messageText(m.contents, names) ?? <em>Sent something to view in game</em>}
									</p>
								))}
								<time
									dateTime={last.timeSent}
									title={localDateTime(last.timeSent)}
									className="mt-0.5 px-1 text-[0.6875rem] text-muted-foreground tabular-nums"
								>
									{clockTime(last.timeSent)}
								</time>
							</li>
						)
					})}
				</ol>
				{away ? (
					<Button
						size="sm"
						variant="secondary"
						className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-md"
						onClick={() => {
							const el = log.current
							if (el) el.scrollTo?.({ top: el.scrollHeight, behavior: 'smooth' })
							stick.current = true
							setAway(false)
						}}
					>
						<ChevronDown /> Latest
					</Button>
				) : null}
			</div>
			<Composer
				disabled={thread === null}
				sending={sending}
				error={sendError || (thread ? error : '')}
				onRetry={sendError ? () => void send() : retry}
				onSend={() => void send()}
				draft={draft}
				setDraft={setDraft}
				focusRef={input}
			/>
		</section>
	)
}
