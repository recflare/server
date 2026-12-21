/**
 * Scene-file downgrade on the raw protobuf wire
 * format, no schema. Never throws: wherever a field can't be read the rest of that buffer is
 * copied through unchanged. Untouched fields keep their original bytes.
 */

import { LOADABLE_LAYOUTS } from './scene-layouts'

export interface DowngradeReport {
	schemaVersion: number | null
	originalVersion: number | null
	patched: boolean
	objectsSeen: number
	objectsModified: number
	removed100: number
	removed5: number
	removed28: number
	bytesRemoved: number
	inputSize: number
	outputSize: number
}

export const TARGET_VERSION = 123

interface Field {
	num: number
	wire: number
	/** start of the tag */
	start: number
	/** end of the tag (start of the value / length prefix) */
	tagEnd: number
	/** for wire 2: start and end of the payload */
	payloadStart: number
	end: number
	/** varint value (wire 0) */
	value: bigint
}

function readVarint(buf: Uint8Array, pos: number): [bigint, number] | null {
	let result = 0n
	let shift = 0n
	for (let i = pos; i < buf.length && i < pos + 10; i++) {
		const b = buf[i]!
		result |= BigInt(b & 0x7f) << shift
		if ((b & 0x80) === 0) return [result & 0xffffffffffffffffn, i + 1]
		shift += 7n
	}
	return null
}

function encodeVarint(v: bigint): number[] {
	const out: number[] = []
	let x = v & 0xffffffffffffffffn
	do {
		let b = Number(x & 0x7fn)
		x >>= 7n
		if (x !== 0n) b |= 0x80
		out.push(b)
	} while (x !== 0n)
	return out
}

/**
 * Read one field at `pos`. `clamp` lets a length run past the end (clamped); otherwise an
 * overrun is a failure. Returns null when it can't be read.
 */
function readField(buf: Uint8Array, pos: number, end: number, clamp = false): Field | null {
	const tag = readVarint(buf, pos)
	if (!tag || tag[1] > end) return null
	const [key, tagEnd] = tag
	const num = Number(key >> 3n)
	const wire = Number(key & 7n)
	if (num === 0) return null
	const f: Field = { num, wire, start: pos, tagEnd, payloadStart: tagEnd, end: tagEnd, value: 0n }
	switch (wire) {
		case 0: {
			const v = readVarint(buf, tagEnd)
			if (!v || v[1] > end) return null
			f.value = v[0]
			f.end = v[1]
			return f
		}
		case 1:
			if (tagEnd + 8 > end) return null
			f.end = tagEnd + 8
			return f
		case 5:
			if (tagEnd + 4 > end) return null
			f.end = tagEnd + 4
			return f
		case 2: {
			const l = readVarint(buf, tagEnd)
			if (!l || l[1] > end) return null
			const len = Number(l[0])
			f.payloadStart = l[1]
			if (l[0] > BigInt(end - l[1])) {
				if (!clamp) return null
				f.end = end
			} else {
				f.end = l[1] + len
			}
			return f
		}
		default:
			return null
	}
}

/** Does `buf[start, end)` parse as a message end to end? */
function parsesAsMessage(buf: Uint8Array, start: number, end: number): boolean {
	let pos = start
	while (pos < end) {
		const f = readField(buf, pos, end)
		if (!f) return false
		pos = f.end
	}
	return true
}

class Out {
	parts: number[] = []
	push(buf: Uint8Array, start: number, end: number) {
		for (let i = start; i < end; i++) this.parts.push(buf[i]!)
	}
	bytes(arr: number[]) {
		for (const b of arr) this.parts.push(b)
	}
}

/** Re-frame a length-delimited field with its original tag bytes and a new payload. */
function reframe(out: Out, buf: Uint8Array, f: Field, payload: number[]) {
	out.push(buf, f.start, f.tagEnd)
	out.bytes(encodeVarint(BigInt(payload.length)))
	out.bytes(payload)
}

interface Ctx {
	r: DowngradeReport
}

/**
 * Remove field 28 recursively from a payload that parses as a message. Returns the new bytes,
 * or null when nothing was removed (or it doesn't parse).
 */
