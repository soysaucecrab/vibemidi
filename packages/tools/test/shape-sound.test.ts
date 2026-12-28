import { findEntry, VOCAB, type VocabEntry } from "@vibemidi/music-core"
import {
    fromAutomation,
    parameterSpec,
    Studio,
    StudioServer,
    toAutomation,
    UserCancelledError,
    type AutomationState,
    type RegionSnapshot,
} from "@vibemidi/studio-link"
import { FakeProject, FakeStudio, type FakeProjectData, type Renderer } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
    describeChanges,
    deviceLabels,
    EditError,
    expectationNotes,
    measurementNotes,
    planMeasure,
    planRecipe,
    recipeRefs,
    revertEdit,
    shapeSound,
    SilentFailureError,
} from "../src/index.ts"

const BAR = 3840
const MUFFLE = findEntry("muffle")!
const DISTANT = findEntry("distant")!
const hz = (value: number) => fromAutomation(parameterSpec("Revamp", "lowPass.frequency")!.mapping, value)

const state = (entry: VocabEntry, lanes: readonly (readonly RegionSnapshot[])[] = []): AutomationState => ({
    bpm: 120,
    timeSignature: { numerator: 4, denominator: 4 },
    duration: BAR * 32,
    tempoChanges: false,
    unitCount: 1,
    labels: ["Lead"],
    unit: { uuid: "u", kind: "instrument" },
    devices: recipeRefs(entry).devices.map(() => ({ count: 0, state: null })),
    lanes: recipeRefs(entry).lanes.map((_, i) => ({ trackUuid: lanes[i] ? `t${i}` : null, regions: lanes[i] ?? [] })),
})

const asExisting = (plan: ReturnType<typeof planRecipe>) =>
    plan.lanes.map(lane => lane.add.map((r, i) => ({ ...r, uuid: `r${i}`, loopDuration: r.duration, loopOffset: 0, mute: false })))

describe("vocabulary against openDAW's parameters", () => {
    it.each(VOCAB.map(entry => [entry.id, entry] as const))("%s uses known parameters that rest at their neutral value", (_id, entry) => {
        for (const move of entry.recipe.moves) {
            const key = entry.recipe.devices[move.device]!.key
            const spec = parameterSpec(key, move.parameter)
            expect(spec, `${key} ${move.parameter}`).not.toBeNull()
            if (entry.recipe.switch !== true) {
                expect(spec!.neutral, `${key} ${move.parameter} needs a neutral value`).toBeDefined()
                expect(move.rest).toBe(spec!.neutral)
            }
            for (const amount of [0, 1]) {
                const x = toAutomation(spec!.mapping, amount === 0 ? move.atAmount0 : move.atAmount1)
                expect(x, `${entry.id} ${move.parameter} stays inside the parameter's range`).toBeGreaterThanOrEqual(0)
                expect(x).toBeLessThanOrEqual(1)
            }
        }
    })

    it.each(VOCAB.map(entry => [entry.id, entry] as const))("%s creates its devices at rest", (_id, entry) => {
        for (const move of entry.recipe.moves) {
            const props = entry.recipe.devices[move.device]!.props as Record<string, unknown>
            const path = move.parameter.split(".")
            const value = path.reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], props)
            if (value !== undefined) {expect(value, `${entry.id} ${move.parameter}`).toBe(move.rest)}
        }
    })

    it("labels devices per recipe", () => {
        expect(deviceLabels(MUFFLE)).toEqual(["VibeMIDI Muffle"])
        // a switch recipe: a Composite, its clean and effect entries, the devices inside the effect entry
        const within = { label: "VibeMIDI Distant", entry: 1 }
        expect(recipeRefs(DISTANT).devices).toEqual([
            { key: "Composite", label: "VibeMIDI Distant" },
            { key: "Entry", label: "VibeMIDI Distant", entry: 0 },
            { key: "Entry", label: "VibeMIDI Distant", entry: 1 },
            { key: "Revamp", label: "VibeMIDI Distant (Revamp)", within },
            { key: "Reverb", label: "VibeMIDI Distant (Reverb)", within },
            { key: "StereoTool", label: "VibeMIDI Distant (StereoTool)", within },
        ])
        expect(recipeRefs(DISTANT).lanes).toEqual([
            { device: 1, parameter: "mute" }, { device: 2, parameter: "mute" },
            { device: 3, parameter: "highShelf.gain" }, { device: 4, parameter: "dry" }, { device: 4, parameter: "wet" },
        ])
    })
})

