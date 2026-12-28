import { describe, expect, it } from "vitest"
import {
    applyNoteOp,
    humanize,
    legato,
    metricWeight,
    NOTE_OPS,
    quantize,
    removeOverlaps,
    scaleVelocity,
    staccato,
    thin,
    TransformError,
    transpose,
    type EditableNote,
} from "../src/index.ts"

const Q = 960
const BAR = 4 * Q
const E = Q / 2
const n = (id: string, start: number, duration: number, pitch = 40, velocity = 0.8): EditableNote => ({ id, start, duration, pitch, velocity })

/** A busy bass: eighth notes for two bars. */
const eighths = Array.from({ length: 16 }, (_, i) => n(`b${i}`, i * E, E, i % 2 === 0 ? 40 : 47))

describe("metricWeight", () => {
    it("ranks downbeat, mid-bar beat, other beats, offbeats and finer", () => {
        expect([0, 2 * Q, Q, 3 * Q, E, Q / 4].map(p => metricWeight(p, [4, 4]))).toEqual([4, 3, 2, 2, 1, 0])
        expect(metricWeight(BAR, [4, 4])).toBe(4)
        expect(metricWeight(3 * E, [6, 8])).toBe(3)
        expect(metricWeight(Q, [3, 4])).toBe(2)
    })

    it("tolerates slightly early or late playing", () => {
        expect(metricWeight(2 * Q + 20, [4, 4])).toBe(3)
        expect(metricWeight(BAR - 15, [4, 4])).toBe(4)
    })
})

describe("thin", () => {
    it("removes offbeats first and keeps every downbeat", () => {
        // 14 removable notes (two downbeats never go): half of them is 7
        const half = thin(eighths, 0.5, [4, 4])
        expect(half.length).toBe(9)
        expect(half.some(x => x.start === 0)).toBe(true)
        expect(half.some(x => x.start === BAR)).toBe(true)
        // the 7 that went are all offbeat eighths
        const gone = eighths.filter(x => !half.some(h => h.id === x.id))
        expect(gone.every(x => metricWeight(x.start, [4, 4]) === 1)).toBe(true)
    })

    it("at full amount leaves only the downbeats, held to the next one", () => {
        const thinned = thin(eighths, 1, [4, 4])
        expect(thinned.map(x => [x.start, x.duration])).toEqual([[0, BAR], [BAR, BAR]])
        expect(thinned.map(x => x.id)).toEqual(["b0", "b8"])
    })

    it("holds a line's notes over the gaps it leaves", () => {
        const thinned = thin(eighths, 0.5, [4, 4])
        for (let i = 0; i + 1 < thinned.length; i++) {
            expect(thinned[i]!.start + thinned[i]!.duration).toBe(thinned[i + 1]!.start)
        }
    })

    it("takes chords out whole and does not stretch them", () => {
        const chords = [0, E, Q, Q + E].flatMap((start, i) => [n(`c${i}a`, start, E, 60), n(`c${i}b`, start, E, 64)])
        const thinned = thin(chords, 1, [4, 4])
        expect(thinned.map(x => x.id)).toEqual(["c0a", "c0b"])
        expect(thinned.every(x => x.duration === E)).toBe(true)
    })

    it("does nothing at amount 0 and keeps the original objects of untouched notes", () => {
        expect(thin(eighths, 0, [4, 4])).toEqual(eighths)
        const half = thin(eighths, 0.25, [4, 4])
        const untouched = half.filter(x => x.duration === E)
        expect(untouched.every(x => eighths.includes(x))).toBe(true)
    })
})

describe("other operations", () => {
    it("transposes and refuses to leave the MIDI range", () => {
        expect(transpose([n("a", 0, Q, 60)], 12)[0]!.pitch).toBe(72)
        expect(() => transpose([n("a", 0, Q, 120)], 12)).toThrow(TransformError)
        expect(() => transpose([n("a", 0, Q, 60)], 1.5)).toThrow(TransformError)
    })

    it("scales velocity within 0..1", () => {
        expect(scaleVelocity([n("a", 0, Q, 60, 0.5)], 0.2)[0]!.velocity).toBe(0.6)
        expect(scaleVelocity([n("a", 0, Q, 60, 0.9)], 1)[0]!.velocity).toBe(1)
        expect(scaleVelocity([n("a", 0, Q, 60, 0.5)], -1)[0]!.velocity).toBe(0.01)
    })

    it("makes lines legato or staccato", () => {
        const line = [n("a", 0, E), n("b", Q, E)]
        expect(legato(line, 1).map(x => x.duration)).toEqual([Q, E])
        expect(legato(line, 0.5)[0]!.duration).toBe(E + E / 2)
        expect(staccato([n("a", 0, Q)], 1)[0]!.duration).toBe(Math.round(Q * 0.3))
    })

    it("quantizes towards sixteenths", () => {
        expect(quantize([n("a", 250, Q)], 1)[0]!.start).toBe(240)
        expect(quantize([n("a", 250, Q)], 0.5)[0]!.start).toBe(245)
    })

    it("humanizes deterministically, moving chords together", () => {
        const chord = [n("a", Q, Q, 60), n("b", Q, Q, 64), n("c", 2 * Q, Q, 67)]
        const once = humanize(chord, 1)
        expect(humanize(chord, 1)).toEqual(once)
        expect(once[0]!.start).toBe(once[1]!.start)
        for (const x of once) {expect(Math.abs(x.start - chord.find(c => c.id === x.id)!.start)).toBeLessThanOrEqual(Q / 8)}
    })

    it("removes same-pitch overlaps", () => {
        expect(removeOverlaps([n("a", 0, Q, 60), n("b", E, Q, 60), n("c", 0, Q, 64)]).map(x => [x.id, x.duration]))
            .toEqual([["a", E], ["c", Q], ["b", Q]])
    })

    it("dispatches by name and lists Korean words for every operation", () => {
        expect(applyNoteOp(eighths, "thin", 1, [4, 4])).toHaveLength(2)
        for (const op of Object.values(NOTE_OPS)) {expect(op.expressions.ko.length).toBeGreaterThan(0)}
    })
})
