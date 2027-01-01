// Note edits: read the track's regions, apply a music-core transform to the notes that start inside the bars,
// write the difference as one openDAW task, read it back, and keep the inverse.

import {
    applyNoteOp,
    barSpan,
    NOTE_OPS,
    removeOverlaps,
    TransformError,
    type EditableNote,
    type Meter,
    type NoteOp,
} from "@vibemidi/music-core"
import {
    applyNoteChangesScript,
    readRegionEventsScript,
    readTrackEventsScript,
    type ApplyNotesResult,
    type EventSnapshot,
    type EventSpec,
    type RegionChange,
    type Studio,
    type TrackEvents,
    UserCancelledError,
} from "@vibemidi/studio-link"
import { EditError, SilentFailureError, type Edit } from "./shape-sound.ts"

export type TransformRequest = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly op: NoteOp
    readonly amount?: number
}

export type TransformResult = {
    readonly edit: Edit
    readonly op: NoteOp
    readonly amount: number
    readonly before: { readonly notes: number; readonly notesPerBar: number }
    readonly after: { readonly notes: number; readonly notesPerBar: number }
    readonly removed: number
    readonly added: number
    readonly changed: number
    /** How the changed notes changed, e.g. "14 lengthened" */
    readonly changes: string
}

let counter = 0
const newEditId = (): string => `edit-${Date.now().toString(36)}-n${(++counter).toString(36)}`

const specOf = (snapshot: EventSnapshot): EventSpec => ({
    position: snapshot.position, duration: snapshot.duration, pitch: snapshot.pitch,
    velocity: snapshot.velocity, cents: snapshot.cents, playCount: snapshot.playCount,
})

const sameSpec = (a: EventSpec, b: EventSpec): boolean =>
    a.position === b.position && a.duration === b.duration && a.pitch === b.pitch
    && Math.abs(a.velocity - b.velocity) < 1e-4 && a.cents === b.cents && a.playCount === b.playCount

