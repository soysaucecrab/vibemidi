import { describe, expect, it } from "vitest"
import {
    applyLaneScript,
    readLaneScript,
    readRegionsScript,
    revertLaneScript,
    type ApplyLaneParams,
    type ApplyLaneResult,
    type LaneState,
    type MeasurePlan,
    type ReadRegionsResult,
    type RegionSpec,
    type RevertLaneResult,
} from "../src/index.ts"
import { FakeProject, runFakeScript, type FakeProjectData, type Renderer } from "../src/testing/index.ts"
import type { StudioScript } from "../src/scripts.ts"

const run = async <T>(project: FakeProject, script: StudioScript): Promise<T> => {
    const result = await runFakeScript(project, script.code)
    if (result.isError) {throw new Error(result.text)}
    return JSON.parse(result.text) as T
}

const LANE = { unitLabel: "Lead", effectKey: "Revamp", effectLabel: "VibeMIDI Muffle", parameter: "lowPass.frequency" }

const REGION: RegionSpec = {
    position: 14400,
    duration: 17280,
    label: "muffle",
    events: [
        { position: 0, value: 1 },
        { position: 960, value: 0.4 },
        { position: 16320, value: 0.4 },
        { position: 17280, value: 1 },
    ],
}

const freshApply = (unitUuid: string, measure: MeasurePlan | null = null): ApplyLaneParams => ({
    unitUuid,
    effect: { uuid: null, key: "Revamp", props: { label: "VibeMIDI Muffle", lowPass: { enabled: true, frequency: 20000, order: 1 } } },
    parameter: "lowPass.frequency",
    trackUuid: null,
    remove: [],
    add: [REGION],
    measure,
})

const song = () => {
    const project = new FakeProject()
    const lead = project.addUnit("Lead")
    return { project, lead }
}

describe("readLaneScript", () => {
    it("reports the song and an absent lane", async () => {
        const { project, lead } = song()
        const state = await run<LaneState>(project, readLaneScript(LANE))
        expect(state).toMatchObject({
            bpm: 120, timeSignature: { numerator: 4, denominator: 4 }, tempoChanges: false,
            unitCount: 1, unit: { uuid: lead.uuid }, effectCount: 0, effect: null, track: null,
        })
    })

    it("does not pick a unit when the label is missing or shared", async () => {
        const { project } = song()
        project.addUnit("Lead")
        project.addUnit("Bass")
        const state = await run<LaneState>(project, readLaneScript(LANE))
        expect(state.unitCount).toBe(2)
        expect(state.unit).toBeNull()
        expect(state.labels).toEqual(["Lead", "Lead", "Bass"])
        expect((await run<LaneState>(project, readLaneScript({ ...LANE, unitLabel: "Pad" }))).unitCount).toBe(0)
    })

    it("flags tempo changes", async () => {
        const project = new FakeProject({ tempoEvents: 2 })
        project.addUnit("Lead")
        expect((await run<LaneState>(project, readLaneScript(LANE))).tempoChanges).toBe(true)
    })
})

