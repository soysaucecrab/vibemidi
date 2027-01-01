import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio, type Renderer } from "@vibemidi/studio-link/testing"
import { afterEach, describe, expect, it } from "vitest"
import { addTrack, measureRange, revertEdit, setMixer } from "../src/index.ts"

let server: StudioServer, fake: FakeStudio, studio: Studio, project: FakeProject

const connect = async (renderer?: Renderer) => {
    project = new FakeProject({ duration: 8 * 3840 }, renderer)
    project.addUnit("Lead")
    project.addUnit("Pad")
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

describe("measure", () => {
    it("measures a range of one track alone, without changing anything", async () => {
        const muted: string[][] = []
        await connect((data, rate) => {
            muted.push(data.units.filter(u => u.mute === true).map(u => u.label))
            return [Float32Array.from({ length: rate * 20 }, (_, i) => 0.5 * Math.sin(i / 10))]
        })
        const result = await measureRange(studio, { fromBar: 1, toBar: 2, track: "Lead" })
        expect(result.levels.rmsDb).toBeCloseTo(-9, 0)
        expect(muted).toEqual([["Pad"]])
        expect(project.data.units.every(u => u.mute !== true)).toBe(true)
        expect(project.applied).toBe(0)
    })
})

describe("set_mixer", () => {
    it("sets volume, pan and mute as one step and reverts them", async () => {
        await connect()
        const result = await setMixer(studio, { track: "Lead", volume: -6, panning: 0.5, mute: true })
        expect(result.after).toEqual({ volume: -6, panning: 0.5, mute: true })
        expect(project.data.units[0]).toMatchObject({ volume: -6, panning: 0.5, mute: true })
        await revertEdit(studio, result.edit)
        expect(project.data.units[0]).toMatchObject({ volume: 0, panning: 0, mute: false })
        await expect(setMixer(studio, { track: "Lead", volume: 20 })).rejects.toThrow("between -96 and 6")
        await expect(setMixer(studio, { track: "Drums", mute: true })).rejects.toThrow('No track named "Drums"')
    })

    it("refuses to revert over a change made since", async () => {
        await connect()
        const result = await setMixer(studio, { track: "Lead", volume: -6 })
        project.userEdit(data => {data.units[0]!.volume = -3})
        await expect(revertEdit(studio, result.edit)).rejects.toThrow("changed in the meantime")
    })
})

// SPEC 9 regression 4: making a bell louder buried the organ
describe("balance", () => {
    it("warns when a track made louder stands far above the others", async () => {
        const levels: Renderer = (data, rate) => {
            const out = new Float32Array(rate * 16)
            for (const unit of data.units.filter(u => u.mute !== true)) {
                const gain = 0.05 * 10 ** ((unit.volume ?? 0) / 20)
                for (let i = 0; i < out.length; i++) {out[i] = (out[i] ?? 0) + gain * Math.sin(2 * Math.PI * (unit.label === "Lead" ? 440 : 110) * i / rate)}
            }
            return [out]
        }
        await connect(levels)
        project.userEdit(data => {data.units[1]!.volume = -10})
        const result = await setMixer(studio, { track: "Lead", volume: 6 })
        expect(result.notes).toEqual([expect.stringMatching(/^Lead is now 16\.\d dB louder than the next loudest track \(Pad\): the other tracks may be buried\.$/)])
        expect((await setMixer(studio, { track: "Lead", volume: -12 })).notes).toEqual([])
    })
})

describe("add_track", () => {
    it("adds an instrument track and removes it again while it is empty", async () => {
        await connect()
        const result = await addTrack(studio, { name: "Organ", instrument: "organ-principal" })
        const organ = project.data.units.find(u => u.label === "Organ")!
        expect(organ).toMatchObject({ instrumentKey: "Vaporisateur", hasNoteTrack: true })
        expect(organ.effects.map(e => e.label)).toEqual(["VibeMIDI Hall"])
        await expect(addTrack(studio, { name: "Organ", instrument: "keys" })).rejects.toThrow("already exists")
        await revertEdit(studio, result.edit)
        expect(project.data.units.map(u => u.label)).toEqual(["Lead", "Pad"])
    })

    it("builds a recorded instrument from the studio's samples, an octave above the names", async () => {
        await connect()
        project.samples = ["RenOrgan_Full_Room_C2_rr1", "RenOrgan_Full_Room_E2_rr1", "RenOrgan_Full_Room_G#2_rr1", "Unrelated"]
            .map((name, i) => ({ uuid: `s${i}`, name, duration: 6, sample_rate: 44100 }))
        const result = await addTrack(studio, { name: "Real Organ", instrument: "organ-renaissance" })
        expect(result.zones).toBe(3)
        const organ = project.data.units.find(u => u.label === "Real Organ")!
        expect(organ.instrumentKey).toBe("Sampler")
        expect((organ.instrument as unknown as { zones: { sampleUuid: string; rootKey: number }[] }).zones.map(z => [z.sampleUuid, z.rootKey])).toEqual([["s0", 48], ["s1", 52], ["s2", 56]])
        await revertEdit(studio, result.edit)
        expect(project.data.units.some(u => u.label === "Real Organ")).toBe(false)
        project.samples = []
        await expect(addTrack(studio, { name: "Harp", instrument: "harp" })).rejects.toThrow("no samples")
    })

    it("keeps a track that has music on it now", async () => {
        await connect()
        const result = await addTrack(studio, { name: "Bass", instrument: "keys" })
        project.userEdit(data => {data.units.find(u => u.label === "Bass")!.noteRegions.push({ uuid: "x", position: 0, duration: 3840, loopDuration: 3840, loopOffset: 0, label: "", notes: [] })})
        await expect(revertEdit(studio, result.edit)).rejects.toThrow("has music on it now")
    })
})