const withTask = async <T>(studio: Studio, title: string, work: () => Promise<T>): Promise<T> => {
    await studio.endTask()
    await studio.beginTask(title)
    try {
        return await work()
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

const readState = async (studio: Studio, track: string): Promise<TrackEvents> => {
    const state = await studio.runScript(readTrackEventsScript(track), { timeoutMs: 60_000 }) as TrackEvents
    if (state.unitCount === 0) {throw new EditError(`No track named "${track}". Tracks: ${state.labels.join(", ")}`)}
    if (state.unitCount > 1 || state.unit === null) {throw new EditError(`${state.unitCount} tracks are named "${track}". Rename one so the request is clear.`)}
    return state
}

/** Applies region changes as one task, then reads the regions back and checks every note. */
export const applyNoteChanges = async (studio: Studio, title: string, changes: readonly RegionChange[]): Promise<{ added: EventSnapshot[][] }> =>
    withTask(studio, title, async () => {
        const result = await studio.runScript(applyNoteChangesScript(changes), { timeoutMs: 60_000 }) as ApplyNotesResult
        if (!result.applied) {
            throw new EditError(result.reason === "changed"
                ? "Not applied: the notes changed while VibeMIDI was planning. Nothing was changed; try again."
                : `Not applied: ${result.reason}.`, result)
        }
        let check: { regions: (EventSnapshot[] | null)[] }
        try {
            check = await studio.runScript(readRegionEventsScript(changes.map(c => c.regionUuid))) as { regions: (EventSnapshot[] | null)[] }
        } catch (error) {
            if (error instanceof UserCancelledError) {
                throw new UserCancelledError(`Cancelled after openDAW took the change (${title}); it was not checked. One undo in openDAW removes it.`)
            }
            throw error
        }
        const added = changes.map((change, i) => {
            const events = check.regions[i] ?? []
            const ids = result.added[i] ?? []
            const removedIds = result.removed[i] ?? []
            const found = ids.map(id => events.find(e => e.uuid === id))
            const intact = found.every((e, j) => e !== undefined && sameSpec(e, change.add[j] as EventSpec))
            const gone = removedIds.every(id => !events.some(e => e.uuid === id))
            if (!intact || !gone || check.regions[i] === null) {
                throw new SilentFailureError(
                    "openDAW did not apply the change, although it reported success. This happens when the song is edited "
                    + "while VibeMIDI works. Nothing was changed; try again.", { result, check })
            }
            return found as EventSnapshot[]
        })
        return { added }
    })

export type RewriteContext = { readonly meter: Meter; readonly bpm: number; readonly span: { readonly from: number; readonly to: number } }

export type RewriteResult = Omit<TransformResult, "op" | "amount"> & { readonly context: RewriteContext; readonly unitUuid: string }

/**
 * Rewrites the notes of one track that start inside whole bars with `plan`, keeping each note in its region and inside
 * the bars, as one undo step that is read back.
 */
export const rewriteNotes = async (
    studio: Studio, request: { readonly track: string; readonly fromBar: number; readonly toBar: number },
    label: string, kind: Edit["kind"], plan: (notes: readonly EditableNote[], context: RewriteContext) => EditableNote[],
): Promise<RewriteResult> => {
    const state = await readState(studio, request.track)
    await studio.endTask().catch(() => undefined)
    const meter: Meter = [state.timeSignature.numerator, state.timeSignature.denominator]
    if (request.toBar < request.fromBar) {throw new EditError("to_bar must not be before from_bar")}
    let span
    try {
        span = barSpan(request.fromBar, request.toBar, meter)
    } catch (error) {
        throw new EditError(error instanceof Error ? error.message : String(error))
    }
    const touched = state.regions.filter(r => r.position < span.to && r.position + r.duration > span.from)
    const looping = touched.find(r => r.loopDuration !== r.duration || r.loopOffset !== 0)
    if (looping !== undefined) {
        throw new EditError("These bars are part of a looping region: changing them would change every repeat. "
            + "Make the repeats real notes (or shorten the loop) in openDAW first.")
    }
    // editable notes: those that start inside the bars, keyed region:event
    const origin = new Map<string, { region: string; snapshot: EventSnapshot; regionStart: number; regionEnd: number }>()
    const notes: EditableNote[] = []
    for (const region of touched) {
        for (const event of region.events) {
            const start = region.position + event.position
            if (start < span.from || start >= span.to) {continue}
            const id = `${region.uuid}:${event.uuid}`
            origin.set(id, { region: region.uuid, snapshot: event, regionStart: region.position, regionEnd: region.position + region.duration })
            notes.push({ id, start, duration: event.duration, pitch: event.pitch, velocity: event.velocity })
        }
    }
    if (notes.length === 0) {throw new EditError(`"${request.track}" has no notes starting in bars ${request.fromBar}-${request.toBar}`)}
    const context: RewriteContext = { meter, bpm: state.bpm, span }
    let result: EditableNote[]
    try {
        result = removeOverlaps(plan(notes, context))
    } catch (error) {
        if (error instanceof TransformError) {throw new EditError(error.message)}
        throw error
    }
    // keep every note in its own region and inside the bars
    const changes = new Map<string, { remove: EventSnapshot[]; add: EventSpec[] }>()
    const changeFor = (region: string) => {
        const existing = changes.get(region)
        if (existing) {return existing}
        const created = { remove: [] as EventSnapshot[], add: [] as EventSpec[] }
        changes.set(region, created)
        return created
    }
    const kept = new Map(result.map(n => [n.id, n]))
    let removed = 0, changed = 0
    const how = { lengthened: 0, shortened: 0, moved: 0, transposed: 0, louder: 0, softer: 0 }
    for (const [id, source] of origin) {
        const next = kept.get(id)
        if (next === undefined) {
            changeFor(source.region).remove.push(source.snapshot)
            removed++
            continue
        }
        const start = Math.min(Math.max(next.start, source.regionStart, span.from), span.to - 1)
        const duration = Math.max(1, Math.min(next.duration, source.regionEnd - start))
        const spec: EventSpec = {
            position: start - source.regionStart, duration, pitch: next.pitch, velocity: next.velocity,
            cents: source.snapshot.cents, playCount: source.snapshot.playCount,
        }
        if (!sameSpec(spec, specOf(source.snapshot))) {
            const was = source.snapshot
            if (spec.duration > was.duration) {how.lengthened++} else if (spec.duration < was.duration) {how.shortened++}
            if (spec.position !== was.position) {how.moved++}
            if (spec.pitch !== was.pitch) {how.transposed++}
            if (spec.velocity > was.velocity + 1e-4) {how.louder++} else if (spec.velocity < was.velocity - 1e-4) {how.softer++}
            const change = changeFor(source.region)
            change.remove.push(source.snapshot)
            change.add.push(spec)
            changed++
        }
    }
    const regionChanges: RegionChange[] = [...changes].map(([regionUuid, c]) => ({ regionUuid, remove: c.remove, add: c.add }))
    if (regionChanges.length === 0) {throw new EditError(`Nothing to change: ${label} leaves these notes as they are.`)}
    const title = `${label.split(" at ")[0]} ${request.track} bars ${request.fromBar}-${request.toBar}`
    const { added } = await applyNoteChanges(studio, `VibeMIDI: ${title}`, regionChanges)
    const bars = request.toBar - request.fromBar + 1
    const after = notes.length - removed
    const edit: Edit = {
        id: newEditId(),
        title,
        kind,
        range: { from: span.from, to: span.to, track: request.track },
        ops: [{ op: "notes.apply", params: regionChanges }],
        inverse: [{
            op: "notes.revert",
            params: regionChanges.map((change, i) => ({
                regionUuid: change.regionUuid,
                remove: added[i] ?? [],
                add: change.remove.map(specOf),
            })),
        }],
    }
    return {
        edit,
        context,
        unitUuid: (state.unit as { uuid: string }).uuid,
        before: { notes: notes.length, notesPerBar: Math.round(10 * notes.length / bars) / 10 },
        after: { notes: after, notesPerBar: Math.round(10 * after / bars) / 10 },
        removed,
        added: added.reduce((s, list) => s + list.length, 0) - changed,
        changed,
        changes: Object.entries(how).filter(([, n]) => n > 0).map(([what, n]) => `${n} ${what}`).join(", ") || "none",
    }
}

/** Applies a note operation from NOTE_OPS to the notes of one track that start inside whole bars. */
export const transformNotes = async (studio: Studio, request: TransformRequest): Promise<TransformResult> => {
    const info = NOTE_OPS[request.op]
    if (info === undefined) {throw new EditError(`Unknown note operation "${request.op}"`)}
    const amount = request.amount ?? info.defaultAmount
    const r = await rewriteNotes(studio, request, `${request.op} at ${amount}`, info.kind,
        (notes, { meter }) => applyNoteOp(notes, request.op, amount, meter))
    return { edit: r.edit, op: request.op, amount, before: r.before, after: r.after, removed: r.removed, added: r.added, changed: r.changed, changes: r.changes }
}
