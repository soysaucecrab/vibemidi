import { describe, expect, it } from "vitest"
import { guessRoles, pitchName, trackStats, type AnalysisNote } from "../src/index.ts"

const Q = 960
const BAR = 4 * Q
const line = (pitches: number[], length = Q): AnalysisNote[] => pitches.map((pitch, i) => ({ start: i * length, duration: length, pitch }))
const chords = (voicings: number[][], length = BAR): AnalysisNote[] =>
    voicings.flatMap((v, i) => v.map(pitch => ({ start: i * length, duration: length, pitch })))

describe("trackStats", () => {
    it("measures range, density and polyphony", () => {
        const stats = trackStats(chords([[48, 52, 55], [53, 57, 60]]), 2 * BAR, BAR)
        expect(stats).toMatchObject({ notes: 6, lowest: 48, highest: 60, density: 3, medianDuration: BAR })
        expect(stats.polyphony).toBeCloseTo(3)
    })

    it("sees a single line as monophonic and handles no notes", () => {
        expect(trackStats(line([60, 62, 64, 65]), BAR, BAR).polyphony).toBeCloseTo(1)
        expect(trackStats([], BAR, BAR)).toMatchObject({ notes: 0, lowest: null, polyphony: 0 })
    })
})

describe("guessRoles", () => {
    const input = (label: string, notes: AnalysisNote[], instrument: string | null = "Vaporisateur") =>
        ({ label, instrument, stats: trackStats(notes, 4 * BAR, BAR) })

    it("tells melody, chords, bass, pad and drums apart", () => {
        const roles = guessRoles([
            input("Lead", line([72, 74, 76, 77, 79, 77, 76, 74])),
            input("Keys", chords([[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]], Q * 2)),
            input("Strings", chords([[60, 64, 67], [57, 60, 64]], 2 * BAR)),
            input("Bass", line([36, 36, 33, 33, 29, 29, 31, 31])),
            input("Drums", line([36, 38, 36, 38]), "Playfield"),
        ], BAR)
        expect(roles).toEqual(["melody", "chords", "pad", "bass", "drums"])
    })

    it("calls a middle line a counter line and leaves empty tracks alone", () => {
        const roles = guessRoles([
            input("Lead", line([79, 81, 83])),
            input("Alto", line([67, 69, 71])),
            input("Bass", line([40, 43, 45])),
            input("Empty", []),
        ], BAR)
        expect(roles).toEqual(["melody", "counter", "bass", null])
    })

    it("does not call a high lone line bass", () => {
        expect(guessRoles([input("Lead", line([72, 74]))], BAR)).toEqual(["melody"])
    })

    it("names pitches", () => {
        expect(pitchName(60)).toBe("C4")
        expect(pitchName(33)).toBe("A1")
    })
})