describe("planRecipe", () => {
    const request = { fromBar: 5, toBar: 8, amount: 0.7 }

    it("plans one region per lane with ramps inside the bars that rest at both ends", () => {
        const plan = planRecipe(state(MUFFLE), MUFFLE, request)
        expect(plan.range).toEqual({ from: 4 * BAR, to: 8 * BAR })
        expect(plan.lanes).toHaveLength(1)
        const [region] = plan.lanes[0]!.add
        // a 16th-note ramp at each end, inside bars 5-8: nothing before bar 5 or after bar 8 changes
        expect(region!.position).toBe(4 * BAR)
        expect(region!.duration).toBe(4 * BAR)
        expect(region!.events.map(e => e.position)).toEqual([0, 240, 4 * BAR - 240, 4 * BAR])
        expect(region!.events[0]!.value).toBe(1)
        expect(region!.events.at(-1)!.value).toBe(1)
        expect(hz(region!.events[1]!.value)).toBeCloseTo(plan.changes[0]!.value)
        expect(plan.changes[0]).toMatchObject({ device: "Revamp", parameter: "lowPass.frequency", unit: "Hz", rest: 20000 })
    })

    it("plans a switch recipe: mute steps exactly at the bars, then the effect's own moves", () => {
        const plan = planRecipe(state(DISTANT), DISTANT, request)
        expect(plan.lanes.map(l => l.add.length)).toEqual([1, 1, 1, 1, 1])
        const [clean, effect] = plan.lanes.map(l => l.add[0]!)
        expect(clean!.position).toBe(4 * BAR)
        expect(clean!.events.map(e => [e.position, e.value])).toEqual([[0, 0], [0, 1], [4 * BAR, 1], [4 * BAR, 0]])
        expect(effect!.events.map(e => [e.position, e.value])).toEqual([[0, 1], [0, 0], [4 * BAR, 0], [4 * BAR, 1]])
        // the mute steps are not reported as changes; the effect's are
        expect(plan.changes.map(c => c.parameter)).toEqual(["highShelf.gain", "dry", "wet"])
        expect(plan.changes[2]).toMatchObject({ device: "Reverb", parameter: "wet", unit: "dB", rest: -10 })
        expect(plan.changes[2]!.value).toBeCloseTo(-9, 1)
    })

    it("replaces its own regions when asked again", () => {
        const first = planRecipe(state(MUFFLE), MUFFLE, request)
        const second = planRecipe(state(MUFFLE, asExisting(first)), MUFFLE, { ...request, amount: 1 })
        expect(second.lanes[0]!.remove.map(r => r.uuid)).toEqual(["r0"])
        expect(second.lanes[0]!.add).toHaveLength(1)
        expect(hz(second.lanes[0]!.add[0]!.events[1]!.value)).toBeCloseTo(400)
    })

    it("joins an overlapping earlier region, even after float32 storage", () => {
        const first = planRecipe(state(MUFFLE), MUFFLE, request)
        const stored = asExisting(first).map(lane => lane.map(r => ({ ...r, events: r.events.map(e => ({ ...e, value: Math.fround(e.value) })) })))
        const second = planRecipe(state(MUFFLE, stored), MUFFLE, { ...request, fromBar: 7, toBar: 10 })
        expect(second.lanes[0]!.remove).toHaveLength(1)
        expect(second.lanes[0]!.add).toHaveLength(1)
        expect(second.lanes[0]!.add[0]!.position).toBe(4 * BAR)
        expect(second.changed).toEqual({ from: 4 * BAR, to: 10 * BAR })
    })

    it("leaves a far region alone and starts at the song start without a ramp", () => {
        const far = planRecipe(state(MUFFLE), MUFFLE, { ...request, fromBar: 20, toBar: 21 })
        expect(planRecipe(state(MUFFLE, asExisting(far)), MUFFLE, request).lanes[0]!.remove).toEqual([])
        const start = planRecipe(state(MUFFLE), MUFFLE, { ...request, fromBar: 1, toBar: 2 })
        expect(start.lanes[0]!.add[0]!.position).toBe(0)
        expect(start.lanes[0]!.add[0]!.events[0]!.value).toBeLessThan(1)
    })

    it("refuses bars past the end and looping regions", () => {
        expect(() => planRecipe(state(MUFFLE), MUFFLE, { ...request, toBar: 40 })).toThrow("past the end")
        const looping = [[{ uuid: "x", position: 4 * BAR, duration: BAR * 2, loopDuration: BAR, loopOffset: 0, mute: false, label: "", events: [] }]]
        expect(() => planRecipe(state(MUFFLE, looping), MUFFLE, request)).toThrow("loops")
    })

    it("describes changes in units", () => {
        const plan = planRecipe(state(DISTANT), DISTANT, { ...request, amount: 1 })
        expect(describeChanges(plan.changes)).toBe("Revamp highShelf.gain -8 dB -> -14 dB; Reverb dry -6 dB -> -14 dB; Reverb wet -10 dB -> -6 dB")
    })
})

