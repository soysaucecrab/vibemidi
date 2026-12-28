import { describe, expect, it } from "vitest"
import { readNotesScript, type ReadNotesParams, type ReadNotesResult } from "../src/index.ts"
import { FakeProject, runFakeScript } from "../src/testing/index.ts"

const Q = 960
const BAR = 4 * Q

const read = async (project: FakeProject, params: Partial<ReadNotesParams> = {}): Promise<ReadNotesResult> => {
    const result = await runFakeScript(project, readNotesScript({ units: null, from: 0, to: null, limit: 1000, ...params }).code)
    if (result.isError) {throw new Error(result.text)}
    return JSON.parse(result.text) as ReadNotesResult
}

describe("readNotesScript", () => {
    it("returns notes in song positions with their region", async () => {
        const project = new FakeProject()
        const lead = project.addUnit("Lead")
        lead.instrumentKey = "Vaporisateur"
        const region = project.addNoteRegion(lead, 2 * BAR, BAR, [{ position: 0, duration: Q, pitch: 60 }, { position: Q, duration: Q, pitch: 64, velocity: 0.5 }])
        const result = await read(project)
        expect(result.units).toHaveLength(1)
        expect(result.units[0]).toMatchObject({ label: "Lead", instrument: "Vaporisateur", truncated: false })
        expect(result.units[0]!.notes).toEqual([
            { start: 2 * BAR, duration: Q, pitch: 60, velocity: 0.8, region: region.uuid },
            { start: 2 * BAR + Q, duration: Q, pitch: 64, velocity: 0.5, region: region.uuid },
        ])
    })

    it("unrolls looping regions, honouring the loop offset, and cuts notes at the cycle end", async () => {
        const project = new FakeProject()
        const lead = project.addUnit("Lead")
        // one-bar loop played for three bars, starting half a bar into the loop
        project.addNoteRegion(lead, 0, 3 * BAR, [
            { position: 0, duration: Q, pitch: 60 },
            { position: 3 * Q, duration: 2 * Q, pitch: 67 },
        ], { loopDuration: BAR, loopOffset: 2 * Q })
        const notes = (await read(project)).units[0]!.notes.map(n => [n.start / Q, n.duration / Q, n.pitch])
        expect(notes).toEqual([
            [1, 1, 67], [2, 1, 60], [5, 1, 67], [6, 1, 60], [9, 1, 67], [10, 1, 60],
        ])
    })

    it("clips to the requested span", async () => {
        const project = new FakeProject()
        const lead = project.addUnit("Lead")
        project.addNoteRegion(lead, 0, 4 * BAR, Array.from({ length: 16 }, (_, i) => ({ position: i * Q, duration: Q, pitch: 60 + i })))
        const result = await read(project, { from: BAR, to: 2 * BAR })
        expect(result.units[0]!.notes.map(n => n.pitch)).toEqual([64, 65, 66, 67])
    })

    it("reports missing and shared labels and skips them", async () => {
        const project = new FakeProject()
        project.addNoteRegion(project.addUnit("Lead"), 0, BAR)
        project.addUnit("Pad")
        project.addUnit("Pad")
        const result = await read(project, { units: ["Lead", "Bass", "Pad"] })
        expect(result.missing).toEqual(["Bass"])
        expect(result.ambiguous).toEqual(["Pad"])
        expect(result.units.map(u => u.label)).toEqual(["Lead"])
    })

    it("stops at the limit and says so", async () => {
        const project = new FakeProject()
        project.addNoteRegion(project.addUnit("Lead"), 0, 4 * BAR, Array.from({ length: 16 }, (_, i) => ({ position: i * Q, duration: Q, pitch: 60 })))
        const unit = (await read(project, { limit: 5 })).units[0]!
        expect(unit.notes).toHaveLength(5)
        expect(unit.truncated).toBe(true)
    })

    it("reads every unit that has notes when no labels are given", async () => {
        const project = new FakeProject()
        project.addNoteRegion(project.addUnit("Lead"), 0, BAR, [{ position: 0, duration: Q, pitch: 72 }])
        project.addNoteRegion(project.addUnit("Bass"), 0, BAR, [{ position: 0, duration: Q, pitch: 36 }])
        project.addUnit("Output", "output")
        expect((await read(project)).units.map(u => u.label)).toEqual(["Lead", "Bass"])
    })
})
