// Pure planning for a vocabulary recipe: which regions each lane replaces and adds, and how to measure the result.
// No openDAW calls here.

import {
    barLength,
    barSpan,
    beats,
    moveValue,
    ppqnToSeconds,
    segments,
    simplify,
    splice,
    type Curve,
    type Meter,
    type Move,
    type Point,
    type VocabEntry,
} from "@vibemidi/music-core"
import {
    fromAutomation,
    parameterSpec,
    toAutomation,
    type AutomationState,
    type DeviceRef,
    type LaneRef,
    type MeasurePlan,
    type RegionSnapshot,
    type RegionSpec,
} from "@vibemidi/studio-link"

/** Automation values come back as float32: compare them with room for that. */
const EPSILON = 1e-6

export class PlanError extends Error {
    override name = "PlanError"
}

/** "VibeMIDI Muffle", or "VibeMIDI Distant (Reverb)" when a recipe uses several devices. */
export const deviceLabels = (entry: VocabEntry): string[] => {
    const { devices } = entry.recipe
    return devices.map(device => devices.length === 1 ? `VibeMIDI ${entry.title}` : `VibeMIDI ${entry.title} (${device.key})`)
}

/** A device the plan uses: on the unit, a Composite entry, or a device inside an entry. */
export type PlanDevice = {
    readonly key: string
    readonly label: string
    readonly props: Readonly<Record<string, unknown>>
    readonly ref: DeviceRef
    readonly entries?: number
    readonly within?: { readonly device: number; readonly entry: number }
    readonly entryOf?: { readonly device: number; readonly index: number }
}

/** A lane the plan writes: the recipe's moves, and for a switch recipe the two mute steps first. */
export type PlanMove = Move & {
    /** Parameter table key: the device key, or "CompositeEntry" */
    readonly key: string
    /** Overrides the recipe's ramp: 0 is a step */
    readonly fade?: number
}

/**
 * The devices and lanes a recipe needs. A switch recipe becomes a Composite with a clean entry and an effect entry
 * holding the recipe's devices, plus mute lanes that swap the two inside the range.
 */
export const expandRecipe = (entry: VocabEntry): { devices: PlanDevice[]; moves: PlanMove[] } => {
    const { recipe } = entry
    if (recipe.switch !== true) {
        const labels = deviceLabels(entry)
        return {
            devices: recipe.devices.map((device, i) => ({ key: device.key, label: labels[i] as string, props: device.props, ref: { key: device.key, label: labels[i] as string } })),
            moves: recipe.moves.map(move => ({ ...move, key: recipe.devices[move.device]?.key as string })),
        }
    }
    const label = `VibeMIDI ${entry.title}`
    const entryDevice = (index: number): PlanDevice => ({ key: "Entry", label, props: {}, ref: { key: "Entry", label, entry: index }, entryOf: { device: 0, index } })
    const mute = (device: number, rest: number): PlanMove => ({ device, parameter: "mute", key: "CompositeEntry", rest, atAmount0: 1 - rest, atAmount1: 1 - rest, scale: "linear", fade: 0 })
    return {
        devices: [
            { key: "Composite", label, props: { label }, ref: { key: "Composite", label }, entries: 2 },
            entryDevice(0),
            entryDevice(1),
            ...recipe.devices.map(device => {
                const inner = `${label} (${device.key})`
                return { key: device.key, label: inner, props: device.props, ref: { key: device.key, label: inner, within: { label, entry: 1 } }, within: { device: 0, entry: 1 } }
            }),
        ],
        moves: [
            mute(1, 0), // clean plays outside, mutes inside
            mute(2, 1), // effect mutes outside, plays inside
            ...recipe.moves.map(move => ({ ...move, device: move.device + 3, key: recipe.devices[move.device]?.key as string })),
        ],
    }
}

export const recipeRefs = (entry: VocabEntry): { devices: DeviceRef[]; lanes: LaneRef[] } => {
    const { devices, moves } = expandRecipe(entry)
    return {
        devices: devices.map(device => device.ref),
        lanes: moves.map(move => ({ device: move.device, parameter: move.parameter })),
    }
}

export type Change = {
    readonly device: string
    readonly parameter: string
    readonly unit: string
    /** Value outside the range, and inside it at this amount, in the parameter's unit */
    readonly rest: number
    readonly value: number
}

export type LanePlan = { readonly remove: readonly RegionSnapshot[]; readonly add: readonly RegionSpec[] }

export type RecipePlan = {
    /** The requested range in PPQN */
    readonly range: { readonly from: number; readonly to: number }
    /** Everything the plan rewrites, ramps and merged neighbours included */
    readonly changed: { readonly from: number; readonly to: number }
    /** One per move, in the recipe's order */
    readonly lanes: readonly LanePlan[]
    readonly changes: readonly Change[]
}

export type RecipeRequest = { readonly fromBar: number; readonly toBar: number; readonly amount: number }

const toAbsolute = (region: RegionSnapshot): Point[] =>
    region.events.map(event => ({ position: region.position + event.position, value: event.value }))

type LaneSpec = {
    readonly range: { readonly from: number; readonly to: number }
    readonly fade: number
    readonly rest: number
    readonly value: number
    readonly label: string
}