function strip28(buf: Uint8Array, start: number, end: number, ctx: Ctx): number[] | null {
	if (!parsesAsMessage(buf, start, end)) return null
	const out = new Out()
	let changed = false
	let pos = start
	while (pos < end) {
		const f = readField(buf, pos, end)!
		if (f.num === 28) {
			ctx.r.removed28++
			changed = true
		} else if (f.wire === 2) {
			const inner = strip28(buf, f.payloadStart, f.end, ctx)
			if (inner) {
				reframe(out, buf, f, inner)
				changed = true
			} else {
				out.push(buf, f.start, f.end)
			}
		} else {
			out.push(buf, f.start, f.end)
		}
		pos = f.end
	}
	return changed ? out.parts : null
}

/** Remove every field 5 inside field 14's payload (the length was clamped by the caller). */
function strip5(buf: Uint8Array, start: number, end: number, ctx: Ctx): number[] | null {
	const out = new Out()
	let changed = false
	let pos = start
	while (pos < end) {
		const f = readField(buf, pos, end)
		if (!f) {
			out.push(buf, pos, end)
			break
		}
		if (f.num === 5) {
			ctx.r.removed5++
			changed = true
		} else {
			out.push(buf, f.start, f.end)
		}
		pos = f.end
	}
	return changed ? out.parts : null
}

const ALL_ONES = 0xffffffffffffffffn

/** Rewrite one object (top-level field 2). Returns null when unchanged. */
function rewriteObject(buf: Uint8Array, start: number, end: number, ctx: Ctx): number[] | null {
	const out = new Out()
	let changed = false
	let pos = start
	while (pos < end) {
		// field 14 may declare a length past the end: read with clamping, then decide.
		const f = readField(buf, pos, end, true)
		if (!f) {
			out.push(buf, pos, end)
			break
		}
		const overran = f.wire === 2 && f.end === end && !readField(buf, pos, end)
		if (f.num === 28) {
			ctx.r.removed28++
			changed = true
		} else if (f.num === 100 && f.wire === 0 && f.value === ALL_ONES) {
			ctx.r.removed100++
			changed = true
		} else if (f.num === 14 && f.wire === 2) {
			const inner = strip5(buf, f.payloadStart, f.end, ctx)
			if (inner) {
				reframe(out, buf, f, inner)
				changed = true
			} else if (overran) {
				// re-frame at the length that is actually there
				reframe(out, buf, f, Array.from(buf.subarray(f.payloadStart, f.end)))
				changed = true
			} else {
				out.push(buf, f.start, f.end)
			}
		} else if (overran) {
			// any other field may not overrun: the rest is copied through
			out.push(buf, pos, end)
			break
		} else if (f.wire === 2) {
			const inner = strip28(buf, f.payloadStart, f.end, ctx)
			if (inner) {
				reframe(out, buf, f, inner)
				changed = true
			} else {
				out.push(buf, f.start, f.end)
			}
		} else {
			out.push(buf, f.start, f.end)
		}
		pos = f.end
	}
	return changed ? out.parts : null
}

export function downgradeScene(input: Uint8Array): { bytes: Uint8Array; report: DowngradeReport } {
	const r: DowngradeReport = {
		schemaVersion: null,
		originalVersion: null,
		patched: false,
		objectsSeen: 0,
		objectsModified: 0,
		removed100: 0,
		removed5: 0,
		removed28: 0,
		bytesRemoved: 0,
		inputSize: input.length,
		outputSize: input.length,
	}
	const ctx: Ctx = { r }
	const out = new Out()
	try {
		const end = input.length
		let pos = 0
		let versionSet = false
		while (pos < end) {
			const f = readField(input, pos, end)
			if (!f) {
				out.push(input, pos, end)
				break
			}
			if (f.num === 28) {
				r.removed28++
			} else if (f.num === 2 && f.wire === 2) {
				r.objectsSeen++
				const obj = rewriteObject(input, f.payloadStart, f.end, ctx)
				if (obj) {
					r.objectsModified++
					reframe(out, input, f, obj)
				} else {
					out.push(input, f.start, f.end)
				}
			} else if (f.wire === 2) {
				const inner = strip28(input, f.payloadStart, f.end, ctx)
				if (inner) reframe(out, input, f, inner)
				else out.push(input, f.start, f.end)
			} else if (f.num === 30 && f.wire === 0 && !versionSet) {
				versionSet = true
				r.originalVersion = Number(f.value)
				r.patched = true
				out.bytes(encodeVarint(BigInt((30 << 3) | 0)))
				out.bytes(encodeVarint(BigInt(TARGET_VERSION)))
			} else {
				if (f.num === 1 && f.wire === 0 && r.schemaVersion === null)
					r.schemaVersion = Number(f.value)
				out.push(input, f.start, f.end)
			}
			pos = f.end
		}
	} catch {
		// never throws: fall back to the input unchanged
		return { bytes: input, report: { ...r, patched: false } }
	}
	const bytes = Uint8Array.from(out.parts)
	r.outputSize = bytes.length
	r.bytesRemoved = Math.max(0, input.length - bytes.length)
	return { bytes, report: r }
}

