import { findEntry, resolveAmount, type RequestKind } from "@vibemidi/music-core"
import {
    applyLaneScript,
    readLaneScript,
    readRegionsScript,
    revertLaneScript,
    type ApplyLaneParams,
    type ApplyLaneResult,
    type LaneState,
    type ReadRegionsResult,
    type RegionSnapshot,
    type RegionSpec,
    type RevertLaneParams,
    type RevertLaneResult,
    type SegmentMeasurement,
    type Studio,
    type StudioScript,
    UserCancelledError,
    type Violation,
} from "@vibemidi/studio-link"
import { planMeasure, planSweep, PlanError, revampFrequency, type MeasureOptions } from "./sweep-plan.ts"

export type Op =
    | { readonly op: "lane.apply"; readonly params: Omit<ApplyLaneParams, "measure"> }
    | { readonly op: "lane.revert"; readonly params: RevertLaneParams }

export type Edit = {
    readonly id: string
    /** Shown in openDAW's undo history */
    readonly title: string
    readonly kind: RequestKind
    readonly range: { readonly from: number; readonly to: number; readonly track: string }
    readonly ops: readonly Op[]
    readonly inverse: readonly Op[]
    /** What the edit lives on in openDAW, for before/after comparison */
    readonly targets?: { readonly effectUuid: string; readonly trackUuid: string }
}

export class EditError extends Error {
    override name = "EditError"
    readonly details: unknown
    constructor(message: string, details?: unknown) {
        super(message)
        this.details = details
    }
}

/** openDAW answered as if it applied the change, but reading back shows it did not. */
export class SilentFailureError extends EditError {
    override name = "SilentFailureError"
}

export type ShapeSoundRequest = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly recipe: string
    readonly amount?: number
    /** Render before and after and refuse if the sound outside the range moves. Default true */
    readonly measure?: boolean
    readonly measureOptions?: MeasureOptions
}

export type ShapeSoundResult = {
    readonly edit: Edit
    readonly cutoffHz: number
    readonly amount: number
    readonly regions: readonly RegionSnapshot[]
    readonly measurement: readonly SegmentMeasurement[] | null
    readonly notes: readonly string[]
}

export const EFFECT_LABEL = "VibeMIDI Muffle"
const PARAMETER = "lowPass.frequency"

let editCounter = 0
const newEditId = (): string => `edit-${Date.now().toString(36)}-${(++editCounter).toString(36)}`

const runTyped = async <T>(studio: Studio, script: StudioScript): Promise<T> => {
    const value = await studio.runScript(script, { timeoutMs: 180_000 })
    if (typeof value !== "object" || value === null) {throw new EditError("openDAW returned no result")}
    return value as T
}

const sameRegion = (actual: RegionSnapshot | null, expected: RegionSpec): boolean =>
    actual !== null && actual.position === expected.position && actual.duration === expected.duration
    && actual.events.length === expected.events.length
    && actual.events.every((event, i) => event.position === expected.events[i]?.position
        && Math.abs(event.value - (expected.events[i]?.value ?? Number.NaN)) < 1e-5)

const describeViolations = (violations: readonly Violation[]): string =>
    violations.map(v => `${v.segment} band ${v.band}: ${v.before} -> ${v.after} dB`).join(", ")

const refusal = (result: Extract<ApplyLaneResult, { applied: false }>): EditError => {
    switch (result.reason) {
        case "outside-changed":
            return new EditError(`Not applied: the sound outside the range would change (${describeViolations(result.violations ?? [])}).`, result)
        case "changed":
            return new EditError("Not applied: the automation changed while VibeMIDI was planning. Nothing was changed; try again.", result)
        default:
            return new EditError(`Not applied: ${result.reason}.`, result)
    }
}

const audible = (levels: readonly number[] | null, floorDb: number): boolean =>
    levels !== null && levels.some(level => level >= floorDb)

/** Silence proves nothing: say so instead of letting 0 dB of change look like a pass. */
export const measurementNotes = (measurement: readonly SegmentMeasurement[], floorDb: number): string[] =>
    measurement.flatMap(segment => {
        if (audible(segment.before.bandsDb, floorDb) || audible(segment.after.bandsDb, floorDb)) {return []}
        return [segment.guard
            ? `Could not check "${segment.name}": the song is silent there.`
            : "The requested range is silent, so the change cannot be heard or measured there."]
    })

