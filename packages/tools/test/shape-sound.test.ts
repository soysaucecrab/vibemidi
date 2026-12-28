import { findEntry, type LowpassSweep } from "@vibemidi/music-core"
import { Studio, StudioServer, UserCancelledError, type LaneState } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio, type FakeProjectData, type Renderer } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
    EditError,
    measurementNotes,
    planMeasure,
    planSweep,
    revampFrequency,
    revampHz,
    revertEdit,
    shapeSound,
    SilentFailureError,
} from "../src/index.ts"

const MUFFLE = findEntry("muffle")!.recipe as LowpassSweep
const BAR = 3840
const OPEN = 1

const state = (regions: LaneState["track"] extends infer T ? T extends { regions: infer R } ? R : never : never = []): LaneState => ({
    bpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    duration: BAR * 32,
    tempoChanges: false,
    unitCount: 1,
    labels: ["Lead"],
    unit: { uuid: "u", kind: "instrument" },
    effectCount: regions.length > 0 ? 1 : 0,
    effect: regions.length > 0 ? { uuid: "e", key: "Revamp", label: "VibeMIDI Muffle", enabled: true } : null,
    track: regions.length > 0 ? { uuid: "t", regions } : null,
})

describe("revamp mapping", () => {
    it("matches SPEC 3.3-8", () => {
        expect(revampFrequency(20000)).toBeCloseTo(1)
        expect(revampFrequency(700)).toBeCloseTo(0.515, 3)
        expect(revampHz(revampFrequency(733))).toBeCloseTo(733)
    })
})

describe("planSweep", () => {
    const request = { fromBar: 5, toBar: 8, amount: 0.7, label: "VibeMIDI muffle" }

    it("plans one region with ramps that rest open at both ends", () => {
        const plan = planSweep(state(), MUFFLE, request)
        expect(plan.range).toEqual({ from: 4 * BAR, to: 8 * BAR })
        expect(plan.remove).toEqual([])
        expect(plan.add).toHaveLength(1)
        const [region] = plan.add
        expect(region!.position).toBe(4 * BAR - 960)
        expect(region!.duration).toBe(4 * BAR + 2 * 960)
        expect(region!.events.map(e => e.position)).toEqual([0, 960, 960 + 4 * BAR, 2 * 960 + 4 * BAR])
        expect(region!.events[0]!.value).toBe(OPEN)
        expect(region!.events.at(-1)!.value).toBe(OPEN)
        expect(revampHz(region!.events[1]!.value)).toBeCloseTo(plan.cutoffHz)
        expect(plan.changed).toEqual({ from: 4 * BAR - 960, to: 8 * BAR + 960 })
    })

    it("replaces its own region when asked again", () => {
        const first = planSweep(state(), MUFFLE, request)
        const existing = first.add.map((r, i) => ({ ...r, uuid: `r${i}`, loopDuration: r.duration, loopOffset: 0, mute: false }))
        const second = planSweep(state(existing), MUFFLE, { ...request, amount: 1 })
        expect(second.remove.map(r => r.uuid)).toEqual(["r0"])
        expect(second.add).toHaveLength(1)
        expect(revampHz(second.add[0]!.events[1]!.value)).toBeCloseTo(400)
    })

    it("joins an overlapping earlier region into one", () => {
        const first = planSweep(state(), MUFFLE, request)
        const existing = first.add.map((r, i) => ({ ...r, uuid: `r${i}`, loopDuration: r.duration, loopOffset: 0, mute: false }))
        const second = planSweep(state(existing), MUFFLE, { ...request, fromBar: 7, toBar: 10 })
        expect(second.remove).toHaveLength(1)
        expect(second.add).toHaveLength(1)
        expect(second.add[0]!.position).toBe(4 * BAR - 960)
        expect(second.add[0]!.position + second.add[0]!.duration).toBe(10 * BAR + 960)
    })

    it("leaves a far region alone", () => {
        const far = planSweep(state(), MUFFLE, { ...request, fromBar: 20, toBar: 21 })
        const existing = far.add.map((r, i) => ({ ...r, uuid: `r${i}`, loopDuration: r.duration, loopOffset: 0, mute: false }))
        const plan = planSweep(state(existing), MUFFLE, request)
        expect(plan.remove).toEqual([])
    })

    it("starts at the song start without a ramp", () => {
        const plan = planSweep(state(), MUFFLE, { ...request, fromBar: 1, toBar: 2 })
        expect(plan.add[0]!.position).toBe(0)
        expect(plan.add[0]!.events[0]!.value).toBeLessThan(OPEN)
    })

    it("refuses bars past the song end and looping regions", () => {
        expect(() => planSweep(state(), MUFFLE, { ...request, toBar: 40 })).toThrow("past the end")
        const looping = [{ uuid: "x", position: 4 * BAR, duration: BAR * 2, loopDuration: BAR, loopOffset: 0, mute: false, label: "", events: [] }]
        expect(() => planSweep(state(looping), MUFFLE, request)).toThrow("loops")
    })
})