describe("planMeasure", () => {
    it("guards the two bars before and two bars after, a bar after the change ends", () => {
        const plan = planRecipe(state(MUFFLE), MUFFLE, { fromBar: 5, toBar: 8, amount: 0.7 })
        const measure = planMeasure(state(MUFFLE), plan)!
        expect(measure.segments.map(s => [s.name, s.guard])).toEqual([["before", true], ["inside", false], ["after", true]])
        expect(measure.segments[0]).toMatchObject({ from: (2 * BAR) / 1920, to: (4 * BAR) / 1920 })
        expect(measure.segments[2]!.from).toBe((9 * BAR) / 1920)
        expect(measure.renderUntil).toBe(11 * BAR)
    })

    it("skips the before segment at the song start and gives up on tempo changes", () => {
        const plan = planRecipe(state(MUFFLE), MUFFLE, { fromBar: 1, toBar: 2, amount: 0.7 })
        expect(planMeasure(state(MUFFLE), plan)!.segments.map(s => s.name)).toEqual(["inside", "after"])
        expect(planMeasure({ ...state(MUFFLE), tempoChanges: true }, plan)).toBeNull()
    })
})

describe("measurement notes", () => {
    const levels = (bandsDb: number[] | null, rmsDb: number | null = null, sideDb: number | null = null) =>
        ({ seconds: 1, rmsDb, peakDb: null, bandsDb, sideDb })
    const segment = (name: string, guard: boolean, before: ReturnType<typeof levels>, after = before, differenceDb: number | null = null) =>
        ({ name, from: 0, to: 1, guard, before, after, differenceDb })

    it("flags silent segments and keeps quiet about audible ones", () => {
        expect(measurementNotes([
            segment("before", true, levels([-120, -130, -140, -150])),
            segment("inside", false, levels(null)),
            segment("after", true, levels([-30, -120, -140, -150])),
        ], -80)).toEqual([
            'Could not check "before": the song is silent there.',
            "The requested range is silent, so the change cannot be heard or measured there.",
        ])
    })

    it("accepts a change in the expected direction and reports the rest", () => {
        const inside = segment("inside", false, levels([-20, -20, -20, -20], -18, -60), levels([-20, -21, -30, -45], -19, -60))
        expect(expectationNotes([inside], [{ metric: "band", band: 3, direction: "down" }], -80)).toEqual([])
        expect(expectationNotes([inside], [{ metric: "band", band: 0, direction: "up" }], -80))
            .toEqual(["Expected the 20-250 Hz to go up, measured 0.0 dB."])
        expect(expectationNotes([inside], [{ metric: "side", direction: "up" }], -80)[0]).toContain("may be mono")
        expect(expectationNotes([inside], [{ metric: "level", direction: "down" }], -80)).toEqual([])
    })

    it("judges added layers by the difference between renders", () => {
        const flat = levels([-20, -20, -20, -20], -18, -30)
        expect(expectationNotes([segment("inside", false, flat, flat, -14.2)], [{ metric: "difference", atLeastDb: -30 }], -80)).toEqual([])
        expect(expectationNotes([segment("inside", false, flat, flat, -48)], [{ metric: "difference", atLeastDb: -30 }], -80))
            .toEqual(["Expected an audible change inside the range, but the renders differ by only -48.0 dB."])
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

    it("measures the edited track alone and unmutes the others before opening", async () => {
        const muted: string[][] = []
        const renderer: Renderer = (data, sampleRate) => {
            muted.push(data.units.filter(u => u.mute === true).map(u => u.label))
            return [new Float32Array(sampleRate)]
        }
        await connect(song(renderer))
        await shapeSound(studio, { ...muffle, measure: true })
        expect(muted).toEqual([["Pad"], ["Pad"]])
        expect(project.data.units.map(u => u.mute ?? false)).toEqual([false, false])
    })

    it("draws the curve on bars 5-8 only, as one undo step, and returns an inverse", async () => {
        await connect(song())
        const result = await shapeSound(studio, muffle)
        expect(lead().effects.map(e => e.label)).toEqual(["VibeMIDI Muffle"])
        expect(lead().valueTracks[0]!.regions).toHaveLength(1)
        expect(project.data.units.find(u => u.label === "Pad")!.effects).toEqual([])
        expect(result.changes[0]!.value).toBeGreaterThan(600)
        expect(result.changes[0]!.value).toBeLessThan(850)
        expect(result.edit.inverse[0]).toMatchObject({ op: "automation.revert", params: { lanes: [{ removeTrackIfEmpty: true }] } })
        expect(result.edit.targets?.deviceUuids).toHaveLength(1)
        expect(fake.finishedTasks.at(-1)).toBe("VibeMIDI: muffle Lead bars 5-8")
        expect(fake.task).toBeNull()
        expect(project.applied).toBe(1)
    })

    it("applies a multi-device recipe as one step and reverts all of it", async () => {
        await connect(song())
        const result = await shapeSound(studio, { ...muffle, recipe: "distant" })
        // one Composite: a clean entry and an effect entry, both created unmuted (a muted entry never comes back)
        expect(lead().effects.map(e => e.label)).toEqual(["VibeMIDI Distant"])
        const entries = lead().effects[0]!.entries!
        expect(entries.map(e => e.mute)).toEqual([false, false])
        expect(entries[0]!.effects).toEqual([])
        expect(entries[1]!.effects.map(e => e.label)).toEqual(["VibeMIDI Distant (Revamp)", "VibeMIDI Distant (Reverb)", "VibeMIDI Distant (StereoTool)"])
        expect(lead().valueTracks.map(t => t.parameter)).toEqual(["mute", "mute", "highShelf.gain", "dry", "wet"])
        expect(result.edit.targets?.deviceUuids).toEqual([lead().effects[0]!.uuid])
        expect(project.applied).toBe(1)
        // a second range reuses the same Composite and lanes
        await shapeSound(studio, { ...muffle, recipe: "distant", fromBar: 11, toBar: 12 })
        expect(lead().effects).toHaveLength(1)
        expect(lead().valueTracks[0]!.regions).toHaveLength(2)
        await revertEdit(studio, result.edit)
        expect(lead().valueTracks[0]!.regions).toHaveLength(1)
    })

    it("rewrites instead of stacking when run twice", async () => {
        await connect(song())
        await shapeSound(studio, muffle)
        await shapeSound(studio, { ...muffle, amount: 1 })
        expect(lead().effects).toHaveLength(1)
        expect(lead().valueTracks).toHaveLength(1)
        expect(lead().valueTracks[0]!.regions).toHaveLength(1)
        expect(hz(lead().valueTracks[0]!.regions[0]!.events[1]!.value)).toBeCloseTo(400, 0)
    })

    it("keeps recipes on separate devices", async () => {
        await connect(song())
        await shapeSound(studio, muffle)
        await shapeSound(studio, { ...muffle, recipe: "bright", fromBar: 9, toBar: 10 })
        expect(lead().effects.map(e => e.label)).toEqual(["VibeMIDI Muffle", "VibeMIDI Bright"])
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
        await expect(shapeSound(studio, { ...muffle, measure: true })).rejects.toThrow("outside the range would change (before 20-250 Hz")
        expect(project.applied).toBe(0)
    })

    // SPEC 9 regression 3: an attack added for clarity was heard as ticking
    it("warns when the range gets clicky", async () => {
        const ticking: Renderer = (data, rate) => {
            const n = Math.ceil(data.duration / 960 * 0.5 * rate)
            const changed = data.units.some(u => u.valueTracks.length > 0)
            const out = new Float32Array(n)
            for (let i = 0; i < n; i++) {
                out[i] = 0.3 * Math.sin(2 * Math.PI * 220 * i / rate)
                // inside bars 5-8 (8-16 s at 120 BPM), a sharp tick every quarter second once the change is in
                const t = i / rate
                if (changed && t >= 8 && t < 16 && i % Math.round(rate / 4) === 0) {out[i] = (out[i] ?? 0) + 0.5}
            }
            return [out]
        }
        await connect(song(ticking))
        const result = await shapeSound(studio, { ...muffle, measure: true })
        expect(result.notes.some(n => n.startsWith("Sharp transients rose by"))).toBe(true)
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
