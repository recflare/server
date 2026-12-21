/**
 * Player-written text split into plain runs, web links and `#tags` (the event page's *About*), so a
 * page can render links and tag chips without ever injecting HTML.
 */
export type RichPart =
	| { kind: 'text'; text: string }
	| { kind: 'url'; text: string; href: string }
	| { kind: 'tag'; text: string; tag: string }

// a web link, without trailing punctuation; or a #tag at the start or after a space/bracket
const TOKEN =
	/(https?:\/\/[^\s<>"]*[^\s<>"'.,;:!?)\]])|((?:^|(?<=[\s(]))#([\p{L}\p{N}_-]{1,40}))/giu

export function richParts(text: string): RichPart[] {
	const parts: RichPart[] = []
	let last = 0
	for (const m of text.matchAll(TOKEN)) {
		const at = m.index
		if (at > last) parts.push({ kind: 'text', text: text.slice(last, at) })
		if (m[1]) parts.push({ kind: 'url', text: m[1], href: m[1] })
		else parts.push({ kind: 'tag', text: m[2]!, tag: m[3]!.toLowerCase() })
		last = at + m[0].length
	}
	if (last < text.length) parts.push({ kind: 'text', text: text.slice(last) })
	return parts
}

/** A `?tag=` value as the api stores tags: lowercase, no leading `#`; anything else → null. */
export function normalTag(raw: string | null | undefined): string | null {
	const t = (raw ?? '').trim().replace(/^#/, '').toLowerCase()
	return /^[\p{L}\p{N}_-]{1,40}$/u.test(t) ? t : null
}
