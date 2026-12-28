import { describe, expect, it } from "vitest"
import {
    applyNoteChangesScript,
    readRegionEventsScript,
    readTrackEventsScript,
    type ApplyNotesResult,
    type EventSnapshot,
    type TrackEvents,
} from "../src/index.ts"
import { FakeProject, runFakeScript } from "../src/testing/index.ts"
import type { StudioScript } from "../src/scripts.ts"

const Q = 960
const run = async <T>(project: FakeProject, script: StudioScript): Promise<T> => {
    const result = await runFakeScript(project, script.code)
    if (result.isError) {throw new Error(result.text)}
    return JSON.parse(result.text) as T
}

const setup = () => {
    const project = new FakeProject()
    const bass = project.addUnit("Bass")
    bass.instrumentKey = "Vaporisateur"
    const region = project.addNoteRegion(bass, 3840, 3840, [0, 1, 2, 3].map(i => ({ position: i * Q, duration: Q, pitch: 40 + i, velocity: 0.7 })))
    return { project, region }
}

describe("readTrackEventsScript", () => {
    it("lists regions and their notes in region positions", async () => {
        const { project, region } = setup()
        const state = await run<TrackEvents>(project, readTrackEventsScript("Bass"))
        expect(state).toMatchObject({ unitCount: 1, unit: { instrument: "Vaporisateur" } })
        expect(state.regions).toHaveLength(1)
        expect(state.regions[0]).toMatchObject({ uuid: region.uuid, position: 3840, loopDuration: 3840 })
        expect(state.regions[0]!.events.map(e => [e.position, e.pitch, e.cents, e.playCount])).toEqual([[0, 40, 0, 1], [960, 41, 0, 1], [1920, 42, 0, 1], [2880, 43, 0, 1]])
    })

    it("names the tracks when the label is wrong", async () => {
        const { project } = setup()
        const state = await run<TrackEvents>(project, readTrackEventsScript("Piano"))
        expect(state).toMatchObject({ unitCount: 0, unit: null, labels: ["Bass"] })
    })
})

describe("applyNoteChangesScript", () => {
    it("deletes and adds notes, returns uuids, and applies once", async () => {
        const { project, region } = setup()
        const state = await run<TrackEvents>(project, readTrackEventsScript("Bass"))
        const [first, second] = state.regions[0]!.events
        const result = await run<ApplyNotesResult>(project, applyNoteChangesScript([{
            regionUuid: region.uuid,
            remove: [first!, second!],
            add: [{ position: 0, duration: 2 * Q, pitch: 40, velocity: 0.7, cents: 0, playCount: 1 }],
        }]))
        expect(result).toMatchObject({ applied: true, removed: [[first!.uuid, second!.uuid]] })
        expect(project.applied).toBe(1)
        const after = await run<{ regions: EventSnapshot[][] }>(project, readRegionEventsScript([region.uuid]))
        expect(after.regions[0]!.map(e => [e.position, e.duration, e.pitch])).toEqual([[0, 1920, 40], [1920, 960, 42], [2880, 960, 43]])
    })

    it("refuses when a note changed since it was read", async () => {
        const { project, region } = setup()
        const state = await run<TrackEvents>(project, readTrackEventsScript("Bass"))
        project.userEdit(data => {data.units[0]!.noteRegions[0]!.notes[0]!.pitch = 45})
        const result = await run<ApplyNotesResult>(project, applyNoteChangesScript([{ regionUuid: region.uuid, remove: [state.regions[0]!.events[0]!], add: [] }]))
        expect(result).toEqual({ applied: false, reason: "changed", uuid: state.regions[0]!.events[0]!.uuid })
        expect(project.applied).toBe(0)
    })

    it("refuses a region that is gone", async () => {
        const { project } = setup()
        expect(await run<ApplyNotesResult>(project, applyNoteChangesScript([{ regionUuid: "nope", remove: [], add: [] }])))
            .toEqual({ applied: false, reason: "region-missing", uuid: "nope" })
    })

    it("finds a note again by content when it came back under a new uuid", async () => {
        const { project, region } = setup()
        const state = await run<TrackEvents>(project, readTrackEventsScript("Bass"))
        const note = state.regions[0]!.events[3]!
        project.userEdit(data => {data.units[0]!.noteRegions[0]!.notes[3]!.uuid = "renewed"})
        const result = await run<ApplyNotesResult>(project, applyNoteChangesScript([{ regionUuid: region.uuid, remove: [note], add: [] }]))
        expect(result).toMatchObject({ applied: true, removed: [["renewed"]] })
    })

    it("reads a missing region back as null", async () => {
        const { project } = setup()
        expect(await run<{ regions: unknown[] }>(project, readRegionEventsScript(["nope"]))).toEqual({ regions: [null] })
    })
})
