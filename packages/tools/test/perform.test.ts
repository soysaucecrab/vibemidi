import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio } from "@vibemidi/studio-link/testing"
import { afterEach, describe, expect, it } from "vitest"
import { perform, revertEdit, writeNotes } from "../src/index.ts"

let server: StudioServer, fake: FakeStudio, studio: Studio, project: FakeProject

const connect = async () => {
    project = new FakeProject({ duration: 8 * 3840 })
    project.addUnit("Violin").hasNoteTrack = true
    server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
    await server.start()
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
    await ready
    studio = new Studio(server)
}

afterEach(async () => {
    fake?.socket.terminate()
    await server?.stop()
})

const LINE: [number, number, number][] = [[0, 1, 62], [1, 1, 64], [2, 1, 65], [3, 1, 69], [4, 1, 67], [5, 1, 65], [6, 4, 64]]

describe("perform", () => {
    it("shapes the line, draws swells on the volume, and reverts both", async () => {
        await connect()
        const written = await writeNotes(studio, {
            track: "Violin", fromBar: 1, toBar: 3, mode: "add",
            notes: LINE.map(([beat, beats, pitch]) => ({ bar: Math.floor(beat / 4) + 1, beat: (beat % 4) + 1, pitch, beats, velocity: 0.6 })),
        })
        expect(written.written).toBe(7)
        const violin = () => project.data.units.find(u => u.label === "Violin")!
        const before = JSON.stringify(violin().noteRegions.map(r => r.notes.map(n => [n.position, n.duration, n.pitch, n.velocity])))
        const result = await perform(studio, { track: "Violin", fromBar: 1, toBar: 3 })
        expect(result.phrases).toBe(1)
        expect(result.swells).toBe(1)
        expect(result.joined).toBe(6)
        expect(result.swellsSkipped).toBeUndefined()
        expect(violin().noteRegions.flatMap(r => r.notes).some(n => n.velocity !== 0.6)).toBe(true)
        expect(violin().valueTracks.length).toBe(1)
        await revertEdit(studio, result.edit)
        expect(JSON.stringify(violin().noteRegions.map(r => r.notes.map(n => [n.position, n.duration, n.pitch, n.velocity])))).toBe(before)
        expect(violin().valueTracks.every(t => (t as unknown as { regions: unknown[] }).regions.length === 0)).toBe(true)
    })
})
