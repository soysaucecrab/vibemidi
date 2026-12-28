import type { MidiFile, MidiNote } from "@vibemidi/music-core"
import { describe, expect, it } from "vitest"
import { evaluatePiece, parseChordLabel, pickSet, spread, summarize } from "../src/eval.ts"
import { parseArgs } from "../src/commands.ts"

const PPQ = 480
const BAR = 4 * PPQ

const chordNotes = (track: number, bar: number, pitches: number[]): MidiNote[] =>
    pitches.map(pitch => ({ track, channel: 0, pitch, velocity: 80, start: bar * BAR, duration: BAR }))

/** Four bars C | Am | F | G in C major, with the answer also spelled on a CHORDS track. */
const piece = (overrides: Partial<MidiFile> = {}): MidiFile => {
    const voicings = [[48, 60, 64, 67], [45, 57, 60, 64], [41, 57, 60, 65], [43, 55, 59, 62]]
    return {
        format: 1,
        ppq: PPQ,
        trackNames: ["POP909-CL 001", "MELODY", "BRIDGE", "PIANO", "CHORDS"],
        notes: [
            ...voicings.flatMap((v, bar) => chordNotes(3, bar, v)),
            // a wrong "answer" on the CHORDS track: if analysis saw it, it would find F# chords
            ...voicings.flatMap((_, bar) => chordNotes(4, bar, [54, 58, 61, 66, 70, 73])),
        ],
        markers: ["C:M", "A:m", "F:M", "G:7"].map((text, bar) => ({ track: 0, tick: bar * BAR, text })),
        keySignatures: [{ track: 0, tick: 0, sharps: 0, minor: false }],
        timeSignatures: [{ track: 0, tick: 0, numerator: 4, denominator: 4 }],
        tempos: [],
        ...overrides,
    }
}

describe("parseChordLabel", () => {
    it("reads root, quality and bass", () => {
        expect(parseChordLabel("C#:m7/E")).toEqual({ root: 1, quality: "m7", bass: 4, label: "C#:m7/E" })
        expect(parseChordLabel("Bb:M")).toMatchObject({ root: 10, bass: 10 })
    })

    it("returns null for no chord and nonsense", () => {
        expect(parseChordLabel("N")).toBeNull()
        expect(parseChordLabel("H:M")).toBeNull()
        expect(parseChordLabel("C")).toBeNull()
    })
})

describe("evaluatePiece", () => {
    it("scores key and bar chords and never looks at the CHORDS track", () => {
        const result = evaluatePiece("001.mid", piece())!
        expect(result).toMatchObject({ keyTruth: "C", keyFound: "C", keyCorrect: true, bars: 4, barsRootCorrect: 4, majMinBars: 4, barsMajMinCorrect: 4, otherBars: 0 })
    })

    it("counts a dominant seventh as the major family and reports misses", () => {
        const wrong = piece({ markers: ["C:M", "A:m", "F:M", "D:m"].map((text, bar) => ({ track: 0, tick: bar * BAR, text })) })
        const result = evaluatePiece("002.mid", wrong)!
        expect(result.barsMajMinCorrect).toBe(3)
        expect(result.misses).toEqual([{ bar: 4, truth: "D:m", found: expect.stringMatching(/^G:/) }])
    })

    it("skips bars marked as no chord, and pieces without notes or key", () => {
        const silent = piece({ markers: [{ track: 0, tick: 0, text: "N" }, ...["A:m", "F:M", "G:7"].map((text, i) => ({ track: 0, tick: (i + 1) * BAR, text }))] })
        expect(evaluatePiece("003.mid", silent)!.bars).toBe(3)
        expect(evaluatePiece("004.mid", piece({ keySignatures: [] }))).toBeNull()
        expect(evaluatePiece("005.mid", piece({ notes: [] }))).toBeNull()
    })

    it("treats relative and fifth-related keys as near misses", () => {
        const minor = evaluatePiece("006.mid", piece({ keySignatures: [{ track: 0, tick: 0, sharps: 0, minor: true }] }))!
        expect(minor).toMatchObject({ keyTruth: "Am", keyCorrect: false, keyRelated: true, keySignatureCorrect: true })
    })
})

describe("helpers", () => {
    it("keeps the dev set apart from the test set", () => {
        const files = Array.from({ length: 300 }, (_, i) => `${String(i).padStart(3, "0")}.mid`)
        const test = pickSet(files, "test", 999)
        const dev = pickSet(files, "dev", 100)
        expect(test).toHaveLength(20)
        expect(dev).toHaveLength(100)
        expect(dev.filter(f => test.includes(f))).toEqual([])
    })

    it("scores sus chords apart from major/minor", () => {
        const sus = piece({ markers: ["C:M", "A:m", "F:M", "G:sus4"].map((text, bar) => ({ track: 0, tick: bar * BAR, text })) })
        expect(evaluatePiece("007.mid", sus)).toMatchObject({ majMinBars: 3, barsMajMinCorrect: 3, otherBars: 1 })
    })

    it("spreads a sample evenly", () => {
        expect(spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 3)).toEqual([1, 6, 11])
        expect(spread([1, 2], 5)).toEqual([1, 2])
        expect(spread([1, 2, 3], 1)).toEqual([1])
    })

    it("summarises over bars and pieces", () => {
        const a = evaluatePiece("a", piece())!
        const b = { ...a, keyCorrect: false, keyRelated: false, keySignatureCorrect: false, barsMajMinCorrect: 2, barsRootCorrect: 3 }
        expect(summarize([a, b])).toEqual({
            pieces: 2, keyAccuracy: 0.5, keyRelatedAccuracy: 0.5, keySignatureAccuracy: 0.5, bars: 8, chordRootAccuracy: 0.875, chordMajMinAccuracy: 0.75, chordOtherAccuracy: 0,
        })
    })

    it("parses eval-analysis arguments", () => {
        expect(parseArgs(["eval-analysis", "--data", "eval/data/x", "--count", "5"]))
            .toMatchObject({ ok: true, command: "eval-analysis", evaluation: { dir: "eval/data/x", count: 5, set: "test" } })
        expect(parseArgs(["eval-analysis", "--data", "x", "--set", "train"]).ok).toBe(false)
        expect(parseArgs(["eval-analysis"]).ok).toBe(false)
    })
})
