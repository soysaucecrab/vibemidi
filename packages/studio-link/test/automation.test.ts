import { describe, expect, it } from "vitest"
import {
    applyAutomationScript,
    readAutomationScript,
    readRegionsScript,
    revertAutomationScript,
    type ApplyAutomationParams,
    type ApplyAutomationResult,
    type AutomationState,
    type MeasurePlan,
    type ReadRegionsResult,
    type RegionSpec,
    type RevertAutomationResult,
} from "../src/index.ts"
import { FakeProject, runFakeScript, type FakeProjectData, type Renderer } from "../src/testing/index.ts"
import type { StudioScript } from "../src/scripts.ts"

const run = async <T>(project: FakeProject, script: StudioScript): Promise<T> => {
    const result = await runFakeScript(project, script.code)
    if (result.isError) {throw new Error(result.text)}
    return JSON.parse(result.text) as T
}

const DEVICES = [{ key: "Revamp", label: "VibeMIDI Distant (Revamp)" }, { key: "Reverb", label: "VibeMIDI Distant (Reverb)" }]
const LANES = [{ device: 0, parameter: "highShelf.gain" }, { device: 1, parameter: "wet" }]
const READ = { unitLabel: "Lead", devices: DEVICES, lanes: LANES }

const region = (value: number): RegionSpec => ({
    position: 14400,
    duration: 17280,
    label: "VibeMIDI distant",
    events: [{ position: 0, value: 0.5 }, { position: 960, value }, { position: 16320, value }, { position: 17280, value: 0.5 }],
})

const fresh = (unitUuid: string, measure: MeasurePlan | null = null): ApplyAutomationParams => ({
    unitUuid,
    devices: [
        { uuid: null, key: "Revamp", props: { label: DEVICES[0]!.label, highShelf: { enabled: true, frequency: 3000, gain: 0 } } },
        { uuid: null, key: "Reverb", props: { label: DEVICES[1]!.label, wet: -72 } },
    ],
    lanes: [
        { device: 0, parameter: "highShelf.gain", trackUuid: null, remove: [], add: [region(0.35)] },
        { device: 1, parameter: "wet", trackUuid: null, remove: [], add: [{ ...region(0.4), events: region(0.4).events.map((e, i) => ({ ...e, value: i === 0 || i === 3 ? 0 : e.value })) }] },
    ],
    measure,
})

const song = () => {
    const project = new FakeProject()
    const lead = project.addUnit("Lead")
    return { project, lead }
}

describe("readAutomationScript", () => {
    it("reports the song and absent devices and lanes", async () => {
        const { project, lead } = song()
        const state = await run<AutomationState>(project, readAutomationScript(READ))
        expect(state).toMatchObject({
            bpm: 120, unitCount: 1, unit: { uuid: lead.uuid },
            devices: [{ count: 0, state: null }, { count: 0, state: null }],
            lanes: [{ trackUuid: null, regions: [] }, { trackUuid: null, regions: [] }],
        })
    })

    it("does not pick a unit when the label is missing or shared", async () => {
        const { project } = song()
        project.addUnit("Lead")
        const state = await run<AutomationState>(project, readAutomationScript(READ))
        expect(state.unitCount).toBe(2)
        expect(state.unit).toBeNull()
        expect(state.devices).toHaveLength(2)
    })
})

