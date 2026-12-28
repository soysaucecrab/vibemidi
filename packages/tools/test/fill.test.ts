import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio, type FakeUnitData } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { fillBars, revertEdit } from "../src/index.ts"

const BAR = 3840, E = 480
const ROOTS: Record<string, number> = { Am: 45, F: 41, C: 48, G: 43, Dm: 50, E: 40 }
const TRIADS: Record<string, number[]> = { Am: [57, 60, 64], F: [57, 60, 65], C: [55, 60, 64], G: [55, 59, 62], Dm: [57, 62, 65], E: [56, 59, 64] }
const CHORDS = ["Am", "F", "C", "G", "Dm", "F", "C", "E"]

let server: StudioServer, fake: FakeStudio, studio: Studio, project: FakeProject

const bassNotes = (bars: number[], offset = 0) => bars.flatMap(bar =>
    Array.from({ length: 8 }, (_, i) => ({ position: (bar - offset) * BAR + i * E, duration: E - 40, pitch: ROOTS[CHORDS[bar]!]! + (i === 7 ? 7 : 0) })))

const setup = (bass: (p: FakeProject, unit: FakeUnitData) => void) => {
    project = new FakeProject({ duration: 8 * BAR })
    const unit = project.addUnit("Bass")
    bass(project, unit)
    const piano = project.addUnit("Piano")
    project.addNoteRegion(piano, 0, 8 * BAR, CHORDS.flatMap((c, bar) => TRIADS[c]!.map(pitch => ({ position: bar * BAR, duration: BAR, pitch }))))
}

const connect = async () => {
    server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
    await server.start()
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
    await ready
    studio = new Studio(server)
}

const bassIn = (bar: number) => project.data.units[0]!.noteRegions.flatMap(r => r.notes.map(n => ({ start: r.position + n.position, pitch: n.pitch })))
    .filter(n => n.start >= (bar - 1) * BAR && n.start < bar * BAR).sort((a, b) => a.start - b.start)

beforeEach(() => {fake = undefined as unknown as FakeStudio})
afterEach(async () => {
    fake?.socket.terminate()
    await server?.stop()
})

describe("fillBars", () => {
    it("fills an empty bar inside a region, swaps candidates and reverts", async () => {
        setup((p, unit) => p.addNoteRegion(unit, 0, 8 * BAR, bassNotes([0, 1, 2, 3, 5, 6, 7])))
        await connect()
        const first = await fillBars(studio, { track: "Bass", fromBar: 5, toBar: 5 })
        expect(first).toMatchObject({ written: 1, harmonySource: "other tracks", harmony: "Dm/A" }) // the piano voices Dm over A
        expect(first.candidates.map(c => [c.candidate, c.strategy, c.errors])).toEqual([[1, "continue", 0], [2, "mirror", 0], [3, "new-line", 0]])
        expect(bassIn(5).map(n => n.pitch % 12)).toEqual([2, 2, 2, 2, 2, 2, 2, 9])
        await revertEdit(studio, first.edit)
        expect(bassIn(5)).toEqual([])
        const third = await fillBars(studio, { track: "Bass", fromBar: 5, toBar: 5, candidate: 3 })
        expect(third.written).toBe(3)
        expect(bassIn(5)).toHaveLength(8)
        expect(project.data.units[0]!.noteRegions).toHaveLength(1)
        // bars outside the fill are untouched
        expect(bassIn(4).map(n => n.pitch)).toEqual([43, 43, 43, 43, 43, 43, 43, 50])
    })

    it("writes its own region where there is none, and replaces it with another candidate", async () => {
        setup((p, unit) => {
            p.addNoteRegion(unit, 0, 4 * BAR, bassNotes([0, 1, 2, 3]))
            p.addNoteRegion(unit, 5 * BAR, 3 * BAR, bassNotes([5, 6, 7], 5))
        })
        await connect()
        const first = await fillBars(studio, { track: "Bass", fromBar: 5, toBar: 5 })
        const regions = () => project.data.units[0]!.noteRegions.map(r => [r.position / BAR, r.label])
        expect(regions()).toContainEqual([4, "VibeMIDI: fill"])
        const second = await fillBars(studio, { track: "Bass", fromBar: 5, toBar: 5, candidate: 2 })
        expect(regions().filter(([, label]) => label === "VibeMIDI: fill")).toHaveLength(1)
        await revertEdit(studio, second.edit)
        await revertEdit(studio, first.edit)
        expect(regions().filter(([, label]) => label === "VibeMIDI: fill")).toHaveLength(0)
    })

    it("refuses bars only partly inside a region, and tracks with nothing nearby", async () => {
        setup((p, unit) => p.addNoteRegion(unit, 0, 4.5 * BAR, bassNotes([0, 1, 2, 3])))
        await connect()
        await expect(fillBars(studio, { track: "Bass", fromBar: 5, toBar: 5 })).rejects.toThrow("only partly inside a region")
        await expect(fillBars(studio, { track: "Piano", fromBar: 12, toBar: 12 })).rejects.toThrow()
        await expect(fillBars(studio, { track: "Drums", fromBar: 1, toBar: 1 })).rejects.toThrow('No track named "Drums"')
    })
})
