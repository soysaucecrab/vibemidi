import { describe, expect, it } from "vitest"
import {
    BlueprintError, checkParallels, composePiece, parseBlueprint, parseChord, parseKey, parsePitch, voiceLead, ORGAN_CHORALE,
    type Blueprint, type SectionPlan,
} from "../src/index.ts"

const piece = (sections: SectionPlan[], over: Partial<Blueprint> = {}): Blueprint =>
    ({ title: "Test", key: "C minor", meter: [4, 4], bpm: 80, ensemble: "organ", sections, ...over })

const HYMN: SectionPlan = { name: "Hymn", bars: 8, texture: "chorale", dynamic: 0.6, chords: ["Cm", "Fm", "G7", "Cm", "Ab", "Fm", "G", "Cm"] }

describe("chords and keys", () => {
    it("reads chord symbols, slash basses and the tones four voices must keep", () => {
        expect(parseChord("G7")).toMatchObject({ root: 7, tones: [7, 11, 2, 5], bass: 7, essential: [7, 11, 5], seventh: 5 })
        expect(parseChord("Bb/D")).toMatchObject({ root: 10, tones: [10, 2, 5], bass: 2 })
        expect(parseChord("F#dim7")).toMatchObject({ tones: [6, 9, 0, 3], seventh: 3 })
        expect(parseChord("Bø").quality).toBe("m7b5")
        expect(() => parseChord("H7")).toThrow("note name")
        expect(() => parseChord("Cfoo")).toThrow('Unknown chord quality "foo"')
    })

    it("reads keys and pitches", () => {
        expect(parseKey("C minor")).toMatchObject({ tonic: 0, minor: true, leadingTone: 11 })
        expect(parseKey("Eb")).toMatchObject({ tonic: 3, minor: false })
        expect(parseKey("F#m").scale).toEqual([6, 8, 9, 11, 1, 2, 5])
        expect([parsePitch("C4"), parsePitch("F#3"), parsePitch("Bb5"), parsePitch("C-1")]).toEqual([60, 54, 82, 0])
    })
})

describe("voiceLead", () => {
    it("voices a cadence in range, complete, without parallels, resolving the seventh", () => {
        const key = parseKey("C major")
        const chords = ["C", "F", "G7", "C"].map(parseChord)
        const voicings = voiceLead(chords.map(chord => ({ chord })), ORGAN_CHORALE, key)
        voicings.forEach((v, i) => {
            const chord = chords[i]!
            expect(v.B % 12).toBe(chord.bass)
            for (const pc of chord.essential) {expect([v.S, v.A, v.T, v.B].map(p => p % 12)).toContain(pc)}
            expect(v.B < v.T && v.T < v.A && v.A < v.S).toBe(true)
        })
        const notes = voicings.flatMap((v, i) => (["S", "A", "T", "B"] as const).map(voice => ({ track: "x", voice, start: i * 960, duration: 960, pitch: v[voice] })))
        expect(checkParallels(notes, [4, 4])).toEqual([])
        // the seventh of G7 (F) falls to E
        const fVoice = (["S", "A", "T", "B"] as const).find(voice => voicings[2]![voice] % 12 === 5)!
        expect(voicings[2]![fVoice] - voicings[3]![fVoice]).toBe(1)
    })
})

describe("inversions", () => {
    it("chooses an inversion when root position would make parallels, and keeps a slash bass", () => {
        const key = parseKey("C minor")
        // G-C-D over Cm-Fm-G7 in root position gives parallel fifths between soprano and bass
        const slots = [{ chord: parseChord("Cm"), soprano: 67 }, { chord: parseChord("Fm"), soprano: 72, sopranoBefore: 67 }, { chord: parseChord("G7"), soprano: 74, sopranoBefore: 72, cadence: true }]
        const voicings = voiceLead(slots, ORGAN_CHORALE, key)
        expect(voicings.map(v => v.B % 12)).toEqual([0, 8, 7]) // C, Ab (Fm in first inversion), G
        const fixed = voiceLead([{ chord: parseChord("C/E") }, { chord: parseChord("F") }], ORGAN_CHORALE, parseKey("C"))
        expect(fixed[0]!.B % 12).toBe(4)
    })
})