describe("applyAutomationScript", () => {
    it("creates every device and lane in one script and applies once", async () => {
        const { project, lead } = song()
        const result = await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid)))
        expect(result).toMatchObject({
            applied: true,
            devices: [{ created: true }, { created: true }],
            lanes: [{ created: true, added: [expect.any(String)] }, { created: true, added: [expect.any(String)] }],
        })
        expect(project.applied).toBe(1)
        const state = await run<AutomationState>(project, readAutomationScript(READ))
        expect(state.devices.map(d => d.state?.label)).toEqual(DEVICES.map(d => d.label))
        expect(state.lanes.map(l => l.regions.length)).toEqual([1, 1])
        expect(state.lanes[0]?.regions[0]?.events[1]?.value).toBeCloseTo(0.35, 6)
    })

    it("reuses devices and lanes and replaces regions that still match", async () => {
        const { project, lead } = song()
        await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid)))
        const state = await run<AutomationState>(project, readAutomationScript(READ))
        const second = await run<ApplyAutomationResult>(project, applyAutomationScript({
            unitUuid: lead.uuid,
            devices: state.devices.map((d, i) => ({ uuid: d.state!.uuid, key: DEVICES[i]!.key, props: {} })),
            lanes: state.lanes.map((lane, i) => ({
                device: i, parameter: LANES[i]!.parameter, trackUuid: lane.trackUuid, remove: lane.regions, add: [region(0.2)],
            })),
            measure: null,
        }))
        expect(second).toMatchObject({ applied: true, devices: [{ created: false }, { created: false }], lanes: [{ created: false }, { created: false }] })
        expect(project.data.units[0]?.effects).toHaveLength(2)
        const after = await run<AutomationState>(project, readAutomationScript(READ))
        expect(after.lanes.map(l => l.regions.length)).toEqual([1, 1])
        expect(after.lanes[1]?.regions[0]?.events[1]?.value).toBeCloseTo(0.2, 6)
    })

    it("refuses when any region changed since it was read, and changes nothing", async () => {
        const { project, lead } = song()
        await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid)))
        const state = await run<AutomationState>(project, readAutomationScript(READ))
        project.userEdit(data => {data.units[0]!.valueTracks[1]!.regions[0]!.events[1]!.value = 0.9})
        const result = await run<ApplyAutomationResult>(project, applyAutomationScript({
            unitUuid: lead.uuid,
            devices: state.devices.map((d, i) => ({ uuid: d.state!.uuid, key: DEVICES[i]!.key, props: {} })),
            lanes: state.lanes.map((lane, i) => ({ device: i, parameter: LANES[i]!.parameter, trackUuid: lane.trackUuid, remove: lane.regions, add: [] })),
            measure: null,
        }))
        expect(result).toEqual({ applied: false, reason: "changed", uuid: state.lanes[1]!.regions[0]!.uuid })
        expect(project.applied).toBe(1)
    })

    it("refuses a parameter openDAW cannot automate", async () => {
        const { project, lead } = song()
        const params = fresh(lead.uuid)
        const bad = { ...params, lanes: [{ ...params.lanes[0]!, parameter: "enabled" }] }
        await expect(run(project, applyAutomationScript(bad))).rejects.toThrow("'enabled' cannot be automated")
        expect(project.applied).toBe(0)
    })

    it("returns applied, yet nothing lands, when the user edits during the script", async () => {
        const { project, lead } = song()
        project.duringMixdown = () => project.userEdit(data => {data.bpm = 121})
        const measure: MeasurePlan = { renderUntil: 3840 * 4, segments: [], toleranceDb: 0.5, floorDb: -90 }
        const result = await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid, measure)))
        expect(result.applied).toBe(true)
        expect(project.applied).toBe(0)
        const uuids = result.applied ? result.lanes.flatMap(l => l.added) : []
        expect((await run<ReadRegionsResult>(project, readRegionsScript(uuids))).regions).toEqual([null, null])
    })
})