describe("planMeasure", () => {
    it("guards two bars before and two bars after, a bar after the change ends", () => {
        const plan = planSweep(state(), MUFFLE, { fromBar: 5, toBar: 8, amount: 0.7, label: "m" })
        const measure = planMeasure(state(), plan)!
        expect(measure.segments.map(s => [s.name, s.guard])).toEqual([["before", true], ["inside", false], ["after", true]])
        expect(measure.segments[0]).toMatchObject({ from: (2 * BAR - 960) / 1920, to: (4 * BAR - 960) / 1920 })
        expect(measure.segments[2]!.from).toBe((9 * BAR + 960) / 1920)
        expect(measure.renderUntil).toBe(11 * BAR + 960)
    })

    it("skips the before segment at the song start and gives up on tempo changes", () => {
        const plan = planSweep(state(), MUFFLE, { fromBar: 1, toBar: 2, amount: 0.7, label: "m" })
        expect(planMeasure(state(), plan)!.segments.map(s => s.name)).toEqual(["inside", "after"])
        expect(planMeasure({ ...state(), tempoChanges: true }, plan)).toBeNull()
    })
})

describe("measurementNotes", () => {
    const levels = (bandsDb: number[] | null) => ({ seconds: 1, rmsDb: null, peakDb: null, bandsDb })
    const segment = (name: string, guard: boolean, bands: number[] | null) =>
        ({ name, from: 0, to: 1, guard, before: levels(bands), after: levels(bands) })

    it("flags silent segments and keeps quiet about audible ones", () => {
        expect(measurementNotes([
            segment("before", true, [-120, -130, -140, -150]),
            segment("inside", false, null),
            segment("after", true, [-30, -120, -140, -150]),
        ], -80)).toEqual([
            'Could not check "before": the song is silent there.',
            "The requested range is silent, so the change cannot be heard or measured there.",
        ])
    })
})

