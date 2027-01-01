import { findEntry, resolveAmount, type Expectation, type RequestKind } from "@vibemidi/music-core"
import {
    applyAutomationScript,
    creationProps,
    readAutomationScript,
    readRegionsScript,
    revertAutomationScript,
    type ApplyAutomationParams,
    type ApplyAutomationResult,
    type AutomationState,
    type ReadRegionsResult,
    type RegionChange,
    type RegionSnapshot,
    type RegionSpec,
    type RevertAutomationParams,
    type RevertAutomationResult,
    type SegmentMeasurement,
    type Studio,
    type StudioScript,
    UserCancelledError,
    type MixerState,
    type PieceInverse,
    type Violation,
} from "@vibemidi/studio-link"
import { expandRecipe, planMeasure, planRecipe, PlanError, recipeRefs, type Change, type MeasureOptions } from "./recipe-plan.ts"

export type Op =
    | { readonly op: "automation.apply"; readonly params: Omit<ApplyAutomationParams, "measure"> }
    | { readonly op: "automation.revert"; readonly params: RevertAutomationParams }
    | { readonly op: "notes.apply"; readonly params: readonly RegionChange[] }
    | { readonly op: "notes.revert"; readonly params: readonly RegionChange[] }
    | { readonly op: "piece.write"; readonly params: { readonly regionLabel: string; readonly from: number; readonly to: number; readonly tracks: readonly string[] } }
    | { readonly op: "piece.revert"; readonly params: PieceInverse }
    | { readonly op: "mixer.set"; readonly params: { readonly uuid: string; readonly track: string; readonly expect: MixerState; readonly set: Partial<MixerState> } }
    | { readonly op: "track.add"; readonly params: { readonly label: string; readonly patch: string } }
    | { readonly op: "track.remove"; readonly params: { readonly uuid: string; readonly label: string } }

export type Edit = {
    readonly id: string
    /** Shown in openDAW's undo history */
    readonly title: string
    readonly kind: RequestKind | "compose"
    readonly range: { readonly from: number; readonly to: number; readonly track: string }
    readonly ops: readonly Op[]
    readonly inverse: readonly Op[]
    /** The devices the edit lives on, for before/after comparison */
    readonly targets?: { readonly deviceUuids: readonly string[] }
    /** An edit made of several: reverted last first (its own ops and inverse only list theirs, for display) */
    readonly parts?: readonly Edit[]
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
    readonly amount: number
    /** What moved, in each parameter's unit */
    readonly changes: readonly Change[]
    readonly regions: readonly RegionSnapshot[]
    readonly measurement: readonly SegmentMeasurement[] | null
    readonly notes: readonly string[]
}

let editCounter = 0
export const newEditId = (): string => `edit-${Date.now().toString(36)}-${(++editCounter).toString(36)}`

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

const BAND_NAMES = ["20-250 Hz", "250 Hz-1 kHz", "1-4 kHz", "4-20 kHz"]

const describeViolations = (violations: readonly Violation[]): string =>
    violations.map(v => `${v.segment} ${v.metric === "side" ? "stereo side" : BAND_NAMES[v.metric]}: ${v.before} -> ${v.after} dB`).join(", ")