describe("measurement", () => {
    const secondsOf = (ppqn: number) => ppqn / 960 * 0.5
    // Stereo test song. Inside any VibeMIDI region the highs drop 20 dB and the side signal grows;
    // `leak` changes the whole song once a region exists, and `widenOutside` changes only the side signal.
    const renderer = (options: { leak?: number; widenOutside?: boolean } = {}): Renderer => (data: FakeProjectData, rate: number) => {
        const length = Math.ceil(secondsOf(data.duration) * rate)
        const left = new Float32Array(length), right = new Float32Array(length)
        const regions = data.units.flatMap(u => u.valueTracks).flatMap(t => t.regions)
        const inside = (t: number) => regions.some(r => t >= secondsOf(r.position) && t < secondsOf(r.position + r.duration))
        const gain = regions.length > 0 ? options.leak ?? 1 : 1
        for (let i = 0; i < length; i++) {
            const t = i / rate
            const high = inside(t) ? 0.1 : 1
            const mid = gain * (0.2 * Math.sin(2 * Math.PI * 110 * t) + 0.2 * Math.sin(2 * Math.PI * 500 * t)
                + 0.2 * high * Math.sin(2 * Math.PI * 2000 * t) + 0.2 * high * Math.sin(2 * Math.PI * 7000 * t))
            const wide = inside(t) || (options.widenOutside === true && regions.length > 0)
            const side = wide ? 0.1 * Math.sin(2 * Math.PI * 330 * t) : 0.01 * Math.sin(2 * Math.PI * 330 * t)
            left[i] = mid + side
            right[i] = mid - side
        }
        return [left, right]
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

    it("measures bands and the side signal, and applies when only the range changed", async () => {
        const project = new FakeProject({}, renderer())
        const lead = project.addUnit("Lead")
        const result = await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid, plan)))
        expect(result.applied).toBe(true)
        if (!result.applied) {return}
        const [before, inside, after] = result.measurement!
        for (const guard of [before!, after!]) {
            guard.before.bandsDb!.forEach((level, band) => expect(guard.after.bandsDb![band]).toBeCloseTo(level, 1))
            expect(guard.after.sideDb).toBeCloseTo(guard.before.sideDb!, 1)
        }
        expect(inside!.after.bandsDb![3]! - inside!.before.bandsDb![3]!).toBeCloseTo(-20, 0)
        expect(inside!.after.sideDb! - inside!.before.sideDb!).toBeCloseTo(20, 0)
        expect(project.data.duration).toBe(3840 * 32)
    })

    it("does not apply when the level outside the range changes", async () => {
        const project = new FakeProject({}, renderer({ leak: 0.5 }))
        const lead = project.addUnit("Lead")
        const result = await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid, plan)))
        expect(result).toMatchObject({ applied: false, reason: "outside-changed" })
        if (result.applied) {return}
        expect(result.violations?.[0]).toMatchObject({ segment: "before", metric: 0 })
        expect(project.applied).toBe(0)
        expect(project.data.units[0]?.effects).toEqual([])
    })

    it("does not apply when only the stereo width outside the range changes", async () => {
        const project = new FakeProject({}, renderer({ widenOutside: true }))
        const lead = project.addUnit("Lead")
        const result = await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid, plan)))
        expect(result).toMatchObject({ applied: false, reason: "outside-changed" })
        if (result.applied) {return}
        expect(result.violations?.map(v => v.metric)).toEqual(["side", "side"])
    })
})

describe("revertAutomationScript", () => {
    const applyAndRead = async () => {
        const { project, lead } = song()
        const first = await run<ApplyAutomationResult>(project, applyAutomationScript(fresh(lead.uuid)))
        if (!first.applied) {throw new Error("not applied")}
        const { regions } = await run<ReadRegionsResult>(project, readRegionsScript(first.lanes.flatMap(l => l.added)))
        return { project, lead, first, regions }
    }

    it("removes what was added, removes created lanes and devices", async () => {
        const { project, first, regions } = await applyAndRead()
        const result = await run<RevertAutomationResult>(project, revertAutomationScript({
            lanes: first.lanes.map((lane, i) => ({ trackUuid: lane.trackUuid, remove: [regions[i]!], restore: [], removeTrackIfEmpty: true })),
            removeDevices: first.devices.map(d => d.uuid),
        }))
        expect(result).toMatchObject({ reverted: true, removedDevices: first.devices.map(d => d.uuid) })
        expect(project.data.units[0]).toMatchObject({ effects: [], valueTracks: [] })
    })

    it("checks every lane before changing any", async () => {
        const { project, first, regions } = await applyAndRead()
        project.userEdit(data => {data.units[0]!.valueTracks[1]!.regions[0]!.position = 15360})
        const result = await run<RevertAutomationResult>(project, revertAutomationScript({
            lanes: first.lanes.map((lane, i) => ({ trackUuid: lane.trackUuid, remove: [regions[i]!], restore: [], removeTrackIfEmpty: true })),
            removeDevices: [],
        }))
        expect(result).toEqual({ reverted: false, reason: "changed", uuid: regions[1]!.uuid })
        expect(project.data.units[0]!.valueTracks[0]!.regions).toHaveLength(1)
    })

    it("keeps a device while another lane still uses it", async () => {
        const { project, first, regions } = await applyAndRead()
        const result = await run<RevertAutomationResult>(project, revertAutomationScript({
            lanes: [{ trackUuid: first.lanes[0]!.trackUuid, remove: [regions[0]!], restore: [], removeTrackIfEmpty: false }],
            removeDevices: [first.devices[0]!.uuid],
        }))
        expect(result).toMatchObject({ reverted: true, removedDevices: [] })
        expect(project.data.units[0]!.effects).toHaveLength(2)
    })
})