describe("parseBlueprint", () => {
    it("lists every problem at once", () => {
        const bad = piece([
            { name: "A", bars: 4, texture: "chorale", dynamic: 2, chords: ["C", "Xq", "Cmaj7"] },
            { name: "B", bars: 2, texture: "melody", dynamic: 0.5, chords: ["C", "G"], theme: [{ pitch: "C5", beats: 3 }] },
        ], { key: "H major", bpm: 400 })
        try {
            parseBlueprint(bad)
            expect.unreachable()
        } catch (error) {
            expect(error).toBeInstanceOf(BlueprintError)
            const problems = (error as BlueprintError).problems
            expect(problems).toHaveLength(7)
            expect(problems.join("\n")).toContain("3 chords for 4 bars; give 4 or 8 or 16 chords")
            expect(problems.join("\n")).toContain("the theme lasts 3 quarter notes but 2 bars need 8")
            expect(problems.join("\n")).toContain('"Cmaj7" puts a major seventh against its root')
        }
        // composing the first section only reads the first section
        expect(() => parseBlueprint({ ...bad, key: "C", bpm: 80, sections: [piece([]).sections[0] ?? { name: "A", bars: 1, texture: "chorale", dynamic: 0.5, chords: ["C"] }, bad.sections[1]!] }, 0)).not.toThrow()
    })
})

describe("composePiece", () => {
    it("writes an organ chorale that passes every check", () => {
        const result = composePiece(piece([HYMN]))
        const [section] = result.sections
        expect(section).toMatchObject({ name: "Hymn", fromBar: 1, toBar: 8, start: 0, end: 8 * 3840 })
        expect(section!.report.issues).toEqual([])
        expect(section!.notes).toHaveLength(32)
        expect(new Set(section!.notes.map(n => n.track))).toEqual(new Set(["Organ Manual I", "Organ Manual II", "Organ Pedal"]))
        expect(result.advice).toEqual([])
    })

    it("joins sections without parallels and is deterministic", () => {
        const sections: SectionPlan[] = [
            HYMN,
            { name: "Toccata", bars: 4, texture: "toccata", dynamic: 1, chords: ["Cm", "Ab", "Fm", "G7"] },
            { name: "Theme", bars: 2, texture: "melody", dynamic: 0.7, chords: ["Cm", "G7", "Ab", "G"],
                theme: [{ pitch: "G4", beats: 1 }, { pitch: "C5", beats: 1 }, { pitch: "D5", beats: 1 }, { pitch: "Eb5", beats: 1 },
                    { pitch: "Eb5", beats: 1 }, { pitch: "C5", beats: 1 }, { pitch: "D5", beats: 1 }, { pitch: "B4", beats: 1 }] },
            { name: "End", bars: 2, texture: "chorale", dynamic: 1, chords: ["Fm", "G7", "Cm", "Cm"] },
        ]
        const a = composePiece(piece(sections)), b = composePiece(piece(sections))
        expect(a).toEqual(b)
        expect(a.sections.map(s => [s.name, s.fromBar, s.toBar])).toEqual([["Hymn", 1, 8], ["Toccata", 9, 12], ["Theme", 13, 14], ["End", 15, 16]])
        for (const section of a.sections) {expect(section.report.issues.filter(i => i.severity === "error")).toEqual([])}
        // composing only through the second section gives the same first two sections
        expect(composePiece(piece(sections), 1).sections).toEqual(a.sections.slice(0, 2))
    })

    it("reports a melody that clashes with its chord, and advises about the ending", () => {
        const clash: SectionPlan = { name: "A", bars: 1, texture: "melody", dynamic: 0.5, chords: ["C"], theme: [{ pitch: "F5", beats: 4 }] }
        const result = composePiece(piece([clash], { key: "C major" }))
        expect(result.sections[0]!.report.passed).toBe(false)
        expect(result.sections[0]!.report.issues[0]!.message).toMatch(/Semitone clash on the beat: E\d \(.+\) against F5/)
        expect(composePiece(piece([{ ...HYMN, chords: [...HYMN.chords.slice(0, 7), "G"] }])).advice).toEqual(["The piece ends on G, not on the tonic of C minor"])
    })

    it("writes piano arpeggios", () => {
        const result = composePiece(piece([{ name: "Loop", bars: 8, texture: "arpeggio", dynamic: 0.5, chords: ["Am", "F", "C", "G", "Am", "F", "C", "G"] }], { key: "A minor", ensemble: "piano" }))
        expect(result.tracks).toEqual(["Piano RH", "Piano LH"])
        expect(result.sections[0]!.report.passed).toBe(true)
    })
})

describe("loops", () => {
    it("voices the opening from the closing chord and checks the seam", () => {
        const loop: SectionPlan = { name: "Loop", bars: 4, texture: "chorale", dynamic: 0.5, chords: ["Am", "F", "C", "E7"] }
        const looped = composePiece(piece([loop], { key: "A minor", loop: true }))
        expect(looped.sections[0]!.report.passed).toBe(true)
        expect(looped.advice).toEqual([])
        // the seam has no parallels: last chord into the first
        const notes = looped.sections[0]!.notes
        const tail = notes.filter(n => n.start === 3 * 3840)
        const head = notes.filter(n => n.start === 0).map(n => ({ ...n, start: n.start + 4 * 3840 }))
        expect(checkParallels([...tail, ...head], [4, 4])).toEqual([])
        expect(composePiece(piece([{ ...loop, chords: ["Am", "F", "E7", "Am"] }], { key: "A minor", loop: true })).advice[0]).toMatch(/ends on Am, the chord it starts with/)
    })
})

