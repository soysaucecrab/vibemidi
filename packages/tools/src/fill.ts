// fill_bars (SPEC M5): fills whole bars of a track so they fit around them, offering three candidates. Each call writes
// one candidate as one undo step; calling again with another candidate replaces it, so the user can listen in turn.

import {
    barSpan, chordName, infill, InfillError, pitchName, runChecks, type InfillCandidate, type InfillNote, type Meter,
} from "@vibemidi/music-core"
import {
    readNotesScript, readPieceScript, readTrackEventsScript, writePieceScript,
    type EventSnapshot, type EventSpec, type PieceInverse, type PieceRegionRead, type ReadNotesResult, type RegionChange, type Studio,
    type TrackEvents, type WritePieceResult,
} from "@vibemidi/studio-link"
import { EditError, newEditId, SilentFailureError, type Edit } from "./shape-sound.ts"
import { applyNoteChanges } from "./transform-notes.ts"

export type FillRequest = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    /** Which candidate to write (1-3). Default 1 */
    readonly candidate?: number
}

export type CandidateView = {
    readonly candidate: number
    readonly strategy: string
    readonly description: string
    readonly notes: number
    readonly range: string | null
    readonly errors: number
    readonly warnings: number
}

export type FillResult = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly key: string | null
    readonly harmony: string
    readonly harmonySource: string
    readonly written: number
    readonly candidates: readonly CandidateView[]
    readonly edit: Edit
}

const REGION_LABEL = "VibeMIDI: fill"

