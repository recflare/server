import { describe, expect, it } from 'vitest'

import {
	describeDeveloperFix,
	developerFixScene,
	downgradeScene,
	eulerToQuaternion,
	sha256Base64,
	TARGET_VERSION,
} from './scene'
import { LOADABLE_LAYOUTS } from './scene-layouts'

// Tiny protobuf writer for test fixtures.
function varint(n: bigint | number): number[] {
	let x = BigInt(n)
	const out: number[] = []
	do {
		let b = Number(x & 0x7fn)
		x >>= 7n
		if (x) b |= 0x80
		out.push(b)
	} while (x)
	return out
}
const tag = (field: number, wire: number) => varint((field << 3) | wire)
const vField = (f: number, v: bigint | number) => [...tag(f, 0), ...varint(v)]
const lField = (f: number, payload: number[]) => [
	...tag(f, 2),
	...varint(payload.length),
	...payload,
]

/** Parse top-level fields of a buffer (fixture checker). */
function fields(buf: Uint8Array | number[]) {
	const b = Array.from(buf)
	const out: Array<{ f: number; w: number; v?: bigint; p?: number[] }> = []
	let i = 0
	const rv = () => {
		let r = 0n
		let s = 0n
		for (;;) {
			const x = b[i++]!
			r |= BigInt(x & 0x7f) << s
			if (!(x & 0x80)) return r
			s += 7n
		}
	}
	while (i < b.length) {
		const k = rv()
		const f = Number(k >> 3n)
		const w = Number(k & 7n)
		if (w === 0) out.push({ f, w, v: rv() })
		else if (w === 2) {
			const len = Number(rv())
			out.push({ f, w, p: b.slice(i, i + len) })
			i += len
		} else throw new Error('fixture uses only wire 0/2')
	}
	return out
}

const ALL_ONES = 0xffffffffffffffffn

describe('scene downgrade', () => {
	it('removes top-level circuits and sets the version to 123', () => {
		const input = [
			...vField(1, 7),
			...lField(28, [1, 2, 3]),
			...vField(30, 140),
			...vField(30, 150),
		]
		const { bytes, report } = downgradeScene(Uint8Array.from(input))
		const fs = fields(bytes)
		expect(fs.map((x) => x.f)).toEqual([1, 30, 30])
		expect(fs[1]!.v).toBe(BigInt(TARGET_VERSION))
		expect(fs[2]!.v).toBe(150n) // only the first field 30 changes
		expect(report.removed28).toBe(1)
		expect(report.originalVersion).toBe(140)
		expect(report.schemaVersion).toBe(7)
		expect(report.patched).toBe(true)
	})

	it('rewrites objects: drops 28, the all-ones field 100 and field 5 inside 14', () => {
		const inner14 = [...vField(5, 99), ...vField(6, 1)]
		const obj = [
			...vField(1, 3),
			...lField(28, [9]),
			...vField(100, ALL_ONES),
			...vField(100, 4),
			...lField(14, inner14),
		]
		const { bytes, report } = downgradeScene(Uint8Array.from(lField(2, obj)))
		const [top] = fields(bytes)
		expect(top!.f).toBe(2)
		const of = fields(top!.p!)
		expect(of.map((x) => x.f)).toEqual([1, 100, 14])
		expect(of[1]!.v).toBe(4n) // other values of 100 are kept
		expect(fields(of[2]!.p!).map((x) => x.f)).toEqual([6])
		expect(report).toMatchObject({
			objectsSeen: 1,
			objectsModified: 1,
			removed28: 1,
			removed100: 1,
			removed5: 1,
		})
	})

	it('removes 28 recursively inside nested messages, leaving opaque bytes alone', () => {
		const nested = lField(3, [...vField(1, 1), ...lField(28, [7, 7])])
		const opaque = lField(4, [0xff, 0xff, 0xff]) // does not parse as a message
		const { bytes } = downgradeScene(Uint8Array.from([...nested, ...opaque]))
		const fs = fields(bytes)
		expect(fields(fs[0]!.p!).map((x) => x.f)).toEqual([1])
		expect(fs[1]!.p).toEqual([0xff, 0xff, 0xff])
	})

	it('copies untouched input byte for byte and never throws on garbage', () => {
		const clean = Uint8Array.from([...vField(1, 2), ...lField(5, [1, 2])])
		expect(Array.from(downgradeScene(clean).bytes)).toEqual(Array.from(clean))
		const junk = Uint8Array.from([0x0b, 0xff, 0xff, 0x01]) // wire type 3 at the start
		expect(() => downgradeScene(junk)).not.toThrow()
		expect(Array.from(downgradeScene(junk).bytes)).toEqual(Array.from(junk))
	})

	it('clamps a field 14 that runs past the end of its object', () => {
		// field 14 declares 10 bytes but only 4 follow inside the object
		const obj = [...tag(14, 2), 10, ...vField(5, 1), ...vField(6, 2)]
		const { bytes, report } = downgradeScene(Uint8Array.from(lField(2, obj)))
		const of = fields(fields(bytes)[0]!.p!)
		expect(of[0]!.f).toBe(14)
		expect(fields(of[0]!.p!).map((x) => x.f)).toEqual([6])
		expect(report.removed5).toBe(1)
	})
})

