import { describe, expect, it } from "vitest"
import {
    checkClashes, checkOverlaps, checkParallels, checkPlayability, checkRange, checkScope, checkStuck, INSTRUMENT_RANGES, runChecks,
    type CheckNote, type Meter,
} from "../src/index.ts"

const Q = 960
const M44: Meter = [4, 4]
const note = (track: string, start: number, pitch: number, duration = Q, voice?: string): CheckNote =>
    ({ track, start, duration, pitch, ...(voice === undefined ? {} : { voice }) })
const line = (track: string, voice: string | undefined, pitches: readonly number[], step = Q) =>
    pitches.map((p, i) => note(track, i * step, p, step, voice))

/** I-IV-V-I in C major, four voices, correct voice leading */
const chorale = (): CheckNote[] => [
    ...line("choir", "S", [72, 72, 71, 72]),
    ...line("choir", "A", [67, 69, 67, 67]),
    ...line("choir", "T", [64, 65, 62, 64]),
    ...line("choir", "B", [48, 53, 55, 48]),
]

describe("runChecks", () => {
    it("passes a correctly voiced chorale", () => {
        const report = runChecks(chorale(), { meter: M44, style: "counterpoint", ranges: { choir: [40, 81] } })
        expect(report.issues).toEqual([])
        expect(report.passed).toBe(true)
        expect(report.counts).toEqual({ range: 0, parallels: 0, clash: 0, overlap: 0, stuck: 0, scope: null, playability: null })
    })

    it("skips parallels in popular style and passes with only warnings", () => {
        const notes = [...line("lead", undefined, [60, 62, 60, 62, 60, 62, 60, 62]), ...line("pad", "a", [48, 50]), ...line("pad2", "b", [55, 57])]
        const report = runChecks(notes, { meter: M44, style: "popular" })
        expect(report.counts.parallels).toBeNull()
        expect(report.issues.map(i => i.check)).toEqual(["stuck"])
        expect(report.passed).toBe(true)
    })
})

describe("checkParallels", () => {
    // regression (SPEC 9): fugue voices moving in octaves were found in 61 places
    it("counts every step of voices moving in octaves", () => {
        const melody = Array.from({ length: 62 }, (_, i) => 60 + [0, 2, 4, 5, 7, 5, 4, 2][i % 8]!)
        const notes = [...line("organ", "S", melody.map(p => p + 12), Q / 2), ...line("organ", "B", melody.map(p => p - 12), Q / 2)]
        const issues = checkParallels(notes, M44)
        expect(issues).toHaveLength(61)
        expect(issues[0]!.message).toBe("Parallel octaves between organ/S and organ/B: C5-C3 -> D5-D3")
        expect(issues[0]).toMatchObject({ bar: 1, beat: 1.5, pitches: [74, 50] })
    })

    it("finds fifths but not contrary, oblique or repeated motion", () => {
        expect(checkParallels([...line("v", "a", [67, 69]), ...line("v", "b", [60, 62])], M44)).toHaveLength(1)
        expect(checkParallels([...line("v", "a", [67, 72]), ...line("v", "b", [60, 65])], M44)).toHaveLength(1) // leaping fifths too
        expect(checkParallels([...line("v", "a", [67, 65]), ...line("v", "b", [60, 70])], M44)).toHaveLength(0) // contrary
        expect(checkParallels([...line("v", "a", [67, 67]), ...line("v", "b", [60, 60])], M44)).toHaveLength(0) // repeated
        expect(checkParallels([...line("v", "a", [67, 74]), ...line("v", "b", [60, 60])], M44)).toHaveLength(0) // oblique
        expect(checkParallels([...line("v", "a", [67, 69]), ...line("w", undefined, [60, 62])], M44)).toHaveLength(0) // not a voice
    })
})