describe("applyLaneScript", () => {
    it("creates the effect, the lane and the region, and applies once", async () => {
        const { project, lead } = song()
        const result = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid)))
        expect(result).toMatchObject({ applied: true, effect: { created: true }, track: { created: true } })
        expect(project.applied).toBe(1)
        const state = await run<LaneState>(project, readLaneScript(LANE))
        expect(state.effect?.label).toBe("VibeMIDI Muffle")
        expect(state.track?.regions).toHaveLength(1)
        expect(state.track?.regions[0]).toMatchObject({ position: 14400, duration: 17280, loopDuration: 17280 })
        // openDAW stores values as float32
        expect(state.track?.regions[0]?.events[1]?.value).toBeCloseTo(0.4, 6)
    })

    it("replaces its own region on a second run, matching float32 values", async () => {
        const { project, lead } = song()
        await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid)))
        const state = await run<LaneState>(project, readLaneScript(LANE))
        const second = await run<ApplyLaneResult>(project, applyLaneScript({
            ...freshApply(lead.uuid),
            effect: { uuid: state.effect!.uuid, key: "Revamp", props: {} },
            trackUuid: state.track!.uuid,
            remove: state.track!.regions,
            add: [{ ...REGION, events: REGION.events.map(e => ({ ...e, value: e.value === 1 ? 1 : 0.3 })) }],
        }))
        expect(second).toMatchObject({ applied: true, effect: { created: false }, track: { created: false } })
        const after = await run<LaneState>(project, readLaneScript(LANE))
        expect(after.track?.regions).toHaveLength(1)
        expect(after.track?.regions[0]?.events[1]?.value).toBeCloseTo(0.3, 6)
        expect(project.data.units[0]?.effects).toHaveLength(1)
    })

    it("refuses when a region changed since it was read", async () => {
        const { project, lead } = song()
        await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid)))
        const state = await run<LaneState>(project, readLaneScript(LANE))
        project.userEdit(data => {data.units[0]!.valueTracks[0]!.regions[0]!.events[1]!.value = 0.9})
        const result = await run<ApplyLaneResult>(project, applyLaneScript({
            ...freshApply(lead.uuid),
            effect: { uuid: state.effect!.uuid, key: "Revamp", props: {} },
            trackUuid: state.track!.uuid,
            remove: state.track!.regions,
        }))
        expect(result).toEqual({ applied: false, reason: "changed", uuid: state.track!.regions[0]!.uuid })
        expect(project.applied).toBe(1)
    })

    it("refuses when the unit is gone", async () => {
        const { project } = song()
        expect(await run<ApplyLaneResult>(project, applyLaneScript(freshApply("nope"))))
            .toEqual({ applied: false, reason: "unit-missing" })
    })

    it("returns applied, yet nothing lands, when the user edits during the script", async () => {
        const { project, lead } = song()
        project.duringMixdown = () => project.userEdit(data => {data.bpm = 121})
        const measure: MeasurePlan = { renderUntil: 3840 * 4, segments: [], toleranceDb: 0.5, floorDb: -90 }
        const result = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid, measure)))
        expect(result.applied).toBe(true)
        expect(project.applied).toBe(0)
        const uuids = result.applied ? result.added : []
        expect((await run<ReadRegionsResult>(project, readRegionsScript(uuids))).regions).toEqual([null])
    })
})

describe("measurement", () => {
    const secondsOf = (ppqn: number) => ppqn / 960 * 0.5
    // Broadband test song: sines in every band. Highs drop by 20 dB wherever the muffle lane has a region,
    // and `leak` lets a test make the edit change the sound everywhere.
    const renderer = (leak: number): Renderer => (data: FakeProjectData, sampleRate: number) => {
        const length = Math.ceil(secondsOf(data.duration) * sampleRate)
        const out = new Float32Array(length)
        const regions = data.units.flatMap(u => u.valueTracks).flatMap(t => t.regions)
        const muffled = (t: number) => regions.some(r => t >= secondsOf(r.position) && t < secondsOf(r.position + r.duration))
        const global = regions.length > 0 ? leak : 1
        for (let i = 0; i < length; i++) {
            const t = i / sampleRate
            const high = muffled(t) ? 0.1 : 1
            out[i] = global * (0.2 * Math.sin(2 * Math.PI * 110 * t) + 0.2 * Math.sin(2 * Math.PI * 500 * t)
                + 0.2 * high * Math.sin(2 * Math.PI * 2000 * t) + 0.2 * high * Math.sin(2 * Math.PI * 7000 * t))
        }
        return [out, out]
    }
    const plan: MeasurePlan = {
        renderUntil: 3840 * 11,
        segments: [
            { name: "before", from: secondsOf(3840 * 2), to: secondsOf(14400), guard: true },
            { name: "inside", from: secondsOf(15360), to: secondsOf(30720), guard: false },
            { name: "after", from: secondsOf(31680), to: secondsOf(3840 * 11), guard: true },
        ],
        toleranceDb: 0.5,
        floorDb: -90,
    }

    it("measures before and after, and applies when only the range changed", async () => {
        const project = new FakeProject({}, renderer(1))
        const lead = project.addUnit("Lead")
        const result = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid, plan)))
        expect(result.applied).toBe(true)
        if (!result.applied) {return}
        const [before, inside, after] = result.measurement!
        for (const guard of [before!, after!]) {
            guard.before.bandsDb!.forEach((level, band) => expect(guard.after.bandsDb![band]).toBeCloseTo(level, 1))
        }
        expect(inside!.after.bandsDb![0]! - inside!.before.bandsDb![0]!).toBeCloseTo(0, 1)
        expect(inside!.after.bandsDb![2]! - inside!.before.bandsDb![2]!).toBeCloseTo(-20, 0)
        expect(inside!.after.bandsDb![3]! - inside!.before.bandsDb![3]!).toBeCloseTo(-20, 0)
        expect(project.data.duration).toBe(3840 * 32)
    })

    it("does not apply when the sound outside the range changes", async () => {
        const project = new FakeProject({}, renderer(0.5))
        const lead = project.addUnit("Lead")
        const result = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid, plan)))
        expect(result).toMatchObject({ applied: false, reason: "outside-changed" })
        if (result.applied) {return}
        expect(result.violations?.length).toBeGreaterThan(0)
        expect(result.violations?.[0]).toMatchObject({ segment: "before", band: 0 })
        expect(project.applied).toBe(0)
        expect(project.data.units[0]?.effects).toEqual([])
    })
})

