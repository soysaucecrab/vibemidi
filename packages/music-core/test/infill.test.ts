import { describe, expect, it } from "vitest"
import { infill, runChecks, type InfillNote } from "../src/index.ts"

const BAR = 3840, E = 480
const ROOTS: Record<string, number> = { Am: 45, F: 41, C: 48, G: 43, Dm: 50, E: 40 }
const TRIADS: Record<string, number[]> = { Am: [57, 60, 64], F: [57, 60, 65], C: [55, 60, 64], G: [55, 59, 62], Dm: [57, 62, 65], E: [56, 59, 64] }

/** A bass playing eighth-note roots with a fifth on the last eighth, over the given chords, one per bar */
const bass = (chords: (string | null)[]): InfillNote[] => chords.flatMap((c, bar) => c === null ? [] :
    Array.from({ length: 8 }, (_, i) => ({ start: bar * BAR + i * E, duration: E - 40, pitch: ROOTS[c]! + (i === 7 ? 7 : 0), velocity: 0.8 })))
const piano = (chords: (string | null)[]): InfillNote[] => chords.flatMap((c, bar) => c === null ? [] :
    TRIADS[c]!.map(pitch => ({ start: bar * BAR, duration: BAR, pitch, velocity: 0.6 })))

describe("infill", () => {
    it("fills a bass gap from the bars around it, on the chord the piano plays there", () => {
        const chords = ["Am", "F", "C", "G", "Dm", "F", "C", "E"]
        const result = infill({ target: bass(["Am", "F", "C", "G", null, "F", "C", "E"]), others: piano(chords), from: 4 * BAR, to: 5 * BAR, meter: [4, 4] })
        expect(result.harmonySource).toBe("other tracks")
        expect(result.candidates.map(c => c.strategy)).toEqual(["continue", "mirror", "new-line"])
        const [first] = result.candidates
        expect(first!.notes).toHaveLength(8)
        // roots move to D, the last eighth to its fifth (A)
        expect(first!.notes.slice(0, 7).every(n => n.pitch % 12 === 2)).toBe(true)
        expect(first!.notes[7]!.pitch % 12).toBe(9)
        for (const candidate of result.candidates) {
            expect(candidate.notes.every(n => n.start >= 4 * BAR && n.start + n.duration <= 5 * BAR)).toBe(true)
            const notes = [...candidate.notes.map(n => ({ ...n, track: "Bass" })), ...piano(chords).map(n => ({ ...n, track: "Piano" }))]
            expect(runChecks(notes, { meter: [4, 4], style: "popular" }).passed, candidate.strategy).toBe(true)
        }
    })

    it("takes the harmony from the phrase before when nothing else plays, and voices chords for a chord track", () => {
        const result = infill({ target: piano(["Am", "F", "C", "G", null, null, null, null, "Am"]), others: [], from: 4 * BAR, to: 8 * BAR, meter: [4, 4] })
        expect(result.harmonySource).toBe("phrase before")
        const third = result.candidates[2]!
        expect(third.strategy).toBe("new-line")
        expect(third.description).toMatch(/voicings/)
        // the phrase before repeats over its own chords, so the fresh voicings come out the same and are varied
        const key = (notes: readonly InfillNote[]) => notes.map(n => `${n.start}:${n.pitch}`).join(",")
        expect(new Set(result.candidates.map(c => key(c.notes))).size).toBe(3)
    })

    it("makes three different candidates even for a track with one note per bar", () => {
        const roots = (chords: (string | null)[]): InfillNote[] => chords.flatMap((c, bar) => c === null ? [] : [{ start: bar * BAR, duration: BAR - 40, pitch: ROOTS[c]!, velocity: 0.8 }])
        const result = infill({ target: roots(["Am", "F", "C", "G", null, "Am", "F", "E"]), others: [], from: 4 * BAR, to: 5 * BAR, meter: [4, 4] })
        const keys = result.candidates.map(c => c.notes.map(n => `${n.start}:${n.pitch}`).join(","))
        expect(new Set(keys).size).toBe(3)
        expect(result.candidates.some(c => c.description.includes("varied"))).toBe(true)
    })

    it("refuses when the track has nothing nearby to continue", () => {
        expect(() => infill({ target: bass(["Am"]), others: [], from: 8 * BAR, to: 9 * BAR, meter: [4, 4] })).toThrow("nothing to continue")
        expect(() => infill({ target: bass(["Am"]), others: [], from: 100, to: BAR, meter: [4, 4] })).toThrow("whole bars")
    })
})
