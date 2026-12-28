import { Studio, StudioServer, type FocusState } from "@vibemidi/studio-link"
import { EMPTY_CONTEXT, FakeProject, FakeStudio, type FakeStudioOptions } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { compareEdit, getFocus, getSong, resolveFocus, revertEdit, shapeSound } from "../src/index.ts"

const BAR = 3840
const base: FocusState = {
    bpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    selection: [],
    unresolved: 0,
    editingRegion: null,
    loop: { enabled: false, from: 0, to: 4 * BAR },
}

describe("resolveFocus", () => {
    it("prefers the selection and spans all of it", () => {
        const focus = resolveFocus({
            ...base,
            selection: [
                { kind: "note", uuid: "a", unit: "Lead", from: 4 * BAR + 960, to: 4 * BAR + 1920 },
                { kind: "region", uuid: "b", unit: "Bass", from: 6 * BAR, to: 8 * BAR },
            ],
            loop: { enabled: true, from: 0, to: BAR },
        })
        expect(focus).toMatchObject({ source: "selection", fromBar: 5, toBar: 8, tracks: ["Lead", "Bass"] })
    })

    it("uses the loop only when it is enabled", () => {
        expect(resolveFocus(base).source).toBe("none")
        const focus = resolveFocus({
            ...base,
            loop: { enabled: true, from: 8 * BAR, to: 12 * BAR },
            editingRegion: { kind: "region", uuid: "r", unit: "Pad", from: 0, to: BAR },
        })
        expect(focus).toMatchObject({ source: "loop", fromBar: 9, toBar: 12, tracks: [], trackHint: "Pad" })
    })

    it("falls back to the region open in the editor", () => {
        const focus = resolveFocus({ ...base, editingRegion: { kind: "region", uuid: "r", unit: "Pad", from: 2 * BAR, to: 3 * BAR } })
        expect(focus).toMatchObject({ source: "editing-region", fromBar: 3, toBar: 3, tracks: ["Pad"] })
    })

    it("counts a note inside one bar as that bar", () => {
        const focus = resolveFocus({ ...base, selection: [{ kind: "note", uuid: "n", unit: "Lead", from: 960, to: 1200 }] })
        expect(focus).toMatchObject({ fromBar: 1, toBar: 1 })
    })
})

describe("against a fake openDAW", () => {
    let server: StudioServer
    let fake: FakeStudio
    let studio: Studio
    let project: FakeProject

    const connect = async (options: Omit<FakeStudioOptions, "project">) => {
        const ready = server.waitForStudio({ timeoutMs: 2000 })
        fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { ...options, project })
        await ready
        studio = new Studio(server)
    }

    beforeEach(async () => {
        server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
        await server.start()
        project = new FakeProject()
    })

    afterEach(async () => {
        fake?.socket.terminate()
        await server.stop()
    })

    it("resolves selected notes to their track and bars, and closes the read task", async () => {
        const lead = project.addUnit("Lead")
        const region = project.addNoteRegion(lead, 4 * BAR, 4 * BAR, [
            { position: 0, duration: 480, pitch: 60 },
            { position: 3 * BAR, duration: 480, pitch: 64 },
        ])
        const [first, last] = region.notes
        await connect({
            context: {
                ...EMPTY_CONTEXT, project: "Fake",
                selection: [{ type: "NoteEventBox", uuid: first!.uuid }, { type: "NoteEventBox", uuid: last!.uuid }],
            },
        })
        expect(await getFocus(studio)).toMatchObject({ source: "selection", fromBar: 5, toBar: 8, tracks: ["Lead"] })
        expect(fake.task).toBeNull()
    })

    it("resolves a selected region and ignores a selected device", async () => {
        const pad = project.addUnit("Pad")
        const region = project.addNoteRegion(pad, 8 * BAR, 2 * BAR)
        await connect({
            context: {
                ...EMPTY_CONTEXT, project: "Fake",
                selection: [{ type: "NoteRegionBox", uuid: region.uuid }, { type: "AudioUnitBox", uuid: "not-a-region" }],
            },
        })
        expect(await getFocus(studio)).toMatchObject({ source: "selection", fromBar: 9, toBar: 10, tracks: ["Pad"], ignored: 1 })
    })

    it("summarises the song", async () => {
        const lead = project.addUnit("Lead")
        project.addNoteRegion(lead, 0, BAR)
        await connect({})
        const song = await getSong(studio)
        expect(song).toMatchObject({ bpm: 120, units: [{ label: "Lead", kind: "instrument", effects: [], noteRegions: 1 }] })
    })

    it("switches an edit off and on for comparison, then reverts it", async () => {
        project.addUnit("Lead")
        await connect({})
        const { edit } = await shapeSound(studio, { track: "Lead", fromBar: 5, toBar: 8, recipe: "muffle", measure: false })
        expect(await compareEdit(studio, edit, "before")).toMatchObject([{ label: "VibeMIDI Muffle", enabled: false }])
        expect(project.data.units[0]!.effects[0]!.enabled).toBe(false)
        expect(await compareEdit(studio, edit, "after")).toMatchObject([{ enabled: true }])
        await revertEdit(studio, edit)
        await expect(compareEdit(studio, edit, "after")).rejects.toThrow("A device of this edit is gone")
    })
})
