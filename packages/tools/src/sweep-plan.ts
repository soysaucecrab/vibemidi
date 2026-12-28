// Pure planning for a filter sweep on a lane: which regions to replace and which to add. No openDAW calls here.

import {
    barLength,
    barSpan,
    beats,
    ppqnToSeconds,
    segments,
    simplify,
    splice,
    sweepCutoff,
    type Curve,
    type LowpassSweep,
    type Meter,
    type Point,
} from "@vibemidi/music-core"
import type { LaneState, MeasurePlan, RegionSnapshot, RegionSpec } from "@vibemidi/studio-link"

/** Revamp maps 20..20000 Hz exponentially onto 0..1 (SPEC 3.3-8). */
export const revampFrequency = (hz: number): number => Math.log(hz / 20) / Math.log(1000)
export const revampHz = (value: number): number => 20 * 1000 ** value

export type SweepRequest = {
    readonly fromBar: number
    readonly toBar: number
    readonly amount: number
    readonly label: string
}

export type SweepPlan = {
    readonly cutoffHz: number
    /** The requested range in PPQN */
    readonly range: { readonly from: number; readonly to: number }
    /** Everything the plan rewrites, ramps and merged neighbours included */
    readonly changed: { readonly from: number; readonly to: number }
    readonly remove: readonly RegionSnapshot[]
    readonly add: readonly RegionSpec[]
}

export class PlanError extends Error {
    override name = "PlanError"
}

const meterOf = (state: LaneState): Meter => [state.timeSignature.numerator, state.timeSignature.denominator]

const toAbsolute = (region: RegionSnapshot): Point[] =>
    region.events.map(event => ({ position: region.position + event.position, value: event.value }))

/**
 * Plans a low-pass sweep over whole bars. Existing regions on the lane that the new curve touches are merged into
 * it, so running twice rewrites the curve instead of stacking, and overlapping requests join up.
 */
export const planSweep = (state: LaneState, recipe: LowpassSweep, request: SweepRequest): SweepPlan => {
    const meter = meterOf(state)
    const range = barSpan(request.fromBar, request.toBar, meter)
    if (range.to > state.duration) {
        throw new PlanError(`Bar ${request.toBar} is past the end of the song (${state.duration / barLength(meter)} bars)`)
    }
    const cutoffHz = sweepCutoff(recipe, request.amount)
    const value = revampFrequency(cutoffHz)
    const rest = revampFrequency(recipe.openHz)
    const fade = beats(recipe.fadeBeats, meter)
    const windowFrom = Math.max(0, range.from - fade)
    const windowTo = range.to + fade
    const regions = state.track?.regions ?? []
    const touched = regions.filter(r => r.position <= windowTo && r.position + r.duration >= windowFrom)
    for (const region of touched) {
        if (region.loopDuration !== region.duration || region.loopOffset !== 0) {
            throw new PlanError(`The automation region at ${region.position} loops. VibeMIDI does not edit looping regions yet.`)
        }
    }
    const old: Curve = touched.flatMap(toAbsolute).sort((a, b) => a.position - b.position)
    const curve = simplify(splice(old, { from: range.from, to: range.to, value, fade, rest }))
    const add = segments(curve, rest).map((part): RegionSpec => {
        const start = (part[0] as Point).position
        const end = (part.at(-1) as Point).position
        return {
            position: start,
            duration: Math.max(1, end - start),
            label: request.label,
            events: part.map(p => ({ position: p.position - start, value: p.value })),
        }
    })
    const starts = [windowFrom, ...touched.map(r => r.position), ...add.map(r => r.position)]
    const ends = [windowTo, ...touched.map(r => r.position + r.duration), ...add.map(r => r.position + r.duration)]
    return {
        cutoffHz,
        range,
        changed: { from: Math.min(...starts), to: Math.max(...ends) },
        remove: touched,
        add,
    }
}

export type MeasureOptions = {
    readonly toleranceDb?: number
    readonly floorDb?: number
}

/**
 * Before/after comparison around a plan: two bars before the change and two bars after it (starting one bar late,
 * so effect tails from inside the range do not count) must not move; the requested range is reported.
 * Returns null when tempo changes make seconds unreliable.
 */
export const planMeasure = (state: LaneState, plan: SweepPlan, options: MeasureOptions = {}): MeasurePlan | null => {
    if (state.tempoChanges) {return null}
    const bar = barLength(meterOf(state))
    const seconds = (ppqn: number) => ppqnToSeconds(ppqn, state.bpm)
    const segmentsOut: MeasurePlan["segments"][number][] = []
    if (plan.changed.from > 0) {
        segmentsOut.push({
            name: "before", from: seconds(Math.max(0, plan.changed.from - 2 * bar)), to: seconds(plan.changed.from), guard: true,
        })
    }
    segmentsOut.push({ name: "inside", from: seconds(plan.range.from), to: seconds(plan.range.to), guard: false })
    const afterFrom = plan.changed.to + bar
    segmentsOut.push({ name: "after", from: seconds(afterFrom), to: seconds(afterFrom + 2 * bar), guard: true })
    return {
        renderUntil: afterFrom + 2 * bar,
        segments: segmentsOut,
        toleranceDb: options.toleranceDb ?? 0.5,
        floorDb: options.floorDb ?? -80,
    }
}
