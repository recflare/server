import { getCuratedRowDisplays } from '@repo/domain'

/** Curated-list presentation applies to existing rows; it does not edit page layouts. */
export async function applyCuratedRowDisplays(db: D1Database, rows: Record<string, unknown>[]) {
	const displays = new Map((await getCuratedRowDisplays(db)).map((row) => [row.slug, row]))

	return rows.flatMap((row) => {
		const source = row.source ?? row.Source
		const slug = row.sourceMetadata ?? row.SourceMetadata
		const display =
			source === 'CarouselEndpoint' && typeof slug === 'string' ? displays.get(slug) : undefined
		if (!display) return [row]
		const metadataKey = Object.hasOwn(row, 'DisplayMetadata')
			? 'DisplayMetadata'
			: 'displayMetadata'
		const metadata = JSON.parse(String(row[metadataKey] || '{}'))
		const typeKey = Object.hasOwn(row, 'SectionType') ? 'SectionType' : 'sectionType'
		const sourceKey = Object.hasOwn(row, 'Source') ? 'Source' : 'source'
		const argumentKey = Object.hasOwn(row, 'SourceMetadata') ? 'SourceMetadata' : 'sourceMetadata'
		if (display.style === 'banner') {
			if (!display.roomId) return []
			return [{ ...row, [typeKey]: 6, [sourceKey]: 'Room', [argumentKey]: display.roomId }]
		}
		const size = {
			standard: '',
			large: 'all=highlight_scale_150',
			portrait: 'all=highlight_portrait',
			small: 'all=highlight_scale_75',
			scale100: 'all=highlight_scale_100',
			fit4: 'all=highlight_fitperrow_4',
			fit5: 'all=highlight_fitperrow_5',
			fit6: 'all=highlight_fitperrow_6',
		}[display.style]
		return [{ ...row, [metadataKey]: JSON.stringify({ ...metadata, sizePerPlatform: size }) }]
	})
}
