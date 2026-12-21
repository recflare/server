/** Labels the site shows for the game's numeric values. */

export function accessibilityLabel(n: unknown): string {
	switch (n) {
		case 0:
			return 'Private'
		case 1:
			return 'Public'
		case 2:
			return 'Unlisted'
		case 3:
			return 'Dev only'
		case 4:
			return 'Dev unlisted'
		default:
			return `Accessibility ${String(n)}`
	}
}

const OUTFIT_TYPES: Record<number, string> = {
	[-1]: 'None',
	0: 'Hat',
	2: 'Hair',
	3: 'Ears',
	10: 'Eyes',
	20: 'Beard',
	100: 'Shoulders',
	101: 'Shirt',
	102: 'Waist',
	103: 'Neck',
	104: 'Team jersey',
	105: 'Custom shirt',
	200: 'Wrist',
	203: 'Team wrist',
	300: 'Legs',
	301: 'Feet',
	500: 'Roomie hat',
	501: 'Roomie waist',
	502: 'Roomie eyes',
	1000: 'Room badge',
}

export function outfitTypeLabel(n: unknown, allowNone = false): string {
	if (typeof n === 'number' && (n !== -1 || allowNone) && OUTFIT_TYPES[n]) return OUTFIT_TYPES[n]
	return `Slot ${String(n)}`
}

export const REPORT_CATEGORIES: Array<[number, string]> = [
	[-1, 'Moderator action'],
	[0, 'Unspecified'],
	[2, 'Harassment'],
	[3, 'Cheating'],
	[5, 'Inactive (AFK)'],
	[6, 'Game conduct'],
	[7, 'Underage'],
	[10, 'Vote to kick'],
	[11, 'Misleading purchases'],
	[100, 'Underage (code of conduct)'],
	[101, 'Sexual content'],
	[102, 'Discrimination'],
	[103, 'Griefing / trolling'],
	[104, 'Name or profile'],
	[200, 'Inappropriate clothing'],
	[1000, 'Inaccurate reports'],
]

const CATEGORY_MAP = new Map(REPORT_CATEGORIES)

export function categoryLabel(n: unknown): string {
	return (typeof n === 'number' && CATEGORY_MAP.get(n)) || `Category ${String(n)}`
}

/** Categories offered when filing a report by hand (default Game conduct). */
export const FILE_REPORT_CATEGORIES: Array<[number, string]> = [
	[102, 'Discrimination'],
	[101, 'Sexual content'],
	[103, 'Griefing / trolling'],
	[2, 'Harassment'],
	[104, 'Name or profile'],
	[100, 'Underage (code of conduct)'],
	[3, 'Cheating'],
	[200, 'Inappropriate clothing'],
	[1000, 'Inaccurate reports'],
	[6, 'Game conduct'],
]

/** Categories a player picks when reporting a photo on the website. */
export const PHOTO_REPORT_CATEGORIES: Array<[number, string]> = [
	[101, 'Sexual content'],
	[102, 'Discrimination or hate'],
	[2, 'Harassment or bullying'],
	[103, 'Griefing / trolling'],
	[0, 'Something else'],
]

/** The Studio extras staff grant per account; Studio itself and screenshare are everyone's. */
export const STUDIO_PERMISSIONS: Array<[key: StudioPermission, label: string, hint: string]> = [
	['avatars', 'Avatar Studio', 'avatar items'],
	['badges', 'Badges', 'room badges'],
	['roomie', 'Roomie', 'roomie items'],
	['consumables', 'Consumables', 'consumables'],
]

export type StudioPermission = 'avatars' | 'badges' | 'roomie' | 'consumables'

export type StudioPermissions = Record<StudioPermission, boolean>