/**
 * One lane: regions the new curve touches are merged into it, so running twice rewrites the curve instead of
 * stacking, and overlapping requests join up. Regions far from the range are left alone.
 */
export const planLane = (regions: readonly RegionSnapshot[], spec: LaneSpec): LanePlan & { from: number; to: number } => {
    const { range, fade, rest, value, label } = spec
    // Regions touching the range, or ending a ramp right next to it, are merged so adjacent requests join up
    const windowFrom = Math.max(0, range.from - fade)
    const windowTo = range.to + fade
    const touched = regions.filter(r => r.position <= windowTo && r.position + r.duration >= windowFrom)
    for (const region of touched) {
        if (region.loopDuration !== region.duration || region.loopOffset !== 0) {
            throw new PlanError(`The automation region at ${region.position} loops. VibeMIDI does not edit looping regions yet.`)
        }
    }
    const old: Curve = touched.flatMap(toAbsolute).sort((a, b) => a.position - b.position)
    const curve = simplify(splice(old, { from: range.from, to: range.to, value, fade, rest }), EPSILON)
    const add = segments(curve, rest, EPSILON).map((part): RegionSpec => {
        const start = (part[0] as Point).position
        const end = (part.at(-1) as Point).position
        return {
            position: start,
            duration: Math.max(1, end - start),
            label,
            events: part.map(p => ({ position: p.position - start, value: p.value })),
        }
    })
    const starts = [range.from, ...touched.map(r => r.position), ...add.map(r => r.position)]
    const ends = [range.to, ...touched.map(r => r.position + r.duration), ...add.map(r => r.position + r.duration)]
    return { remove: touched, add, from: Math.min(...starts), to: Math.max(...ends) }
}

const meterOf = (state: AutomationState): Meter => [state.timeSignature.numerator, state.timeSignature.denominator]

/** Plans every move of a recipe over whole bars. */
export const planRecipe = (state: AutomationState, entry: VocabEntry, request: RecipeRequest): RecipePlan => {
    const meter = meterOf(state)
    const range = barSpan(request.fromBar, request.toBar, meter)
    if (range.to > state.duration) {
        throw new PlanError(`Bar ${request.toBar} is past the end of the song (${state.duration / barLength(meter)} bars)`)
    }
    const { recipe } = entry
    const fade = beats(recipe.fadeBeats, meter)
    const label = `VibeMIDI ${entry.id}`
    const lanes: (LanePlan & { from: number; to: number })[] = []
    const changes: Change[] = []
    expandRecipe(entry).moves.forEach((move, i) => {
        const { key } = move
        const spec = parameterSpec(key, move.parameter)
        if (spec === null) {throw new PlanError(`Recipe ${entry.id}: ${key} ${move.parameter} is not a known automatable parameter`)}
        // a switch recipe's effect entry is muted outside the range, so its lanes need not rest at neutral
        if (spec.neutral !== undefined && spec.neutral !== move.rest && recipe.switch !== true) {
            throw new PlanError(`Recipe ${entry.id}: ${key} ${move.parameter} must rest at ${spec.neutral}, not ${move.rest}`)
        }
        const physical = moveValue(move, request.amount)
        const rest = toAutomation(spec.mapping, move.rest)
        const value = toAutomation(spec.mapping, physical)
        lanes.push(planLane(state.lanes[i]?.regions ?? [], { range, fade: move.fade ?? fade, rest, value, label }))
        if (key !== "CompositeEntry") {changes.push({ device: key, parameter: move.parameter, unit: spec.unit, rest: move.rest, value: fromAutomation(spec.mapping, value) })}
    })
    return {
        range,
        changed: { from: Math.min(...lanes.map(l => l.from)), to: Math.max(...lanes.map(l => l.to)) },
        lanes: lanes.map(({ remove, add }) => ({ remove, add })),
        changes,
    }
}

export type MeasureOptions = {
    readonly toleranceDb?: number
    readonly floorDb?: number
    /** Measure the edited track alone (default true): in a full mix, other tracks hide what changed */
    readonly solo?: boolean
}

/**
 * Before/after comparison around a plan: two bars before the change and two bars after it (starting one bar late,
 * so effect tails from inside the range do not count) must not move; the requested range is reported.
 * Returns null when tempo changes make seconds unreliable.
 */
export const planMeasure = (state: AutomationState, plan: RecipePlan, options: MeasureOptions = {}): MeasurePlan | null => {
    if (state.tempoChanges) {return null}
    const bar = barLength(meterOf(state))
    const seconds = (ppqn: number) => ppqnToSeconds(ppqn, state.bpm)
    const out: MeasurePlan["segments"][number][] = []
    if (plan.changed.from > 0) {
        out.push({ name: "before", from: seconds(Math.max(0, plan.changed.from - 2 * bar)), to: seconds(plan.changed.from), guard: true })
    }
    out.push({ name: "inside", from: seconds(plan.range.from), to: seconds(plan.range.to), guard: false })
    const afterFrom = plan.changed.to + bar
    out.push({ name: "after", from: seconds(afterFrom), to: seconds(afterFrom + 2 * bar), guard: true })
    return {
        renderUntil: afterFrom + 2 * bar,
        segments: out,
        toleranceDb: options.toleranceDb ?? 0.5,
        floorDb: options.floorDb ?? -80,
        solo: options.solo ?? true,
    }
}
