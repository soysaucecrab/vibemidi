import { describe, expect, it } from "vitest"
import {
    bassLine,
    chordFamily,
    chordRoleScore,
    chordName,
    detectChords,
    detectKey,
    detectSongKey,
    dominantInSpan,
    keyName,
    keySignatureName,
    keySignatureTonic,
    MidiError,
    parseMidi,
    type AnalysisNote,
} from "../src/index.ts"

// ------------------------------------------------------------------ a tiny MIDI writer for tests

const vlq = (value: number): number[] => {
    const out = [value & 0x7f]
    let v = value >> 7
    while (v > 0) {
        out.unshift((v & 0x7f) | 0x80)
        v >>= 7
    }
    return out
}
const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]
const ascii = (text: string) => [...text].map(c => c.charCodeAt(0))
const track = (events: number[][]) => {
    const body = [...events.flat(), 0, 0xff, 0x2f, 0]
    return [...ascii("MTrk"), ...u32(body.length), ...body]
}
const midi = (ppq: number, tracks: number[][]) =>
    new Uint8Array([...ascii("MThd"), ...u32(6), 0, 1, 0, tracks.length, (ppq >> 8) & 0xff, ppq & 0xff, ...tracks.flat()])

describe("parseMidi", () => {
    const file = midi(480, [
        track([
            [...vlq(0), 0xff, 0x03, ...vlq(4), ...ascii("Meta")],
            [...vlq(0), 0xff, 0x51, 3, 0x07, 0xa1, 0x20], // 500000 us = 120 bpm
            [...vlq(0), 0xff, 0x58, 4, 3, 2, 24, 8], // 3/4
            [...vlq(0), 0xff, 0x59, 2, 0xfa, 1], // 6 flats, minor = Ebm
            [...vlq(960), 0xff, 0x06, 4, ...ascii("C:M7")],
        ]),
        track([
            [...vlq(0), 0xff, 0x03, ...vlq(5), ...ascii("PIANO")],
            [...vlq(0), 0x90, 60, 100],
            [...vlq(0), 64, 90], // running status
            [...vlq(480), 0x80, 60, 0],
            [...vlq(240), 0x90, 64, 0], // note-on with velocity 0 ends a note
            [...vlq(0), 0xc0, 5], // program change: one data byte
            [...vlq(0), 0xb0, 64, 127], // controller
        ]),
    ])

    it("reads notes with running status and velocity-zero note-offs", () => {
        const parsed = parseMidi(file)
        expect(parsed.ppq).toBe(480)
        expect(parsed.trackNames).toEqual(["Meta", "PIANO"])
        expect(parsed.notes).toEqual([
            { track: 1, channel: 0, pitch: 60, velocity: 100, start: 0, duration: 480 },
            { track: 1, channel: 0, pitch: 64, velocity: 90, start: 0, duration: 720 },
        ])
    })

    it("reads markers, tempo, time and key signatures", () => {
        const parsed = parseMidi(file)
        expect(parsed.markers).toEqual([{ track: 0, tick: 960, text: "C:M7" }])
        expect(parsed.tempos).toEqual([{ track: 0, tick: 0, microsecondsPerQuarter: 500000 }])
        expect(parsed.timeSignatures).toEqual([{ track: 0, tick: 0, numerator: 3, denominator: 4 }])
        expect(parsed.keySignatures).toEqual([{ track: 0, tick: 0, sharps: -6, minor: true }])
    })

    it("refuses files that are not MIDI", () => {
        expect(() => parseMidi(new Uint8Array([1, 2, 3, 4]))).toThrow(MidiError)
        expect(() => parseMidi(midi(480, []).subarray(0, 10))).toThrow(MidiError)
    })

    it("names key signatures", () => {
        expect(keySignatureName(0, false)).toBe("C")
        expect(keySignatureName(0, true)).toBe("Am")
        expect(keySignatureName(-6, false)).toBe("Gb")
        expect(keySignatureName(-6, true)).toBe("D#m")
        expect(keySignatureName(3, false)).toBe("A")
        expect(keySignatureTonic(-1, false)).toBe(5)
        expect(keySignatureTonic(2, true)).toBe(11)
    })
})

// ------------------------------------------------------------------ analysis

const Q = 960
const BAR = 4 * Q
const block = (bar: number, pitches: number[], beats = 4): AnalysisNote[] =>
    pitches.map(pitch => ({ start: bar * BAR, duration: beats * Q, pitch }))
const melody = (bar: number, pitches: number[]): AnalysisNote[] =>
    pitches.map((pitch, i) => ({ start: bar * BAR + i * (Q / 2), duration: Q / 2, pitch }))

describe("detectKey", () => {
    it("finds C major from a scale and cadence", () => {
        const notes = [...melody(0, [60, 62, 64, 65, 67, 69, 71, 72]), ...block(1, [55, 59, 62, 65]), ...block(2, [48, 52, 55, 60])]
        expect(keyName(detectKey(notes)!)).toBe("C")
    })

    it("finds A minor when the leading tone is there", () => {
        const notes = [
            ...block(0, [45, 57, 60, 64]), ...block(1, [50, 57, 62, 65]), ...block(2, [52, 56, 59, 64]), ...block(3, [45, 57, 60, 64]),
            ...melody(4, [69, 71, 72, 74, 76, 77, 80, 81]),
        ]
        expect(keyName(detectKey(notes)!)).toBe("Am")
    })

    it("follows a transposed progression", () => {
        // I - IV - V - I in Eb
        const notes = [...block(0, [39, 55, 58, 63]), ...block(1, [44, 56, 60, 63]), ...block(2, [46, 55, 58, 62]), ...block(3, [39, 55, 58, 63])]
        expect(keyName(detectKey(notes)!)).toBe("D#")
    })

    it("returns null without notes and ranks all 24 keys", () => {
        expect(detectKey([])).toBeNull()
        expect(detectKey(block(0, [60, 64, 67]))!.ranking).toHaveLength(24)
    })
})