/** SHA-256 of exactly these bytes, standard base64 with padding. */
export async function sha256Base64(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource)
	let bin = ''
	for (const b of new Uint8Array(digest)) bin += String.fromCharCode(b)
	return btoa(bin)
}

// ---- Developer fix: repair objects a newer build wrote (developers only) ----

export interface DeveloperFixReport {
	objectsSeen: number
	/** Objects repaired, by reason. */
	repaired: { component96Layout: number }
	/** Off-allowlist objects left unchanged, by layout (reported only). */
	unknownLayouts: Record<string, number>
	/** Component-96 objects off the allowlist that had no transform of their own to build from. */
	unrepairable: number
	removed100: number
	added10: number
	added22: number
	inputSize: number
	outputSize: number
}

/** The object's layout: its distinct field numbers, ascending, comma-joined. */
function layoutOf(fs: Field[]): string {
	return [...new Set(fs.map((f) => f.num))].sort((a, b) => a - b).join(',')
}

function readFloat(buf: Uint8Array, at: number): number {
	return new DataView(buf.buffer, buf.byteOffset + at, 4).getFloat32(0, true)
}

function floatBytes(v: number): number[] {
	const out = new Uint8Array(4)
	new DataView(out.buffer).setFloat32(0, v, true)
	return Array.from(out)
}

/** The f32 fields 1/2/3 of a vector message (absent = 0), or null when it doesn't parse. */
function readVec3(buf: Uint8Array, start: number, end: number): [number, number, number] | null {
	const v: [number, number, number] = [0, 0, 0]
	let pos = start
	while (pos < end) {
		const f = readField(buf, pos, end)
		if (!f) return null
		if (f.wire === 5 && f.num >= 1 && f.num <= 3) v[f.num - 1] = readFloat(buf, f.tagEnd)
		pos = f.end
	}
	return v
}

/**
 * Unity's Quaternion.Euler (degrees; Z, then X, then Y) as [w, x, y, z], the field order the
 * client stores in component 10's rotation (the identity is `{1: 1}` across the corpus).
 */
export function eulerToQuaternion(
	x: number,
	y: number,
	z: number
): [number, number, number, number] {
	const r = Math.PI / 360 // degrees → half-angle radians
	const [sx, cx] = [Math.sin(x * r), Math.cos(x * r)]
	const [sy, cy] = [Math.sin(y * r), Math.cos(y * r)]
	const [sz, cz] = [Math.sin(z * r), Math.cos(z * r)]
	return [
		cy * cx * cz + sy * sx * sz,
		cy * sx * cz + sy * cx * sz,
		sy * cx * cz - cy * sx * sz,
		cy * cx * sz - sy * sx * cz,
	]
}

/** A message of f32 fields numbered from 1, omitting zeros (the way the client writes them). */
function floatMessage(values: number[]): number[] {
	const out: number[] = []
	values.forEach((v, i) => {
		if (v === 0 || Object.is(v, -0)) return
		out.push(...encodeVarint(BigInt(((i + 1) << 3) | 5)), ...floatBytes(v))
	})
	return out
}

function lengthField(num: number, payload: number[]): number[] {
	return [
		...encodeVarint(BigInt((num << 3) | 2)),
		...encodeVarint(BigInt(payload.length)),
		...payload,
	]
}

/**
 * Component 10 (world transform: 1 position, 5 uniform scale, 6 rotation) built from the object's
 * own component-65 transform (4 position, 5 rotation in degrees). Null when it has none.
 */