describe("shapeSound against a fake openDAW", () => {
    let server: StudioServer
    let fake: FakeStudio
    let studio: Studio
    let project: FakeProject

    const connect = async (p: FakeProject) => {
        project = p
        const ready = server.waitForStudio({ timeoutMs: 2000 })
        fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
        await ready
        studio = new Studio(server)
    }
    const song = (renderer?: Renderer) => {
        const p = new FakeProject({}, renderer)
        p.addUnit("Lead")
        p.addUnit("Pad")
        return p
    }
    const lead = () => project.data.units.find(u => u.label === "Lead")!
    const muffle = { track: "Lead", fromBar: 5, toBar: 8, recipe: "muffle", measure: false } as const

    beforeEach(async () => {
        server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
        await server.start()
    })

    afterEach(async () => {
        fake?.socket.terminate()
        await server.stop()
    })

    it("draws the curve on bars 5-8 only, as one undo step, and returns an inverse", async () => {
        await connect(song())
        const result = await shapeSound(studio, muffle)
        expect(lead().effects.map(e => e.label)).toEqual(["VibeMIDI Muffle"])
        expect(lead().valueTracks[0]!.regions).toHaveLength(1)
        expect(project.data.units.find(u => u.label === "Pad")!.effects).toEqual([])
        expect(result.cutoffHz).toBeGreaterThan(600)
        expect(result.cutoffHz).toBeLessThan(850)
        expect(result.edit.inverse[0]).toMatchObject({ op: "lane.revert", params: { removeTrackIfEmpty: true } })
        expect(fake.finishedTasks.at(-1)).toBe("VibeMIDI: muffle Lead bars 5-8")
        expect(fake.task).toBeNull()
        expect(project.applied).toBe(1)
    })

    it("rewrites instead of stacking when run twice", async () => {
        await connect(song())
        await shapeSound(studio, muffle)
        await shapeSound(studio, { ...muffle, amount: 1 })
        expect(lead().effects).toHaveLength(1)
        expect(lead().valueTracks).toHaveLength(1)
        expect(lead().valueTracks[0]!.regions).toHaveLength(1)
        expect(revampHz(lead().valueTracks[0]!.regions[0]!.events[1]!.value)).toBeCloseTo(400, 0)
    })

    it("reverts to exactly what was there", async () => {
        await connect(song())
        const first = await shapeSound(studio, muffle)
        const before = structuredClone(project.data)
        const second = await shapeSound(studio, { ...muffle, fromBar: 7, toBar: 10 })
        expect(lead().valueTracks[0]!.regions).toHaveLength(1)
        await revertEdit(studio, second.edit)
        const regionsOf = (data: FakeProjectData) => data.units[0]!.valueTracks[0]!.regions
            .map(r => ({ position: r.position, duration: r.duration, events: r.events }))
        expect(regionsOf(project.data)).toEqual(regionsOf(before))
        await revertEdit(studio, first.edit)
        expect(lead().effects).toEqual([])
        expect(lead().valueTracks).toEqual([])
    })

    it("refuses to revert over the user's own change", async () => {
        await connect(song())
        const result = await shapeSound(studio, muffle)
        project.userEdit(data => {data.units[0]!.valueTracks[0]!.regions[0]!.events[1]!.value = 0.2})
        await expect(revertEdit(studio, result.edit)).rejects.toThrow("changed after VibeMIDI made it")
    })

    it("notices when openDAW silently drops the change", async () => {
        await connect(song())
        project.duringMixdown = () => project.userEdit(data => {data.bpm = 121})
        await expect(shapeSound(studio, { ...muffle, measure: true })).rejects.toBeInstanceOf(SilentFailureError)
        expect(lead().effects).toEqual([])
        expect(fake.task).toBeNull()
    })

    it("says it could not check anything when the song is silent", async () => {
        await connect(song())
        const result = await shapeSound(studio, { ...muffle, measure: true })
        expect(result.notes).toContain('Could not check "before": the song is silent there.')
        expect(result.notes).toContain("The requested range is silent, so the change cannot be heard or measured there.")
    })

    it("does not apply when the sound outside the range changes", async () => {
        const loud: Renderer = (data, rate) => {
            const n = Math.ceil(data.duration / 960 * 0.5 * rate)
            const gain = data.units.some(u => u.effects.length > 0) ? 0.5 : 1
            const out = new Float32Array(n)
            for (let i = 0; i < n; i++) {out[i] = gain * 0.3 * Math.sin(2 * Math.PI * 220 * i / rate)}
            return [out]
        }
        await connect(song(loud))
        await expect(shapeSound(studio, { ...muffle, measure: true })).rejects.toThrow("outside the range would change")
        expect(project.applied).toBe(0)
    })

    it("names the tracks when the label is wrong, and refuses a shared label", async () => {
        await connect(song())
        await expect(shapeSound(studio, { ...muffle, track: "Lede" })).rejects.toThrow('No track named "Lede". Tracks: Lead, Pad')
        project.userEdit(data => {data.units[1]!.label = "Lead"})
        await expect(shapeSound(studio, muffle)).rejects.toThrow("2 tracks are named")
    })

    it("rejects unknown recipes and bad bars", async () => {
        await connect(song())
        await expect(shapeSound(studio, { ...muffle, recipe: "sparkle" })).rejects.toBeInstanceOf(EditError)
        await expect(shapeSound(studio, { ...muffle, fromBar: 0 })).rejects.toBeInstanceOf(EditError)
        await expect(shapeSound(studio, { ...muffle, toBar: 99 })).rejects.toThrow("past the end")
    })

    it("reports a cancel that arrives after the change landed", async () => {
        await connect(song())
        project.duringMixdown = () => fake.cancel()
        const error = await shapeSound(studio, { ...muffle, measure: true }).catch(e => e)
        expect(error).toBeInstanceOf(UserCancelledError)
        expect(String(error.message)).toContain("One undo in openDAW removes it")
        expect(project.applied).toBe(1)
    })
})
