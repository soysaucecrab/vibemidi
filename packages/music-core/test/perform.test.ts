import { describe, expect, it } from "vitest"
import { familyOf, performStrings, phrases, shortNotes, STRING_PERFORMANCE, type EditableNote } from "../src/index.ts"

const Q = 960
const n = (i: number, beat: number, beats: number, pitch: number, velocity = 0.6): EditableNote =>
    ({ id: `n${i}`, start: Math.round(beat * Q), duration: Math.round(beats * Q), pitch, velocity })

// two phrases at 96 bpm: a rising-falling line ending on a long note, a rest, then a second phrase
const line = [
    n(0, 0, 1, 62), n(1, 1, 1, 64), n(2, 2, 1, 65), n(3, 3, 1, 69), n(4, 4, 1, 67), n(5, 5, 1, 65), n(6, 6, 4, 64),
    n(7, 11, 1, 60), n(8, 12, 1, 62), n(9, 13, 2, 64),
]
const options = { meter: [4, 4] as const, bpm: 96, amount: 1 }

describe("string performance", () => {
    it("splits phrases at rests and after long notes", () => {
        expect(phrases(line, [4, 4]).map(p => p.length)).toEqual([7, 3])
        expect(phrases([n(0, 0, 4, 60), n(1, 4, 1, 62)], [4, 4]).map(p => p.length)).toEqual([1, 1])
    })

    it("shapes each phrase towards its highest note and eases off at its end", () => {
        const { notes, phrases: count } = performStrings(line, options)
        expect(count).toBe(2)
        const v = (id: string) => notes.find(x => x.id === id)?.velocity ?? 0
        // the A (69) is the peak of the first phrase
        expect(v("n3")).toBeGreaterThan(v("n0") + 0.05)
        expect(v("n3")).toBeGreaterThan(v("n6") + 0.08)
        expect(v("n6")).toBeLessThan(0.6)
        // at amount 0 nothing changes but the join of touching notes is also off
        const still = performStrings(line, { ...options, amount: 0 })
        expect(still.notes.map(x => [x.start, x.duration, x.velocity])).toEqual(line.map(x => [x.start, x.duration, x.velocity]))
        expect(still.volume).toEqual([])
    })

    it("overlaps notes bowed together, not notes across a rest", () => {
        const { notes, joined } = performStrings(line, options)
        const overlap = Math.round(STRING_PERFORMANCE.overlapSeconds * Q * 96 / 60)
        const d = (id: string) => notes.find(x => x.id === id)
        const s = (id: string) => line.find(x => x.id === id)?.start ?? 0
        expect((d("n0")?.start ?? 0) + (d("n0")?.duration ?? 0)).toBeGreaterThan(s("n1"))
        expect(d("n0")?.duration).toBe(s("n1") - s("n0") + overlap)
        expect(d("n6")?.duration).toBe(4 * Q)
        expect(joined).toBe(8)
    })

    it("swells long notes and returns to rest before the next one", () => {
        const { volume, swells } = performStrings(line, options)
        // the 4-beat E (2.5 s) and the 2-beat E (1.25 s) swell
        expect(swells).toBe(2)
        const { startDb, peakDb, endDb } = STRING_PERFORMANCE.swell
        const at = (pos: number) => volume.find(p => p.position === pos)?.db
        // bowed on from the F before it, the long E starts at rest and grows
        expect(at(6 * Q)).toBe(0)
        expect(at(Math.round(6 * Q + 0.45 * 4 * Q))).toBeCloseTo(peakDb, 3)
        expect(at(10 * Q)).toBeCloseTo(endDb, 3)
        // the phrase ends with it: back to rest 0.3 s after it
        expect(at(10 * Q + Math.round(0.3 * Q * 96 / 60))).toBe(0)
        expect(at(13 * Q)).toBe(0)
        // a separately bowed long note starts soft
        expect(performStrings([n(0, 0, 4, 64)], options).volume.find(p => p.position === 0)?.db).toBeCloseTo(startDb, 3)
        expect(volume[0]?.db).toBe(0)
        expect(volume[volume.length - 1]?.db).toBe(0)
        expect(volume.every((p, i) => i === 0 || p.position > (volume[i - 1]?.position ?? -1))).toBe(true)
    })

    it("performs the same notes the same way", () => {
        expect(performStrings(line, options)).toEqual(performStrings(line, options))
    })

    it("finds the notes a player bounces: very short ones, and detached ones", () => {
        // at 96 bpm a sixteenth lasts 0.16 s; a detached eighth (half its length) 0.16 s; a touching eighth 0.31 s
        const notes = [
            n(0, 0, 0.25, 60), n(1, 0.25, 0.25, 62), n(2, 0.5, 0.25, 64), n(3, 0.75, 0.25, 65),
            n(4, 1, 0.25, 67), n(5, 1.5, 0.5, 69), n(6, 2, 0.5, 71), n(7, 2.5, 0.5, 72), n(8, 3, 2, 74),
        ]
        expect([...shortNotes(notes, 96)].sort()).toEqual(["n0", "n1", "n2", "n3", "n4"])
        // a short note keeps its length in the performance: it leaves the string
        const played = performStrings(notes, { ...options, short: shortNotes(notes, 96) })
        expect(played.notes.find(x => x.id === "n1")?.duration).toBe(Math.round(0.25 * Q))
        expect((played.notes.find(x => x.id === "n5")?.duration ?? 0)).toBeGreaterThan(0.5 * Q)
    })

    it("tells which recorded instrument a Sampler plays from its sample names", () => {
        expect(familyOf(["VSCO2CE_v2_LLVln_ArcoVib_A3_p", "VSCO2CE_v2_LLVln_ArcoVib_A3_f"])).toBe("violin")
        expect(familyOf(["VSCO2CE_v2_LLVln_spic_A2_v1_rr1"])).toBe("violin-spiccato")
        expect(familyOf(["Kick", "Snare"])).toBeNull()
        expect(familyOf([])).toBeNull()
    })
})