describe("voicing errors", () => {
    it("say the section, bar and beat", () => {
        // a fixed slash bass that cannot avoid parallels under the melody: G-C-D over C-F/... in root position
        const bad: SectionPlan = { name: "Theme", bars: 1, texture: "melody", dynamic: 0.5, chords: ["Cm/C", "Fm/F", "G7/G", "Cm/C"],
            theme: [{ pitch: "G4", beats: 1 }, { pitch: "C5", beats: 1 }, { pitch: "D5", beats: 1 }, { pitch: "C5", beats: 1 }] }
        expect(() => composePiece(piece([HYMN, bad]))).toThrow(/^Section 2 "Theme", bar 9, beat 3: No voicing of chord 3 \(G7\/G\)/)
    })
})

// a two-bar subject in C minor: C Eb D C | B C G (half)
const SUBJECT = [["C5", 1], ["Eb5", 1], ["D5", 1], ["C5", 1], ["B4", 1], ["C5", 1], ["G4", 2]].map(([pitch, beats]) => ({ pitch: pitch as string, beats: beats as number }))

describe("fugue", () => {
    it("states the subject and answer in turn and fills the rest with counterpoint that passes the checks", () => {
        const fugue: SectionPlan = { name: "Fugue", bars: 12, texture: "fugue", dynamic: 0.7, theme: SUBJECT,
            chords: ["Cm", "Cm", "G", "Cm", "Gm", "Gm", "D", "Gm", "Cm", "Cm", "G", "Cm", "Gm", "Gm", "D", "Gm", "Cm", "Fm", "Bb", "Eb", "Ab", "Fm", "G", "G"] }
        const result = composePiece(piece([fugue]))
        const section = result.sections[0]!
        expect(section.report.issues.filter(i => i.severity === "error")).toEqual([])
        // entries: alto at bar 1, soprano answers at bar 3 a fifth higher (G), tenor at bar 5, pedal answers at bar 7
        const first = (voice: string) => section.notes.filter(n => n.voice === voice)[0]!
        expect([first("A").start, first("S").start, first("T").start, first("B").start]).toEqual([0, 2 * 3840, 4 * 3840, 6 * 3840])
        expect([first("A").pitch % 12, first("S").pitch % 12, first("T").pitch % 12, first("B").pitch % 12]).toEqual([0, 7, 0, 7])
        expect(new Set(section.notes.map(n => n.track))).toEqual(new Set(["Organ Manual I", "Organ Manual II", "Organ Pedal"]))
    })

    it("asks for whole bars and room for every entry", () => {
        const short: SectionPlan = { name: "F", bars: 4, texture: "fugue", dynamic: 0.7, theme: SUBJECT, chords: ["Cm", "G", "Cm", "G"] }
        expect(() => parseBlueprint(piece([short]))).toThrow("4 entries of a 2-bar subject need at least 8 bars")
        expect(() => parseBlueprint(piece([{ ...short, bars: 8, chords: Array(8).fill("Cm"), theme: [{ pitch: "C5", beats: 3 }] }]))).toThrow("make it 1 to 4 whole bars")
    })
})

describe("forms", () => {
    it("every form composes and passes its checks once chords are filled in", async () => {
        const { FORMS } = await import("../src/index.ts")
        const plan = ["Cm", "Fm", "G7", "Cm", "Ab", "Fm", "G7", "Cm"]
        for (const [id, form] of Object.entries(FORMS)) {
            const sections = form.sections.map(s => ({
                name: s.name, bars: s.bars, texture: s.texture, dynamic: s.dynamic,
                chords: Array.from({ length: s.bars }, (_, i) => plan[i % plan.length]!),
                ...(s.texture === "melody" ? { theme: Array.from({ length: s.bars }, (_, i) => ({ pitch: ["G4", "C5", "D5", "Eb5", "C5", "C5", "D5", "C5"][i % 8]!, beats: 4 })) } : {}),
                ...(s.texture === "fugue" ? { theme: SUBJECT } : {}),
            }))
            const result = composePiece(piece(sections as SectionPlan[], { ensemble: form.ensembles[0] }))
            for (const section of result.sections) {expect(section.report.passed, `${id} ${section.name}`).toBe(true)}
        }
    })
})