const refusal = (result: Extract<ApplyAutomationResult, { applied: false }>): EditError => {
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

/** A rise in spikiness this large inside the range is worth listening for (SPEC 9 regression 3). */
const CLICK_RISE_DB = 6

/** Clicks or ticks: the requested range got much spikier than it was. */
export const clickNotes = (measurement: readonly SegmentMeasurement[]): string[] => {
    const inside = measurement.find(segment => !segment.guard)
    const before = inside?.before.clickDb, after = inside?.after.clickDb
    if (before === undefined || after === undefined || before === null || after === null || after - before < CLICK_RISE_DB) {return []}
    return [`Sharp transients rose by ${(after - before).toFixed(1)} dB inside the range: listen for clicks or ticking.`]
}

/** Below this a change counts as no change. */
const SIGNIFICANT_DB = 0.5

const metricChange = (segment: SegmentMeasurement, expectation: Exclude<Expectation, { metric: "difference" }>): number | null => {
    const { before, after } = segment
    if (expectation.metric === "band") {
        const a = before.bandsDb?.[expectation.band], b = after.bandsDb?.[expectation.band]
        return a === undefined || b === undefined ? null : b - a
    }
    const a = expectation.metric === "level" ? before.rmsDb : before.sideDb
    const b = expectation.metric === "level" ? after.rmsDb : after.sideDb
    return a === null || b === null ? null : b - a
}

const describeMetric = (expectation: Exclude<Expectation, { metric: "difference" }>): string =>
    expectation.metric === "band" ? BAND_NAMES[expectation.band] as string : expectation.metric === "level" ? "overall level" : "stereo side signal"

/** Compares the measured change inside the range with what the recipe expects. Disagreement is reported, not hidden. */
export const expectationNotes = (
    measurement: readonly SegmentMeasurement[], expectations: readonly Expectation[], floorDb: number,
): string[] => {
    const inside = measurement.find(segment => !segment.guard)
    if (inside === undefined || !audible(inside.before.bandsDb, floorDb)) {return []}
    return expectations.flatMap(expectation => {
        if (expectation.metric === "difference") {
            if (inside.differenceDb === null) {return ["Could not compare the renders inside the range."]}
            return inside.differenceDb >= expectation.atLeastDb ? []
                : [`Expected an audible change inside the range, but the renders differ by only ${inside.differenceDb.toFixed(1)} dB.`]
        }
        const change = metricChange(inside, expectation)
        if (change === null) {return [`Could not measure the ${describeMetric(expectation)} inside the range.`]}
        const wanted = expectation.direction === "up" ? change >= SIGNIFICANT_DB : change <= -SIGNIFICANT_DB
        if (wanted) {return []}
        const hint = expectation.metric === "side" && Math.abs(change) < SIGNIFICANT_DB
            ? " The track may be mono, so stereo width has nothing to work on." : ""
        return [`Expected the ${describeMetric(expectation)} to go ${expectation.direction}, measured ${change.toFixed(1)} dB.${hint}`]
    })
}

const formatValue = (value: number, unit: string): string => {
    if (value === Number.NEGATIVE_INFINITY) {return "off"}
    const rounded = Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100
    return unit === "" ? String(rounded) : `${rounded} ${unit}`
}

/** "Revamp lowPass.frequency 20000 Hz -> 733 Hz; ..." */
export const describeChanges = (changes: readonly Change[]): string =>
    changes.map(c => `${c.device} ${c.parameter} ${formatValue(c.rest, c.unit)} -> ${formatValue(c.value, c.unit)}`).join("; ")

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

/** Applies a recipe from the vocabulary to whole bars of one track, as one undo step in openDAW. */
export const shapeSound = async (studio: Studio, request: ShapeSoundRequest): Promise<ShapeSoundResult> => {
    const entry = findEntry(request.recipe)
    if (entry === null) {throw new EditError(`Unknown recipe "${request.recipe}"`)}
    const amount = resolveAmount(entry, request.amount)
    const refs = recipeRefs(entry)
    const state = await runTyped<AutomationState>(studio, readAutomationScript({ unitLabel: request.track, ...refs }))
    if (state.unitCount === 0) {
        throw new EditError(`No track named "${request.track}". Tracks: ${state.labels.join(", ")}`)
    }
    if (state.unitCount > 1 || state.unit === null) {
        throw new EditError(`${state.unitCount} tracks are named "${request.track}". Rename one so the request is clear.`)
    }
    state.devices.forEach((device, i) => {
        if (device.count > 1) {
            throw new EditError(`"${request.track}" has ${device.count} devices labelled "${refs.devices[i]?.label}". Remove the extra ones first.`)
        }
    })
    let plan
    try {
        plan = planRecipe(state, entry, { fromBar: request.fromBar, toBar: request.toBar, amount })
    } catch (error) {
        if (error instanceof PlanError || error instanceof RangeError) {throw new EditError(error.message)}
        throw error
    }
    const notes: string[] = []
    const measure = request.measure === false ? null : planMeasure(state, plan, request.measureOptions)
    if (request.measure !== false && measure === null) {notes.push("Tempo changes in the song: skipped the before/after measurement.")}
    const expanded = expandRecipe(entry)
    const applyParams: Omit<ApplyAutomationParams, "measure"> = {
        unitUuid: state.unit.uuid,
        devices: expanded.devices.map((device, i) => ({
            uuid: state.devices[i]?.state?.uuid ?? null,
            key: device.key,
            props: device.key === "Composite" || device.key === "Entry" ? device.props : creationProps(device.key, { ...device.props, label: device.label }),
            ...(device.entries === undefined ? {} : { entries: device.entries }),
            ...(device.within === undefined ? {} : { within: device.within }),
            ...(device.entryOf === undefined ? {} : { entryOf: device.entryOf }),
        })),
        lanes: expanded.moves.map((move, i) => ({
            device: move.device,
            parameter: move.parameter,
            trackUuid: state.lanes[i]?.trackUuid ?? null,
            remove: plan.lanes[i]?.remove ?? [],
            add: plan.lanes[i]?.add ?? [],
        })),
    }
    const title = `${entry.id} ${request.track} bars ${request.fromBar}-${request.toBar}`
    const applied = await withTask(studio, `VibeMIDI: ${title}`, async () => {
        const result = await runTyped<ApplyAutomationResult>(studio, applyAutomationScript({ ...applyParams, measure }))
        if (!result.applied) {throw refusal(result)}
        const added = result.lanes.flatMap(lane => lane.added)
        const removed = plan.lanes.flatMap(lane => lane.remove.map(r => r.uuid))
        let check: ReadRegionsResult
        try {
            check = await runTyped<ReadRegionsResult>(studio, readRegionsScript([...added, ...removed]))
        } catch (error) {
            if (error instanceof UserCancelledError) {
                throw new UserCancelledError(`Cancelled after openDAW took the change (${title}); it was not checked. `
                    + "One undo in openDAW removes it.")
            }
            throw error
        }
        const expected = plan.lanes.flatMap(lane => lane.add)
        const readAdded = check.regions.slice(0, added.length)
        const leftovers = check.regions.slice(added.length).filter(r => r !== null)
        if (readAdded.length !== expected.length || !expected.every((spec, i) => sameRegion(readAdded[i] ?? null, spec))
            || leftovers.length > 0) {
            throw new SilentFailureError(
                "openDAW did not apply the change, although it reported success. This happens when the song is edited "
                + "while VibeMIDI works. Nothing was changed; try again.", { result, check })
        }
        const snapshots = readAdded as RegionSnapshot[]
        let offset = 0
        const inverse: RevertAutomationParams = {
            lanes: result.lanes.map((lane, i) => {
                const mine = snapshots.slice(offset, offset + lane.added.length)
                offset += lane.added.length
                return {
                    trackUuid: lane.trackUuid,
                    remove: mine,
                    restore: (plan.lanes[i]?.remove ?? []).map(({ position, duration, label, events }) => ({ position, duration, label, events })),
                    removeTrackIfEmpty: lane.created,
                }
            }),
            removeDevices: result.devices.filter(d => d.created).map(d => d.uuid),
        }
        const edit: Edit = {
            id: newEditId(),
            title,
            kind: entry.kind,
            range: { from: plan.range.from, to: plan.range.to, track: request.track },
            ops: [{ op: "automation.apply", params: applyParams }],
            inverse: [{ op: "automation.revert", params: inverse }],
            // compare switches whole devices on the unit: a switch recipe's Composite, never an entry or an inner device
            targets: { deviceUuids: result.devices.filter((_, i) => expanded.devices[i]?.within === undefined && expanded.devices[i]?.entryOf === undefined).map(d => d.uuid) },
        }
        if (measure !== null && result.measurement !== null) {
            notes.push(...measurementNotes(result.measurement, measure.floorDb))
            notes.push(...expectationNotes(result.measurement, entry.recipe.expect, measure.floorDb))
            notes.push(...clickNotes(result.measurement))
        }
        return { edit, amount, changes: plan.changes, regions: snapshots, measurement: result.measurement, notes }
    })
    // louder: check that it does not bury the other tracks there (SPEC 9 regression 4)
    if (entry.id === "louder" && request.measure !== false) {
        const { balanceNotes, trackBalance } = await import("./mixer.ts")
        notes.push(...balanceNotes(await trackBalance(studio, request.fromBar, request.toBar), request.track))
    }
    return applied
}

export type RevertResult = RevertAutomationResult | { readonly reverted: true; readonly notes: true }

/** Runs an edit's inverse, as one undo step. Refuses if the user changed what the edit made. */
export const revertEdit = async (studio: Studio, edit: Edit): Promise<RevertResult> => {
    if (edit.parts !== undefined && edit.parts.length > 0) {
        for (const part of [...edit.parts].reverse()) {await revertEdit(studio, part)}
        return { reverted: true, notes: true }
    }
    const mixer = edit.inverse.find(op => op.op === "mixer.set")
    if (mixer !== undefined && mixer.op === "mixer.set") {
        const { applyMixer } = await import("./mixer.ts")
        await applyMixer(studio, `VibeMIDI: revert ${edit.title}`, mixer.params.uuid, mixer.params.expect, mixer.params.set, mixer.params.track)
        return { reverted: true, notes: true }
    }
    const track = edit.inverse.find(op => op.op === "track.remove")
    if (track !== undefined && track.op === "track.remove") {
        const { removeTrack } = await import("./mixer.ts")
        await removeTrack(studio, edit.title, track.params.uuid, track.params.label)
        return { reverted: true, notes: true }
    }
    const piece = edit.inverse.find(op => op.op === "piece.revert")
    if (piece !== undefined && piece.op === "piece.revert") {
        const { revertPiece } = await import("./compose.ts")
        await revertPiece(studio, edit.title, piece.params)
        return { reverted: true, notes: true }
    }
    const notes = edit.inverse.find(op => op.op === "notes.revert")
    if (notes !== undefined && notes.op === "notes.revert") {
        const { applyNoteChanges } = await import("./transform-notes.ts")
        try {
            await applyNoteChanges(studio, `VibeMIDI: revert ${edit.title}`, notes.params)
        } catch (error) {
            if (error instanceof EditError && !(error instanceof SilentFailureError) && error.message.includes("changed while")) {
                throw new EditError("Not reverted: the notes were changed after VibeMIDI made them. Use openDAW's undo instead.", error.details)
            }
            throw error
        }
        // a performance also drew a volume curve
        const curves = edit.inverse.filter(op => op.op === "automation.revert")
        if (curves.length > 0) {await revertAutomation(studio, { ...edit, inverse: curves })}
        return { reverted: true, notes: true }
    }
    return revertAutomation(studio, edit)
}

const revertAutomation = async (studio: Studio, edit: Edit): Promise<RevertAutomationResult> =>
    withTask(studio, `VibeMIDI: revert ${edit.title}`, async () => {
        let last: RevertAutomationResult | null = null
        for (const op of edit.inverse) {
            if (op.op !== "automation.revert") {throw new EditError(`Cannot run ${op.op} as an inverse`)}
            last = await runTyped<RevertAutomationResult>(studio, revertAutomationScript(op.params))
            if (!last.reverted) {
                throw new EditError(last.reason === "changed"
                    ? "Not reverted: a region was changed after VibeMIDI made it. Use openDAW's undo instead."
                    : `Not reverted: ${last.reason}.`, last)
            }
            const removed = last.lanes.flatMap(lane => lane.removed)
            const restored = last.lanes.flatMap(lane => lane.restored)
            const check = await runTyped<ReadRegionsResult>(studio, readRegionsScript([...removed, ...restored]))
            const gone = check.regions.slice(0, removed.length).every(r => r === null)
            const wanted = op.params.lanes.flatMap(lane => lane.restore)
            const back = wanted.every((spec, i) => sameRegion(check.regions[removed.length + i] ?? null, spec))
            if (!gone || !back) {throw new SilentFailureError("openDAW did not apply the revert. Nothing was changed; try again.", check)}
        }
        if (last === null) {throw new EditError("The edit has no inverse")}
        return last
    })