function transformFrom65(buf: Uint8Array, fs: Field[]): number[] | null {
	const c65 = fs.find((f) => f.num === 65 && f.wire === 2)
	if (!c65) return null
	let position: [number, number, number] | null = [0, 0, 0]
	let euler: [number, number, number] | null = [0, 0, 0]
	let pos = c65.payloadStart
	while (pos < c65.end) {
		const f = readField(buf, pos, c65.end)
		if (!f) return null
		if (f.num === 4 && f.wire === 2) position = readVec3(buf, f.payloadStart, f.end)
		if (f.num === 5 && f.wire === 2) euler = readVec3(buf, f.payloadStart, f.end)
		pos = f.end
	}
	if (!position || !euler) return null
	const q = eulerToQuaternion(euler[0], euler[1], euler[2])
	return [
		...lengthField(1, floatMessage(position)),
		...encodeVarint(BigInt((5 << 3) | 5)),
		...floatBytes(1),
		...lengthField(6, floatMessage(q)),
	]
}

/**
 * Repair one object; null when it is copied unchanged. An off-allowlist object with component 96
 * (a tool laid out by a newer build) loses field 100 and gains components 10 and 22, like the
 * component-96 tools the 2026 client loads.
 */
function repairObject(
	buf: Uint8Array,
	start: number,
	end: number,
	r: DeveloperFixReport
): number[] | null {
	const fs: Field[] = []
	let pos = start
	while (pos < end) {
		const f = readField(buf, pos, end)
		if (!f) return null // not a clean message: leave it alone
		fs.push(f)
		pos = f.end
	}
	const layout = layoutOf(fs)
	if (LOADABLE_LAYOUTS.has(layout)) return null
	if (!fs.some((f) => f.num === 96)) {
		r.unknownLayouts[layout] = (r.unknownLayouts[layout] ?? 0) + 1
		return null
	}
	const has10 = fs.some((f) => f.num === 10)
	const transform = has10 ? null : transformFrom65(buf, fs)
	if (!has10 && !transform) {
		r.unrepairable++
		return null
	}
	const add: Array<[number, number[]]> = []
	if (transform) add.push([10, lengthField(10, transform)])
	if (!fs.some((f) => f.num === 22)) add.push([22, lengthField(22, [])])
	const out = new Out()
	const flush = (before: number) => {
		while (add.length > 0 && add[0]![0] < before) {
			const [num, bytes] = add.shift()!
			out.bytes(bytes)
			if (num === 10) r.added10++
			else r.added22++
		}
	}
	for (const f of fs) {
		flush(f.num)
		if (f.num === 100) {
			r.removed100++
			continue
		}
		out.push(buf, f.start, f.end)
	}
	flush(Number.MAX_SAFE_INTEGER)
	r.repaired.component96Layout++
	return out.parts
}

/**
 * Keeps every object and the circuits (top-level field 28 is copied byte for byte); only
 * off-allowlist component-96 objects are repaired. Never throws.
 */
export function developerFixScene(input: Uint8Array): {
	bytes: Uint8Array
	report: DeveloperFixReport
} {
	const r: DeveloperFixReport = {
		objectsSeen: 0,
		repaired: { component96Layout: 0 },
		unknownLayouts: {},
		unrepairable: 0,
		removed100: 0,
		added10: 0,
		added22: 0,
		inputSize: input.length,
		outputSize: input.length,
	}
	const out = new Out()
	try {
		const end = input.length
		let pos = 0
		while (pos < end) {
			const f = readField(input, pos, end)
			if (!f) {
				out.push(input, pos, end)
				break
			}
			if (f.num === 2 && f.wire === 2) {
				r.objectsSeen++
				const obj = repairObject(input, f.payloadStart, f.end, r)
				if (obj) reframe(out, input, f, obj)
				else out.push(input, f.start, f.end)
			} else {
				out.push(input, f.start, f.end)
			}
			pos = f.end
		}
	} catch {
		return { bytes: input, report: r }
	}
	const bytes = Uint8Array.from(out.parts)
	r.outputSize = bytes.length
	return { bytes, report: r }
}

/** One line for the upload result. */
export function describeDeveloperFix(r: DeveloperFixReport): string {
	const repaired = r.repaired.component96Layout
	const unknown = Object.values(r.unknownLayouts).reduce((a, b) => a + b, 0)
	const parts = [
		repaired === 0
			? 'Developer fix: nothing needed repairing'
			: `Developer fix: repaired ${repaired} ${repaired === 1 ? 'object' : 'objects'} (newer-build tool layout)`,
	]
	if (r.unrepairable > 0) parts.push(`${r.unrepairable} left as-is (no transform to rebuild from)`)
	if (unknown > 0) parts.push(`${unknown} with an unfamiliar layout left as-is`)
	return `${parts.join('; ')}. Kept all ${r.objectsSeen} objects and the circuits.`
}
