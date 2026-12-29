import { clsx } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

import type { ClassValue } from 'clsx'

// our own radius names (styles.css), so a later `rounded-*` class still replaces them
const twMerge = extendTailwindMerge({
	extend: { theme: { radius: ['control', 'control-outer', 'field'] } },
})

export function cn(...inputs: ClassValue[]) {
	return twMerge(clsx(inputs))
}
