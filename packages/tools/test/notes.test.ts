import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { analyze, EditError, readNotes } from "../src/index.ts"

const Q = 960
const BAR = 4 * Q

let server: StudioServer
let fake: FakeStudio
let studio: Studio
let project: FakeProject

/** Eight bars in C: C | Am | F | G | C | Am | F | G, with melody, piano chords, bass and drums. */
const song = () => {
    const p = new FakeProject({ duration: 8 * BAR })
    const voicings = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]]
    const roots = [48, 45, 41, 43]
    const lead = p.addUnit("Lead")
    lead.instrumentKey = "Vaporisateur"
    p.addNoteRegion(lead, 0, 8 * BAR, Array.from({ length: 32 }, (_, i) => ({ position: i * Q, duration: Q, pitch: [72, 74, 76, 77, 79, 77, 76, 74][i % 8]! })))
    const piano = p.addUnit("Piano")
    piano.instrumentKey = "Vaporisateur"
    p.addNoteRegion(piano, 0, 8 * BAR, Array.from({ length: 8 }, (_, b) => voicings[b % 4]!.map(pitch => ({ position: b * BAR, duration: BAR, pitch }))).flat())
    const bass = p.addUnit("Bass")
    bass.instrumentKey = "Vaporisateur"
    // a one-bar loop would be wrong here, so write all eight bars: two half notes per bar
    p.addNoteRegion(bass, 0, 8 * BAR, Array.from({ length: 16 }, (_, i) => ({ position: i * 2 * Q, duration: 2 * Q, pitch: roots[Math.floor(i / 2) % 4]! - 12 })))
    const drums = p.addUnit("Drums")
    drums.instrumentKey = "Playfield"
    p.addNoteRegion(drums, 0, BAR, [{ position: 0, duration: Q / 2, pitch: 36 }, { position: Q, duration: Q / 2, pitch: 38 }, { position: 2 * Q, duration: Q / 2, pitch: 36 }, { position: 3 * Q, duration: Q / 2, pitch: 38 }], { loopDuration: BAR })
    p.data.units.at(-1)!.noteRegions[0]!.duration = 8 * BAR
    return p
}

beforeEach(async () => {
    server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
    await server.start()
    project = song()
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
    await ready
    studio = new Studio(server)
})

afterEach(async () => {
    fake.socket.terminate()
    await server.stop()
})

describe("analyze", () => {
    it("finds the key, the progression and what each track does", async () => {
        const result = await analyze(studio)
        expect(result).toMatchObject({ fromBar: 1, toBar: 8 })
        expect(result.key).toMatchObject({ name: "C", relative: "Am" })
        expect(result.progression.map(p => p.chord)).toEqual(["C", "Am", "F", "G", "C", "Am", "F", "G"])
        const roles = Object.fromEntries(result.tracks.map(t => [t.track, t.role]))
        expect(roles).toEqual({ Lead: "melody", Piano: "chords", Bass: "bass", Drums: "drums" })
        const drums = result.tracks.find(t => t.track === "Drums")!
        expect(drums.notesPerBar).toBe(4)
        expect(result.tracks.find(t => t.track === "Bass")!.range).toBe("F1-C2")
        expect(fake.task).toBeNull()
    })

    it("looks at a span and at chosen tracks only", async () => {
        const result = await analyze(studio, { fromBar: 3, toBar: 4, tracks: ["Piano", "Bass"] })
        expect(result.progression).toEqual([{ fromBar: 3, toBar: 3, chord: "F" }, { fromBar: 4, toBar: 4, chord: "G" }])
        expect(result.tracks.map(t => t.track)).toEqual(["Piano", "Bass"])
    })

    it("merges bars that share a chord", async () => {
        project.userEdit(data => {
            const piano = data.units.find(u => u.label === "Piano")!
            piano.noteRegions[0]!.notes = piano.noteRegions[0]!.notes.map(n => ({ ...n, pitch: [60, 64, 67][piano.noteRegions[0]!.notes.indexOf(n) % 3]! }))
        })
        const result = await analyze(studio, { fromBar: 1, toBar: 2, tracks: ["Piano"] })
        expect(result.progression).toEqual([{ fromBar: 1, toBar: 2, chord: "C" }])
    })

    it("names wrong tracks and rejects reversed bars", async () => {
        await expect(analyze(studio, { tracks: ["Organ"] })).rejects.toThrow('No track named "Organ". Tracks: Lead, Piano, Bass, Drums')
        await expect(analyze(studio, { fromBar: 4, toBar: 2 })).rejects.toBeInstanceOf(EditError)
    })
})

describe("readNotes", () => {
    it("lists notes with bar, beat and names", async () => {
        const result = await readNotes(studio, { track: "Bass", fromBar: 2, toBar: 2 })
        expect(result).toMatchObject({ track: "Bass", fromBar: 2, toBar: 2, total: 2, truncated: false })
        expect(result.shown).toEqual([
            { bar: 2, beat: 1, pitch: "A1", midi: 33, beats: 2, velocity: 0.8 },
            { bar: 2, beat: 3, pitch: "A1", midi: 33, beats: 2, velocity: 0.8 },
        ])
    })

    it("cuts long lists and says so", async () => {
        const result = await readNotes(studio, { track: "Lead", limit: 5 })
        expect(result.total).toBe(32)
        expect(result.shown).toHaveLength(5)
        expect(result.truncated).toBe(true)
    })

    it("unrolls looping drum regions", async () => {
        const result = await readNotes(studio, { track: "Drums", fromBar: 8, toBar: 8 })
        expect(result.shown.map(n => [n.beat, n.midi])).toEqual([[1, 36], [2, 38], [3, 36], [4, 38]])
    })
})
