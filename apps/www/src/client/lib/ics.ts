/**
 * An iCalendar file for one event (*Add to calendar*, RFC 5545): name, time,
 * description and the page URL. Times are written in UTC.
 */
export interface CalendarEvent {
	uid: string
	title: string
	start: string
	end: string
	description?: string
	location?: string
	url?: string
}

/** `20261024T220000Z` from an ISO time. */
export function icsTime(iso: string): string {
	return new Date(iso)
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d{3}/, '')
}

/** Text values escape backslash, `;`, `,` and line breaks. */
export function icsText(s: string): string {
	return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

/** Lines longer than 75 octets continue on the next line after a space. */
export function foldLine(line: string): string {
	const bytes = new TextEncoder()
	const out: string[] = []
	let cur = ''
	let size = 0
	for (const ch of line) {
		const n = bytes.encode(ch).length
		// the first line holds 75 octets; continuations hold 74 after their leading space
		if (size + n > (out.length ? 74 : 75)) {
			out.push(cur)
			cur = ''
			size = 0
		}
		cur += ch
		size += n
	}
	out.push(cur)
	return out.join('\r\n ')
}

export function buildIcs(e: CalendarEvent, now = new Date()): string {
	const lines = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'PRODID:-//RecFlare//Events//EN',
		'CALSCALE:GREGORIAN',
		'METHOD:PUBLISH',
		'BEGIN:VEVENT',
		`UID:${e.uid}`,
		`DTSTAMP:${icsTime(now.toISOString())}`,
		`DTSTART:${icsTime(e.start)}`,
		`DTEND:${icsTime(e.end)}`,
		`SUMMARY:${icsText(e.title)}`,
		...(e.description || e.url
			? [`DESCRIPTION:${icsText([e.description, e.url].filter(Boolean).join('\n\n'))}`]
			: []),
		...(e.location ? [`LOCATION:${icsText(e.location)}`] : []),
		...(e.url ? [`URL:${e.url}`] : []),
		'END:VEVENT',
		'END:VCALENDAR',
	]
	return lines.map(foldLine).join('\r\n') + '\r\n'
}

/** Save `ics` as `<name>.ics` through a temporary link. */
export function downloadIcs(ics: string, name: string) {
	const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }))
	const a = document.createElement('a')
	a.href = url
	a.download = `${name}.ics`
	document.body.appendChild(a)
	a.click()
	a.remove()
	window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