const withTask = async <T>(studio: Studio, title: string, work: () => Promise<T>): Promise<T> => {
    await studio.endTask()
    await studio.beginTask(title)
    try {
        return await work()
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

const specOf = (e: EventSnapshot): EventSpec => ({ position: e.position, duration: e.duration, pitch: e.pitch, velocity: e.velocity, cents: e.cents, playCount: e.playCount })

export const fillBars = async (studio: Studio, request: FillRequest): Promise<FillResult> => {
    const choice = request.candidate ?? 1
    if (![1, 2, 3].includes(choice)) {throw new EditError("candidate must be 1, 2 or 3")}
    let song: ReadNotesResult
    try {
        song = await studio.runScript(readNotesScript({ units: null, from: 0, to: null, limit: 20_000 }), { timeoutMs: 60_000 }) as ReadNotesResult
    } finally {
        await studio.endTask().catch(() => undefined)
    }
    const matching = song.units.filter(u => u.label === request.track)
    if (matching.length === 0) {throw new EditError(`No track named "${request.track}". Tracks: ${song.labels.join(", ")}`)}
    if (matching.length > 1) {throw new EditError(`More than one track is named "${request.track}".`)}
    const meter: Meter = [song.timeSignature.numerator, song.timeSignature.denominator]
    if (request.toBar < request.fromBar) {throw new EditError("to_bar must not be before from_bar")}
    let span
    try {span = barSpan(request.fromBar, request.toBar, meter)} catch (error) {throw new EditError((error as Error).message)}
    const asNotes = (list: readonly { start: number; duration: number; pitch: number; velocity: number }[]): InfillNote[] =>
        list.map(n => ({ start: n.start, duration: n.duration, pitch: n.pitch, velocity: n.velocity }))
    const target = asNotes((matching[0] as typeof matching[number]).notes)
    const others = asNotes(song.units.filter(u => u.label !== request.track).flatMap(u => u.notes))
    let result
    try {
        result = infill({ target, others, from: span.from, to: span.to, meter })
    } catch (error) {
        if (error instanceof InfillError) {throw new EditError(error.message)}
        throw error
    }
    const views: CandidateView[] = result.candidates.map(c => {
        const notes = [...c.notes.map(n => ({ ...n, track: request.track })), ...others.filter(n => n.start < span.to && n.start + n.duration > span.from).map(n => ({ ...n, track: "other" }))]
        const report = runChecks(notes, { meter, style: "popular" })
        const mine = report.issues.filter(i => i.position >= span.from && i.position < span.to)
        const pitches = c.notes.map(n => n.pitch)
        return {
            candidate: c.id, strategy: c.strategy, description: c.description, notes: c.notes.length,
            range: pitches.length === 0 ? null : `${pitchName(Math.min(...pitches))}-${pitchName(Math.max(...pitches))}`,
            errors: mine.filter(i => i.severity === "error").length, warnings: mine.filter(i => i.severity === "warning").length,
        }
    })
    const chosen = result.candidates.find(c => c.id === choice) as InfillCandidate
    if (chosen.notes.length === 0) {throw new EditError(`Candidate ${choice} is empty here; try another`)}

    // where to write: inside a region that covers the bars, or a new region of VibeMIDI's own
    const state = await studio.runScript(readTrackEventsScript(request.track), { timeoutMs: 60_000 }) as TrackEvents
    await studio.endTask().catch(() => undefined)
    const touching = state.regions.filter(r => r.position < span.to && r.position + r.duration > span.from)
    const title = `fill ${request.track} bars ${request.fromBar}-${request.toBar} (candidate ${choice})`
    const range = { from: span.from, to: span.to, track: request.track }
    const own = (r: { readonly position: number; readonly duration: number; readonly label: string }) =>
        r.label === REGION_LABEL && r.position === span.from && r.position + r.duration === span.to
    const covering = touching.find(r => !own(r) && r.position <= span.from && r.position + r.duration >= span.to)
    if (covering !== undefined && touching.length === 1) {
        if (covering.loopDuration !== covering.duration || covering.loopOffset !== 0) {
            throw new EditError("These bars are part of a looping region: filling them would change every repeat. Make the repeats real notes first.")
        }
        const remove = covering.events.filter(e => covering.position + e.position >= span.from && covering.position + e.position < span.to)
        const add: EventSpec[] = chosen.notes.map(n => ({ position: n.start - covering.position, duration: n.duration, pitch: n.pitch, velocity: n.velocity, cents: 0, playCount: 1 }))
        const change: RegionChange = { regionUuid: covering.uuid, remove, add }
        const { added } = await applyNoteChanges(studio, `VibeMIDI: ${title}`, [change])
        const edit: Edit = {
            id: newEditId(), title, kind: "notes", range,
            ops: [{ op: "notes.apply", params: [change] }],
            inverse: [{ op: "notes.revert", params: [{ regionUuid: covering.uuid, remove: added[0] ?? [], add: remove.map(specOf) }] }],
        }
        return summary(request, result, views, choice, edit)
    }
    if (!touching.every(own)) {
        throw new EditError(`Bars ${request.fromBar}-${request.toBar} of "${request.track}" are only partly inside a region. Join or extend the region in openDAW first.`)
    }
    // no region there (or VibeMIDI's own fill region): write a region of our own
    const spec = {
        from: span.from, to: span.to, regionLabel: REGION_LABEL,
        tracks: [{ label: request.track, patch: "keys" as const, notes: chosen.notes, volume: null }],
        markers: [], tempo: null, loop: null,
    }
    const written = await withTask(studio, `VibeMIDI: ${title}`, async () => {
        const out = await studio.runScript(writePieceScript(spec), { timeoutMs: 60_000 }) as WritePieceResult
        if (!out.written) {throw new EditError(`Not written: ${out.reason} (${out.track}).`, out)}
        const back = await studio.runScript(readPieceScript({ from: span.from, regionLabel: REGION_LABEL, tracks: [request.track] }), { timeoutMs: 60_000 }) as { tracks: PieceRegionRead[] }
        if ((back.tracks[0]?.notes?.length ?? -1) !== chosen.notes.length) {
            throw new SilentFailureError("openDAW did not take the notes. Check the project and try again.", back)
        }
        return out
    })
    const inverse: PieceInverse = {
        regionLabel: REGION_LABEL, from: span.from,
        tracks: written.tracks.map(t => ({ label: t.label, region: t.region, notes: t.notes, restore: t.replaced, automation: null })),
        created: written.created, markers: [], tempo: null, duration: written.duration, loop: null,
    }
    const edit: Edit = {
        id: newEditId(), title, kind: "notes", range,
        ops: [{ op: "piece.write", params: { regionLabel: REGION_LABEL, from: span.from, to: span.to, tracks: [request.track] } }],
        inverse: [{ op: "piece.revert", params: inverse }],
    }
    return summary(request, result, views, choice, edit)
}

const summary = (request: FillRequest, result: ReturnType<typeof infill>, candidates: readonly CandidateView[], choice: number, edit: Edit): FillResult => ({
    track: request.track, fromBar: request.fromBar, toBar: request.toBar,
    key: result.key === null ? null : `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][result.key.tonic]} ${result.key.mode}`,
    harmony: result.harmony.map(s => chordName(s)).join(" "),
    harmonySource: result.harmonySource,
    written: choice, candidates, edit,
})