describe("checkClashes", () => {
    it("finds a semitone on the beat once, not off the beat", () => {
        const onBeat = [note("p", 0, 60, 2 * Q), note("p", 0, 61), note("p", Q, 64)]
        expect(checkClashes(onBeat, M44, "popular").map(i => [i.severity, i.bar, i.beat, i.pitches])).toEqual([["error", 1, 1, [60, 61]]])
        expect(checkClashes([note("p", 0, 60, 2 * Q), note("p", Q / 2, 61, Q / 4)], M44, "popular")).toEqual([])
        // against a held note it is only a warning, reported where the new note starts
        const held = checkClashes([note("p", 0, 60, 2 * Q), note("m", Q, 61)], M44, "popular")
        expect(held.map(i => [i.severity, i.beat, i.message])).toEqual([["warning", 2, "Semitone clash on the beat against a held note: C4 (p) against C#4 (m)"]])
        // a minor ninth counts, the same pitch does not
        expect(checkClashes([note("a", 0, 48), note("b", 0, 61), note("c", 0, 48)], M44, "popular")).toHaveLength(2)
    })

    it("counts major sevenths only in counterpoint", () => {
        const maj7 = [note("p", 0, 60), note("p", 0, 71)]
        expect(checkClashes(maj7, M44, "popular")).toEqual([])
        expect(checkClashes(maj7, M44, "counterpoint")[0]!.message).toBe("Major seventh clash on the beat: C4 (p) against B4 (p)")
    })
})

describe("checkStuck", () => {
    // regression (SPEC 9): a runaway scale hit the top of its range and repeated two notes
    it("warns about a scale stuck at the edge of its range", () => {
        // the scale climbs to C6, cannot go higher, and bounces between B5 and C6
        const pitches = [72, 74, 76, 77, 79, 81, 83, 84, 83, 84, 83, 84, 83, 84, 83, 84]
        const notes = line("lead", undefined, pitches, Q / 4)
        expect(checkRange(notes, { lead: [60, 84] }, M44)).toEqual([])
        const issues = checkStuck(notes, M44)
        expect(issues).toHaveLength(1)
        expect(issues[0]).toMatchObject({ severity: "warning", pitches: [83, 84] })
        expect(issues[0]!.message).toBe("lead moves only between B5-C6 for 10 notes")
    })

    it("ignores a held pedal note, short figures and chords below the top line", () => {
        expect(checkStuck(line("bass", undefined, Array(12).fill(36)), M44)).toEqual([])
        expect(checkStuck(line("lead", undefined, [60, 62, 60, 62, 60, 62, 60]), M44)).toEqual([])
        const chords = Array.from({ length: 10 }, (_, i) => [note("keys", i * Q, 60 + (i % 3)), note("keys", i * Q, i % 2 ? 52 : 50)]).flat()
        expect(checkStuck(chords, M44)).toEqual([])
    })
})

describe("other checks", () => {
    it("finds notes out of range, using the instrument table", () => {
        const issues = checkRange([note("Pedal", 0, 72), note("Pedal", Q, 48)], { Pedal: INSTRUMENT_RANGES["organ-pedal"] }, M44)
        expect(issues.map(i => i.message)).toEqual(["C5 is outside Pedal's range C2-G4"])
    })

    it("finds the same pitch overlapping itself", () => {
        expect(checkOverlaps([note("p", 0, 60, 2 * Q), note("p", Q, 60), note("p", Q, 64), note("q", 0, 60)], M44)).toHaveLength(1)
    })

    it("finds changes outside the requested bars and track", () => {
        const before = [note("bass", 0, 36), note("bass", 4 * Q, 36), note("keys", 4 * Q, 60)]
        const inside = [note("bass", 0, 36), note("bass", 4 * Q, 38), note("keys", 4 * Q, 60)]
        expect(checkScope(before, inside, { from: 4 * Q, to: 8 * Q }, M44, "bass")).toEqual([])
        const leaked = [note("bass", 0, 37), note("bass", 4 * Q, 38), note("keys", 4 * Q, 62)]
        expect(checkScope(before, leaked, { from: 4 * Q, to: 8 * Q }, M44, "bass").map(i => [i.track, i.bar, i.message])).toEqual([
            ["bass", 1, "C2 outside the requested range was removed or changed"],
            ["bass", 1, "C#2 outside the requested range was added or changed"],
            ["keys", 2, "C4 outside the requested range was removed or changed"],
            ["keys", 2, "D4 outside the requested range was added or changed"],
        ])
    })

    it("flags wide or crowded hands only when asked", () => {
        const wide = [note("lh", 0, 36), note("lh", 0, 52)]
        expect(checkPlayability(wide, M44).map(i => i.message)).toEqual(["One hand would span 16 semitones (C2-E3), more than 14"])
        expect(checkPlayability([60, 62, 64, 65, 67, 69].map(p => note("rh", 0, p)), M44)).toHaveLength(1)
        expect(runChecks(wide, { meter: M44, style: "popular" }).counts.playability).toBeNull()
    })
})