describe('scene hash', () => {
	it('is standard padded base64 of SHA-256', async () => {
		expect(await sha256Base64(new TextEncoder().encode('abc'))).toBe(
			'ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0='
		)
	})
})

// ---- Developer fix ----

const f32 = (field: number, v: number) => {
	const b = new Uint8Array(4)
	new DataView(b.buffer).setFloat32(0, v, true)
	return [...tag(field, 5), ...b]
}
/** Fields of a payload, any wire type (fixture checker for the repaired objects). */
function anyFields(buf: Uint8Array | number[]) {
	const b = Uint8Array.from(buf)
	const out: Array<{ f: number; w: number; v?: bigint; p?: Uint8Array; float?: number }> = []
	let i = 0
	const rv = () => {
		let r = 0n
		let s = 0n
		for (;;) {
			const x = b[i++]!
			r |= BigInt(x & 0x7f) << s
			if (!(x & 0x80)) return r
			s += 7n
		}
	}
	while (i < b.length) {
		const k = rv()
		const f = Number(k >> 3n)
		const w = Number(k & 7n)
		if (w === 0) out.push({ f, w, v: rv() })
		else if (w === 5) {
			out.push({ f, w, float: new DataView(b.buffer, i, 4).getFloat32(0, true) })
			i += 4
		} else if (w === 1) {
			i += 8
			out.push({ f, w })
		} else if (w === 2) {
			const len = Number(rv())
			if (i + len > b.length) throw new Error('overrun')
			out.push({ f, w, p: b.slice(i, i + len) })
			i += len
		} else throw new Error(`fixture wire ${w}`)
	}
	return out
}
const layoutKey = (payload: Uint8Array | number[]) =>
	[...new Set(anyFields(payload).map((x) => x.f))].sort((a, b) => a - b).join(',')

const guid = (n: number) => Array.from({ length: 16 }, (_, i) => (n + i) & 0xff)
const ascii = (s: string) => Array.from(new TextEncoder().encode(s))
/** A component-65 transform: parent GUID, local position (4) and Euler rotation in degrees (5). */
const c65 = (pos: number[], euler: number[]) =>
	lField(65, [
		...lField(2, guid(1)),
		...lField(3, guid(2)),
		...lField(
			4,
			pos.flatMap((v, i) => (v ? f32(i + 1, v) : []))
		),
		...lField(
			5,
			euler.flatMap((v, i) => (v ? f32(i + 1, v) : []))
		),
	])