describe("revertLaneScript", () => {
    it("removes what was added, restores what was removed, and cleans up what it created", async () => {
        const { project, lead } = song()
        const first = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid)))
        if (!first.applied) {throw new Error("not applied")}
        const [added] = (await run<ReadRegionsResult>(project, readRegionsScript(first.added))).regions
        const result = await run<RevertLaneResult>(project, revertLaneScript({
            trackUuid: first.track.uuid,
            remove: [added!],
            restore: [],
            removeTrackIfEmpty: first.track.created,
            removeEffectUuid: first.effect.created ? first.effect.uuid : null,
        }))
        expect(result).toEqual({ reverted: true, removed: [added!.uuid], restored: [], removedTrack: true, removedEffect: true })
        expect(project.data.units[0]).toMatchObject({ effects: [], valueTracks: [] })
    })

    it("refuses when the user changed the region since", async () => {
        const { project, lead } = song()
        const first = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid)))
        if (!first.applied) {throw new Error("not applied")}
        const [added] = (await run<ReadRegionsResult>(project, readRegionsScript(first.added))).regions
        project.userEdit(data => {data.units[0]!.valueTracks[0]!.regions[0]!.position = 15360})
        const result = await run<RevertLaneResult>(project, revertLaneScript({
            trackUuid: first.track.uuid, remove: [added!], restore: [], removeTrackIfEmpty: true, removeEffectUuid: null,
        }))
        expect(result).toEqual({ reverted: false, reason: "changed", uuid: added!.uuid })
    })

    it("puts back regions it replaced and keeps the effect while a lane uses it", async () => {
        const { project, lead } = song()
        const first = await run<ApplyLaneResult>(project, applyLaneScript(freshApply(lead.uuid)))
        if (!first.applied) {throw new Error("not applied")}
        const state = await run<LaneState>(project, readLaneScript(LANE))
        const replaced = state.track!.regions[0]!
        const second = await run<ApplyLaneResult>(project, applyLaneScript({
            ...freshApply(lead.uuid),
            effect: { uuid: first.effect.uuid, key: "Revamp", props: {} },
            trackUuid: first.track.uuid,
            remove: [replaced],
            add: [{ ...REGION, position: 3840, duration: 3840 * 10 }],
        }))
        if (!second.applied) {throw new Error("not applied")}
        const [added] = (await run<ReadRegionsResult>(project, readRegionsScript(second.added))).regions
        const result = await run<RevertLaneResult>(project, revertLaneScript({
            trackUuid: first.track.uuid, remove: [added!], restore: [replaced], removeTrackIfEmpty: false,
            removeEffectUuid: first.effect.uuid,
        }))
        expect(result).toMatchObject({ reverted: true, removedTrack: false, removedEffect: false })
        const after = await run<LaneState>(project, readLaneScript(LANE))
        expect(after.track?.regions.map(r => [r.position, r.duration])).toEqual([[14400, 17280]])
    })
})