/** Ends whatever task a previous read opened, so the change becomes its own undo step. */
const withTask = async <T>(studio: Studio, title: string, work: () => Promise<T>): Promise<T> => {
    await studio.endTask()
    await studio.beginTask(title)
    try {
        return await work()
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

/** Applies a sound recipe from the vocabulary to whole bars of one track, as one undo step in openDAW. */
export const shapeSound = async (studio: Studio, request: ShapeSoundRequest): Promise<ShapeSoundResult> => {
    const entry = findEntry(request.recipe)
    if (entry === null) {throw new EditError(`Unknown recipe "${request.recipe}"`)}
    if (entry.recipe.type !== "lowpass-sweep") {throw new EditError(`Recipe "${request.recipe}" is not a filter sweep`)}
    const amount = resolveAmount(entry, request.amount)
    const lane = { unitLabel: request.track, effectKey: "Revamp", effectLabel: EFFECT_LABEL, parameter: PARAMETER }
    const state = await runTyped<LaneState>(studio, readLaneScript(lane))
    if (state.unitCount === 0) {
        throw new EditError(`No track named "${request.track}". Tracks: ${state.labels.join(", ")}`)
    }
    if (state.unitCount > 1 || state.unit === null) {
        throw new EditError(`${state.unitCount} tracks are named "${request.track}". Rename one so the request is clear.`)
    }
    if (state.effectCount > 1) {
        throw new EditError(`"${request.track}" has ${state.effectCount} effects labelled "${EFFECT_LABEL}". Remove the extra ones first.`)
    }
    let plan
    try {
        plan = planSweep(state, entry.recipe, {
            fromBar: request.fromBar, toBar: request.toBar, amount, label: `VibeMIDI ${entry.id}`,
        })
    } catch (error) {
        if (error instanceof PlanError || error instanceof RangeError) {throw new EditError(error.message)}
        throw error
    }
    const notes: string[] = []
    const measure = request.measure === false ? null : planMeasure(state, plan, request.measureOptions)
    if (request.measure !== false && measure === null) {notes.push("Tempo changes in the song: skipped the before/after measurement.")}
    const applyParams: Omit<ApplyLaneParams, "measure"> = {
        unitUuid: state.unit.uuid,
        effect: {
            uuid: state.effect?.uuid ?? null,
            key: "Revamp",
            props: { label: EFFECT_LABEL, lowPass: { enabled: true, frequency: entry.recipe.openHz, order: entry.recipe.order } },
        },
        parameter: PARAMETER,
        trackUuid: state.track?.uuid ?? null,
        remove: plan.remove,
        add: plan.add,
    }
    const title = `${entry.id} ${request.track} bars ${request.fromBar}-${request.toBar}`
    return withTask(studio, `VibeMIDI: ${title}`, async () => {
        const result = await runTyped<ApplyLaneResult>(studio, applyLaneScript({ ...applyParams, measure }))
        if (!result.applied) {throw refusal(result)}
        let check: ReadRegionsResult
        try {
            check = await runTyped<ReadRegionsResult>(studio, readRegionsScript([...result.added, ...plan.remove.map(r => r.uuid)]))
        } catch (error) {
            if (error instanceof UserCancelledError) {
                throw new UserCancelledError(`Cancelled after openDAW took the change (${title}); it was not checked. `
                    + "One undo in openDAW removes it.")
            }
            throw error
        }
        const added = check.regions.slice(0, result.added.length)
        const leftovers = check.regions.slice(result.added.length).filter(r => r !== null)
        if (!plan.add.every((spec, i) => sameRegion(added[i] ?? null, spec)) || leftovers.length > 0) {
            throw new SilentFailureError(
                "openDAW did not apply the change, although it reported success. This happens when the song is edited "
                + "while VibeMIDI works. Nothing was changed; try again.", { result, check })
        }
        const snapshots = added as RegionSnapshot[]
        const edit: Edit = {
            id: newEditId(),
            title,
            kind: entry.kind,
            range: { from: plan.range.from, to: plan.range.to, track: request.track },
            ops: [{ op: "lane.apply", params: applyParams }],
            targets: { effectUuid: result.effect.uuid, trackUuid: result.track.uuid },
            inverse: [{
                op: "lane.revert",
                params: {
                    trackUuid: result.track.uuid,
                    remove: snapshots,
                    restore: plan.remove.map(({ position, duration, label, events }) => ({ position, duration, label, events })),
                    removeTrackIfEmpty: result.track.created,
                    removeEffectUuid: result.effect.created ? result.effect.uuid : null,
                },
            }],
        }
        if (measure !== null && result.measurement !== null) {notes.push(...measurementNotes(result.measurement, measure.floorDb))}
        return { edit, cutoffHz: plan.cutoffHz, amount, regions: snapshots, measurement: result.measurement, notes }
    })
}

/** Runs an edit's inverse, as one undo step. Refuses if the user changed what the edit made. */
export const revertEdit = async (studio: Studio, edit: Edit): Promise<RevertLaneResult> =>
    withTask(studio, `VibeMIDI: revert ${edit.title}`, async () => {
        let last: RevertLaneResult | null = null
        for (const op of edit.inverse) {
            if (op.op !== "lane.revert") {throw new EditError(`Cannot run ${op.op} as an inverse`)}
            last = await runTyped<RevertLaneResult>(studio, revertLaneScript(op.params))
            if (!last.reverted) {
                throw new EditError(last.reason === "changed"
                    ? "Not reverted: the region was changed after VibeMIDI made it. Use openDAW's undo instead."
                    : `Not reverted: ${last.reason}.`, last)
            }
            const check = await runTyped<ReadRegionsResult>(studio, readRegionsScript([...last.removed, ...last.restored]))
            const gone = check.regions.slice(0, op.params.remove.length).every(r => r === null)
            const back = op.params.restore.every((spec, i) => sameRegion(check.regions[op.params.remove.length + i] ?? null, spec))
            if (!gone || !back) {throw new SilentFailureError("openDAW did not apply the revert. Nothing was changed; try again.", check)}
        }
        if (last === null) {throw new EditError("The edit has no inverse")}
        return last
    })

export { revampFrequency }