/** The room-81 "Spray" layout: 1,9,11,14,15,36,65,75,95,96,100,114. */
const sprayObject = (pos: number[] = [0, 0, 0], euler: number[] = [0, 0, 0]) => [
	...lField(1, guid(9)),
	...lField(9, []),
	...lField(11, lField(1, guid(3))),
	...lField(14, [...vField(3, 1), ...vField(6, 1)]),
	...lField(15, lField(1, [])),
	...lField(36, [...vField(1, ALL_ONES), ...vField(2, ALL_ONES)]),
	...c65(pos, euler),
	...lField(75, vField(1, 1)),
	...lField(95, []),
	...lField(96, [...vField(1, 1), ...f32(2, 20), ...f32(10, 1.5)]),
	...vField(100, 1050),
	...lField(114, lField(1, ascii('Spray'))),
]
/** A working object whose layout is on the allowlist: 1,9,11,14,15,65,100. */
const plainObject = () => [
	...lField(1, guid(20)),
	...lField(9, []),
	...lField(11, lField(1, guid(21))),
	...lField(14, [...vField(8, 1), ...vField(9, 1)]),
	...lField(15, lField(1, [])),
	...c65([1, 2, 3], [0, 0, 0]),
	...vField(100, 7),
]
const TOOL_LAYOUT = '1,9,10,11,14,15,22,36,65,75,95,96,114'

