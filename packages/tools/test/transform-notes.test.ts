import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio, type FakeProjectData } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { EditError, revertEdit, SilentFailureError, transformNotes } from "../src/index.ts"

const Q = 960
const BAR = 4 * Q
const E = Q / 2

let server: StudioServer
let fake: FakeStudio
let studio: Studio
let project: FakeProject

/** Eight bars: Bass in eighths, Piano holding chords. */
const song = () => {
    const p = new FakeProject({ duration: 8 * BAR })
    const bass = p.addUnit("Bass")
    p.addNoteRegion(bass, 0, 8 * BAR, Array.from({ length: 64 }, (_, i) => ({ position: i * E, duration: E, pitch: i % 2 === 0 ? 36 : 43 })))
    const piano = p.addUnit("Piano")
    p.addNoteRegion(piano, 0, 8 * BAR, Array.from({ length: 8 }, (_, b) => [60, 64, 67].map(pitch => ({ position: b * BAR, duration: BAR, pitch }))).flat())
    return p
}
const notesOf = (data: FakeProjectData, label: string) =>
    data.units.find(u => u.label === label)!.noteRegions.flatMap(r => r.notes.map(n => ({ start: r.position + n.position, duration: n.duration, pitch: n.pitch })))
        .sort((a, b) => a.start - b.start || a.pitch - b.pitch)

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

describe("transformNotes", () => {
    it("makes bars 5-8 of the bass less busy and leaves everything else alone", async () => {
        const before = structuredClone(project.data)
        const result = await transformNotes(studio, { track: "Bass", fromBar: 5, toBar: 8, op: "thin" })
        expect(result).toMatchObject({ op: "thin", amount: 0.5, before: { notes: 32, notesPerBar: 8 } })
        expect(result.after.notes).toBeLessThan(32)
        const bassBefore = notesOf(before, "Bass"), bassAfter = notesOf(project.data, "Bass")
        // bars 1-4 untouched
        expect(bassAfter.filter(n => n.start < 4 * BAR)).toEqual(bassBefore.filter(n => n.start < 4 * BAR))
        // every downbeat of bars 5-8 still there
        for (let b = 4; b < 8; b++) {expect(bassAfter.some(n => n.start === b * BAR)).toBe(true)}
        // the piano is untouched
        expect(notesOf(project.data, "Piano")).toEqual(notesOf(before, "Piano"))
        expect(project.applied).toBe(1)
        expect(fake.finishedTasks.at(-1)).toBe("VibeMIDI: thin Bass bars 5-8")
        expect(result.edit.kind).toBe("notes")
        expect(result.changes).toMatch(/^\d+ lengthened$/)
    })

    it("reverts to exactly the notes that were there", async () => {
        const before = structuredClone(project.data)
        const result = await transformNotes(studio, { track: "Bass", fromBar: 5, toBar: 8, op: "thin", amount: 1 })
        expect(notesOf(project.data, "Bass").filter(n => n.start >= 4 * BAR)).toHaveLength(4)
        await revertEdit(studio, result.edit)
        expect(notesOf(project.data, "Bass")).toEqual(notesOf(before, "Bass"))
    })

    it("changes notes in place for other operations", async () => {
        await transformNotes(studio, { track: "Piano", fromBar: 2, toBar: 2, op: "transpose", amount: 12 })
        const piano = notesOf(project.data, "Piano")
        expect(piano.filter(n => n.start === BAR).map(n => n.pitch)).toEqual([72, 76, 79])
        expect(piano.filter(n => n.start === 0).map(n => n.pitch)).toEqual([60, 64, 67])
    })

    it("refuses to edit a looping region", async () => {
        project.userEdit(data => {
            const region = data.units[0]!.noteRegions[0]!
            region.loopDuration = BAR
        })
        await expect(transformNotes(studio, { track: "Bass", fromBar: 5, toBar: 8, op: "thin" })).rejects.toThrow("looping region")
    })

    it("explains wrong tracks, empty bars, no-op amounts and impossible transpositions", async () => {
        await expect(transformNotes(studio, { track: "Drums", fromBar: 1, toBar: 2, op: "thin" })).rejects.toThrow('No track named "Drums"')
        project.userEdit(data => {data.duration = 12 * BAR})
        await expect(transformNotes(studio, { track: "Bass", fromBar: 10, toBar: 11, op: "thin" })).rejects.toThrow("no notes starting in bars 10-11")
        await expect(transformNotes(studio, { track: "Bass", fromBar: 1, toBar: 1, op: "thin", amount: 0 })).rejects.toThrow("Nothing to change")
        await expect(transformNotes(studio, { track: "Piano", fromBar: 1, toBar: 1, op: "transpose", amount: 70 })).rejects.toBeInstanceOf(EditError)
    })

    it("notices when openDAW silently drops the change", async () => {
        project.beforeOpen = () => project.userEdit(data => {data.bpm = 121})
        await expect(transformNotes(studio, { track: "Bass", fromBar: 5, toBar: 8, op: "thin" })).rejects.toBeInstanceOf(SilentFailureError)
        expect(notesOf(project.data, "Bass")).toHaveLength(64)
    })

    it("refuses to revert over the user's own change", async () => {
        const result = await transformNotes(studio, { track: "Bass", fromBar: 5, toBar: 5, op: "thin", amount: 1 })
        project.userEdit(data => {
            const region = data.units[0]!.noteRegions[0]!
            const held = region.notes.find(n => n.position === 4 * BAR)!
            held.pitch = 30
        })
        await expect(revertEdit(studio, result.edit)).rejects.toThrow("changed after VibeMIDI made them")
    })
})
