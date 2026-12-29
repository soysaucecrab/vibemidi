import { fromAutomation, PARAMETERS, Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio } from "@vibemidi/studio-link/testing"
import { afterEach, describe, expect, it } from "vitest"
import { revertEdit, setAutomation, writeNotes } from "../src/index.ts"

const BAR = 3840
let server: StudioServer, fake: FakeStudio, studio: Studio, project: FakeProject

const connect = async () => {
    project = new FakeProject({ duration: 16 * BAR })
    const lead = project.addUnit("Lead")
    lead.effects.push({ uuid: "rev-1", key: "Revamp", label: "EQ", enabled: true, props: {} })
    project.addNoteRegion(lead, 0, 4 * BAR, [{ position: 0, duration: 960, pitch: 60 }])
    project.addUnit("Bass").hasNoteTrack = true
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

describe("set_automation", () => {
    it("draws a volume fade over bars and reverts it", async () => {
        await connect()
        const result = await setAutomation(studio, { track: "Lead", target: "volume", fromBar: 9, toBar: 12, points: [{ bar: 9, beat: 1, value: 0 }, { bar: 12, beat: 4, value: -24 }] })
        const lane = project.data.units[0]!.valueTracks[0]!
        expect(lane).toMatchObject({ targetUuid: project.data.units[0]!.uuid, parameter: "volume" })
        expect(lane.regions[0]).toMatchObject({ position: 8 * BAR, duration: 4 * BAR, label: "VibeMIDI: automation" })
        const mapping = PARAMETERS.AudioUnit!.volume!.mapping
        expect(lane.regions[0]!.events.map(e => Math.round(fromAutomation(mapping, e.value)) + 0)).toEqual([0, -24])
        expect(project.applied).toBe(1)
        await revertEdit(studio, result.edit)
        expect(project.data.units[0]!.valueTracks).toEqual([])
    })

    it("automates a device parameter by the device's label, and explains bad requests", async () => {
        await connect()
        await setAutomation(studio, { track: "Lead", target: "EQ", parameter: "lowPass.frequency", fromBar: 1, toBar: 2, points: [{ bar: 1, beat: 1, value: 8000 }, { bar: 2, beat: 3, value: 500 }] })
        expect(project.data.units[0]!.valueTracks[0]).toMatchObject({ targetUuid: "rev-1", parameter: "lowPass.frequency" })
        await expect(setAutomation(studio, { track: "Lead", target: "EQ", fromBar: 1, toBar: 2, points: [{ bar: 1, beat: 1, value: 1 }] })).rejects.toThrow("Name the parameter")
        await expect(setAutomation(studio, { track: "Lead", target: "Comp", parameter: "x", fromBar: 1, toBar: 2, points: [{ bar: 1, beat: 1, value: 1 }] })).rejects.toThrow('no devices labelled "Comp"')
        await expect(setAutomation(studio, { track: "Lead", target: "volume", fromBar: 1, toBar: 2, points: [{ bar: 3, beat: 2, value: 0 }] })).rejects.toThrow("outside bars 1-2")
        await expect(setAutomation(studio, { track: "Lead", target: "volume", fromBar: 1, toBar: 2, points: [{ bar: 1, beat: 1, value: 40 }] })).rejects.toThrow("outside what volume can take")
    })
})

describe("write_notes", () => {
    it("adds notes inside an existing region, replaces them, and writes its own region elsewhere", async () => {
        await connect()
        const added = await writeNotes(studio, { track: "Lead", fromBar: 2, toBar: 2, mode: "add", notes: [{ bar: 2, beat: 1, pitch: "E4", beats: 1 }, { bar: 2, beat: 2.5, pitch: 67, beats: 0.5, velocity: 0.6 }] })
        expect(added.written).toBe(2)
        const leadNotes = () => project.data.units[0]!.noteRegions.flatMap(r => r.notes.map(n => [r.position + n.position, n.pitch]))
        expect(leadNotes()).toEqual([[0, 60], [BAR, 64], [BAR + 1440, 67]])
        const replaced = await writeNotes(studio, { track: "Lead", fromBar: 2, toBar: 2, mode: "replace", notes: [{ bar: 2, beat: 1, pitch: "C5", beats: 4 }] })
        expect(leadNotes()).toEqual([[0, 60], [BAR, 72]])
        await revertEdit(studio, replaced.edit)
        expect(leadNotes()).toEqual([[0, 60], [BAR, 64], [BAR + 1440, 67]])
        // no region on Bass: a region of VibeMIDI's own
        await writeNotes(studio, { track: "Bass", fromBar: 1, toBar: 1, mode: "add", notes: [{ bar: 1, beat: 1, pitch: "C2", beats: 2 }] })
        expect(project.data.units[1]!.noteRegions).toMatchObject([{ position: 0, duration: BAR, label: "VibeMIDI: notes" }])
        await expect(writeNotes(studio, { track: "Lead", fromBar: 3, toBar: 3, mode: "add", notes: [{ bar: 3, beat: 1, pitch: "H4", beats: 1 }, { bar: 5, beat: 1, pitch: "C4", beats: 1 }] }))
            .rejects.toThrow(/Not written:[\s\S]*note 1: Cannot read pitch[\s\S]*note 2: bar 5 beat 1 is outside bars 3-3/)
    })
})