describe('developer fix', () => {
	it('ships the corpus allowlist: the working component-96 tool is on it, the Spray layout is not', () => {
		expect(LOADABLE_LAYOUTS.size).toBeGreaterThan(50)
		expect(LOADABLE_LAYOUTS.has(TOOL_LAYOUT)).toBe(true)
		expect(LOADABLE_LAYOUTS.has(layoutKey(sprayObject()))).toBe(false)
		expect(LOADABLE_LAYOUTS.has(layoutKey(plainObject()))).toBe(true)
	})

	it('repairs an off-allowlist component-96 object in place and keeps everything else verbatim', () => {
		const circuits = lField(28, [0x08, 0x49, 0x12, 0x03, 1, 2, 3])
		const plain = lField(2, plainObject())
		const input = Uint8Array.from([
			...vField(1, 38),
			...plain,
			...lField(2, sprayObject()),
			...circuits,
			...vField(30, 85),
		])
		const { bytes, report } = developerFixScene(input)
		const top = anyFields(bytes)
		expect(top.map((x) => x.f)).toEqual([1, 2, 2, 28, 30])
		expect(top[4]!.v).toBe(85n) // the version is the downgrade's business, not this one's
		// circuits and the healthy object are byte-identical
		const out = Array.from(bytes)
		expect(out.slice(2, 2 + plain.length)).toEqual(plain)
		expect(out.slice(out.length - circuits.length - 3, out.length - 3)).toEqual(circuits)
		const repaired = top[2]!.p!
		const spray = anyFields(repaired)
		expect(layoutKey(repaired)).toBe(TOOL_LAYOUT)
		expect(LOADABLE_LAYOUTS.has(layoutKey(repaired))).toBe(true)
		// fields stay in number order: 9, 10, 11 … 15, 22, 36 …; field 100 is gone
		expect(spray.map((x) => x.f)).toEqual([1, 9, 10, 11, 14, 15, 22, 36, 65, 75, 95, 96, 114])
		// component 10 from its own (zero) transform: empty position, scale 1, identity {1: 1}
		const c10 = anyFields(spray.find((x) => x.f === 10)!.p!)
		expect(c10.map((x) => x.f)).toEqual([1, 5, 6])
		expect(c10[0]!.p!.length).toBe(0)
		expect(c10[1]!.float).toBe(1)
		expect(anyFields(c10[2]!.p!)).toEqual([{ f: 1, w: 5, float: 1 }])
		expect(spray.find((x) => x.f === 22)!.p!.length).toBe(0)
		// every other Spray field is untouched, component 96 included
		const original = anyFields(sprayObject()).filter((x) => x.f !== 100)
		expect(spray.filter((x) => x.f !== 10 && x.f !== 22)).toEqual(original)
		expect(report).toMatchObject({
			objectsSeen: 2,
			repaired: { component96Layout: 1 },
			unrepairable: 0,
			removed100: 1,
			added10: 1,
			added22: 1,
			unknownLayouts: {},
			inputSize: input.length,
			outputSize: bytes.length,
		})
		expect(describeDeveloperFix(report)).toBe(
			'Developer fix: repaired 1 object (newer-build tool layout). Kept all 2 objects and the circuits.'
		)
	})

	it('builds component 10 from the object own position and rotation', () => {
		const { bytes } = developerFixScene(
			Uint8Array.from(lField(2, sprayObject([1.5, -2, 0], [0, 90, 0])))
		)
		const spray = anyFields(anyFields(bytes)[0]!.p!)
		const c10 = anyFields(spray.find((x) => x.f === 10)!.p!)
		expect(anyFields(c10[0]!.p!)).toEqual([
			{ f: 1, w: 5, float: 1.5 },
			{ f: 2, w: 5, float: -2 },
		])
		const rot = anyFields(c10[2]!.p!)
		expect(rot.map((x) => x.f)).toEqual([1, 3]) // w and y only, for a pure yaw
		expect(rot[0]!.float).toBeCloseTo(Math.SQRT1_2, 5)
		expect(rot[1]!.float).toBeCloseTo(Math.SQRT1_2, 5)
	})

	it('converts Euler angles in Unity order (Z, X, Y) to [w, x, y, z]', () => {
		expect(eulerToQuaternion(0, 0, 0)).toEqual([1, 0, 0, 0])
		expect(eulerToQuaternion(90, 0, 0).map((v) => +v.toFixed(5))).toEqual([0.70711, 0.70711, 0, 0])
		expect(eulerToQuaternion(90, 90, 0).map((v) => +v.toFixed(5))).toEqual([0.5, 0.5, 0.5, -0.5])
	})

	it('reports other unfamiliar layouts and leaves them, and tools without a transform, alone', () => {
		const odd = lField(2, [...lField(1, guid(5)), ...lField(9, []), ...lField(777, [1])])
		// a component-96 object without component 65 has nothing to rebuild a transform from
		const bare = lField(2, [...lField(1, guid(6)), ...lField(96, []), ...vField(100, 3)])
		const input = Uint8Array.from([...odd, ...bare])
		const { bytes, report } = developerFixScene(input)
		expect(Array.from(bytes)).toEqual(Array.from(input))
		expect(report.unknownLayouts).toEqual({ '1,9,777': 1 })
		expect(report.unrepairable).toBe(1)
		expect(report.repaired.component96Layout).toBe(0)
		expect(describeDeveloperFix(report)).toBe(
			'Developer fix: nothing needed repairing; 1 left as-is (no transform to rebuild from); 1 with an unfamiliar layout left as-is. Kept all 2 objects and the circuits.'
		)
	})

	it('never throws and copies garbage through unchanged', () => {
		for (const junk of [[0xff, 0xff, 0xff], [0x12, 0x50, 1], [], [0x08]]) {
			const { bytes } = developerFixScene(Uint8Array.from(junk))
			expect(Array.from(bytes)).toEqual(junk)
		}
	})

	// The real case: room 81 save blob. Not committed (a player room); point ROOM81_BLOB at a
	// local copy of cdn/room/2026-10-16/a44f654a-... to run it.
	const env = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env
	const blob = env?.ROOM81_BLOB
	it.runIf(!!blob)(
		'repairs Spray in room 81 and keeps all 96 objects and the circuits',
		async () => {
			const fs = (await import('node:fs' as string)) as {
				readFileSync(path: string): Uint8Array
			}
			const input = new Uint8Array(fs.readFileSync(blob!))
			const { bytes, report } = developerFixScene(input)
			const before = anyFields(input)
			const after = anyFields(bytes) // parses end to end
			expect(after.map((x) => x.f)).toEqual(before.map((x) => x.f))
			const objsIn = before.filter((x) => x.f === 2)
			const objsOut = after.filter((x) => x.f === 2)
			expect(objsOut).toHaveLength(96)
			expect(report).toMatchObject({
				objectsSeen: 96,
				repaired: { component96Layout: 1 },
				unrepairable: 0,
				unknownLayouts: {},
			})
			// field 28 (circuits) and every non-object field are byte-identical
			expect(after.filter((x) => x.f !== 2)).toEqual(before.filter((x) => x.f !== 2))
			// every object but Spray (index 94) byte-identical; Spray now has a loadable layout
			objsIn.forEach((o, i) => {
				if (i === 94) {
					expect(layoutKey(objsOut[i]!.p!)).toBe(TOOL_LAYOUT)
					expect(new TextDecoder().decode(objsOut[i]!.p!)).toContain('Spray')
				} else expect(objsOut[i]!.p).toEqual(o.p)
			})
			for (const o of objsOut) expect(() => anyFields(o.p!)).not.toThrow()
		}
	)
})