describe("detectChords", () => {
    const progression = [
        ...block(0, [48, 60, 64, 67]), // C
        ...block(1, [45, 57, 60, 64]), // Am
        ...block(2, [41, 57, 60, 65]), // F
        ...block(3, [43, 55, 59, 62]), // G
    ]

    it("names one chord per bar for block chords", () => {
        const chords = detectChords(progression, 0, 4 * BAR)
        expect(chords.map(chordName)).toEqual(["C", "Am", "F", "G"])
        expect(chords.map(c => [c.from / BAR, c.to / BAR])).toEqual([[0, 1], [1, 2], [2, 3], [3, 4]])
    })

    it("is not thrown by a melody with passing tones", () => {
        const notes = [...progression, ...melody(0, [72, 74, 76, 77, 79, 77, 76, 74]), ...melody(2, [77, 76, 74, 72, 69, 71, 72, 74])]
        expect(detectChords(notes, 0, 4 * BAR).map(chordName)).toEqual(["C", "Am", "F", "G"])
    })

    it("finds sevenths and inversions", () => {
        const notes = [...block(0, [43, 53, 59, 62]), ...block(1, [52, 60, 67, 72])] // G7, C/E
        expect(detectChords(notes, 0, 2 * BAR).map(chordName)).toEqual(["G7", "C/E"])
    })

    it("keeps a chord through silence", () => {
        const notes = [...block(0, [48, 60, 64, 67], 2), ...block(1, [41, 57, 60, 65])]
        const chords = detectChords(notes, 0, 2 * BAR)
        expect(chords.map(chordName)).toEqual(["C", "F"])
        expect(chords[0]!.to).toBe(BAR)
    })
})

describe("helpers", () => {
    it("groups qualities into families", () => {
        expect(["M", "7", "M7", "6"].map(chordFamily)).toEqual(["maj", "maj", "maj", "maj"])
        expect(["m", "m7", "m6"].map(chordFamily)).toEqual(["min", "min", "min"])
        expect(["dim", "dim7", "m7b5"].map(chordFamily)).toEqual(["dim", "dim", "dim"])
        expect(chordFamily("sus4")).toBe("sus")
    })

    it("picks the longest segment in a span", () => {
        const segments = [{ from: 0, to: 1000, name: "a" }, { from: 1000, to: 3840, name: "b" }]
        expect(dominantInSpan(segments, 0, 3840)?.name).toBe("b")
        expect(dominantInSpan(segments, 5000, 6000)).toBeNull()
    })
})

describe("song key", () => {
    // Am - F - C - G - Am - Dm - E - Am: a minor-key progression whose pitch content leans towards C major
    const minorSong = [
        ...block(0, [45, 57, 60, 64]), ...block(1, [41, 57, 60, 65]), ...block(2, [48, 55, 60, 64]), ...block(3, [43, 55, 59, 62]),
        ...block(4, [45, 57, 60, 64]), ...block(5, [50, 57, 62, 65]), ...block(6, [40, 56, 59, 64]), ...block(7, [45, 57, 60, 64]),
    ]

    it("uses the bass line: the lowest note sounding at each onset", () => {
        const notes = [{ start: 0, duration: 960, pitch: 48 }, { start: 0, duration: 960, pitch: 64 }, { start: 480, duration: 480, pitch: 60 }]
        expect(bassLine(notes).map(n => n.pitch)).toEqual([48])
    })

    it("scores chords by their role in a key", () => {
        const chords = detectChords(minorSong, 0, 8 * BAR, { key: null })
        expect(chordRoleScore(chords, { tonic: 9, mode: "minor" })).toBeGreaterThan(chordRoleScore(chords, { tonic: 0, mode: "major" }))
        expect(chordRoleScore([], { tonic: 0, mode: "major" })).toBe(0)
    })

    it("hears a minor song that starts and ends on its tonic", () => {
        expect(keyName(detectSongKey(minorSong)!)).toBe("Am")
    })

    it("can still use the Krumhansl profile on request", () => {
        expect(detectKey(minorSong, undefined, undefined, { profile: "krumhansl", bassWeight: 0 })!.ranking).toHaveLength(24)
    })
})

describe("key report", () => {
    it("names the relative key and flags a close call", async () => {
        const { keyReport, relativeKey } = await import("../src/index.ts")
        expect(relativeKey({ tonic: 0, mode: "major" })).toEqual({ tonic: 9, mode: "minor" })
        expect(relativeKey({ tonic: 9, mode: "minor" })).toEqual({ tonic: 0, mode: "major" })
        const estimate = {
            tonic: 0, mode: "major" as const, score: 0.8,
            ranking: [{ tonic: 0, mode: "major" as const, score: 0.8 }, { tonic: 9, mode: "minor" as const, score: 0.75 }],
        }
        expect(keyReport(estimate)).toMatchObject({ relative: { tonic: 9, mode: "minor" }, ambiguous: true })
        expect(keyReport({ ...estimate, ranking: [estimate.ranking[0]!, { tonic: 9, mode: "minor", score: 0.3 }] }).ambiguous).toBe(false)
    })
})
