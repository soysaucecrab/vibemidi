// Writing notes into whole bars of one track, shared by fill_bars and write_notes: inside a region that covers the
// bars (only the notes starting there are touched), or in a region of VibeMIDI's own where there is none.

import { barSpan, parsePitch, QUARTER, runChecks, type CheckIssue, type Meter } from "@vibemidi/music-core"
import {
    readNotesScript, readPieceScript, readTrackEventsScript, writePieceScript,
    type EventSnapshot, type EventSpec, type PieceInverse, type PieceNote, type PieceRegionRead, type ReadNotesResult, type RegionChange,
    type Studio, type TrackEvents, type WritePieceResult,
} from "@vibemidi/studio-link"
import { EditError, newEditId, SilentFailureError, type Edit } from "./shape-sound.ts"
import { applyNoteChanges } from "./transform-notes.ts"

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

export type WriteInBars = {
    readonly track: string
    readonly span: { readonly from: number; readonly to: number }
    readonly bars: string
    readonly notes: readonly PieceNote[]
    /** Replace the notes that start in the bars, or add to them */
    readonly replace: boolean
    readonly title: string
    readonly regionLabel: string
}

export const writeNotesInBars = async (studio: Studio, request: WriteInBars): Promise<Edit> => {
    const { span, title, regionLabel } = request
    const state = await studio.runScript(readTrackEventsScript(request.track), { timeoutMs: 60_000 }) as TrackEvents
    await studio.endTask().catch(() => undefined)
    if (state.unitCount === 0) {throw new EditError(`No track named "${request.track}". Tracks: ${state.labels.join(", ")}`)}
    if (state.unitCount > 1) {throw new EditError(`${state.unitCount} tracks are named "${request.track}".`)}
    const touching = state.regions.filter(r => r.position < span.to && r.position + r.duration > span.from)
    const range = { from: span.from, to: span.to, track: request.track }
    const own = (r: { readonly position: number; readonly duration: number; readonly label: string }) =>
        r.label === regionLabel && r.position === span.from && r.position + r.duration === span.to
    const covering = touching.find(r => !own(r) && r.position <= span.from && r.position + r.duration >= span.to)
    if (covering !== undefined && touching.length === 1) {
        if (covering.loopDuration !== covering.duration || covering.loopOffset !== 0) {
            throw new EditError("These bars are part of a looping region: writing them would change every repeat. Make the repeats real notes first.")
        }
        const remove = request.replace ? covering.events.filter(e => covering.position + e.position >= span.from && covering.position + e.position < span.to) : []
        const add: EventSpec[] = request.notes.map(n => ({ position: n.start - covering.position, duration: n.duration, pitch: n.pitch, velocity: n.velocity, cents: 0, playCount: 1 }))
        const change: RegionChange = { regionUuid: covering.uuid, remove, add }
        const { added } = await applyNoteChanges(studio, `VibeMIDI: ${title}`, [change])
        return {
            id: newEditId(), title, kind: "notes", range,
            ops: [{ op: "notes.apply", params: [change] }],
            inverse: [{ op: "notes.revert", params: [{ regionUuid: covering.uuid, remove: added[0] ?? [], add: remove.map(specOf) }] }],
        }
    }
    if (!touching.every(own)) {
        throw new EditError(`Bars ${request.bars} of "${request.track}" are only partly inside a region. Join or extend the region in openDAW first.`)
    }
    // no region there, or VibeMIDI's own: a region of our own (adding keeps the notes already in it)
    const kept: PieceNote[] = request.replace ? [] : touching.flatMap(r => r.events.map(e => ({ start: r.position + e.position, duration: e.duration, pitch: e.pitch, velocity: e.velocity })))
    const notes = [...kept, ...request.notes]
    const spec = {
        from: span.from, to: span.to, regionLabel,
        tracks: [{ label: request.track, patch: "keys" as const, notes, volume: null }],
        markers: [], tempo: null, loop: null,
    }
    const written = await withTask(studio, `VibeMIDI: ${title}`, async () => {
        const out = await studio.runScript(writePieceScript(spec), { timeoutMs: 60_000 }) as WritePieceResult
        if (!out.written) {throw new EditError(`Not written: ${out.reason} (${out.track}).`, out)}
        const back = await studio.runScript(readPieceScript({ from: span.from, regionLabel, tracks: [request.track] }), { timeoutMs: 60_000 }) as { tracks: PieceRegionRead[] }
        if ((back.tracks[0]?.notes?.length ?? -1) !== notes.length) {
            throw new SilentFailureError("openDAW did not take the notes. Check the project and try again.", back)
        }
        return out
    })
    const inverse: PieceInverse = {
        regionLabel, from: span.from,
        tracks: written.tracks.map(t => ({ label: t.label, region: t.region, notes: t.notes, restore: t.replaced, automation: null })),
        created: written.created, markers: [], tempo: null, duration: written.duration, loop: null,
    }
    return {
        id: newEditId(), title, kind: "notes", range,
        ops: [{ op: "piece.write", params: { regionLabel, from: span.from, to: span.to, tracks: [request.track] } }],
        inverse: [{ op: "piece.revert", params: inverse }],
    }
}

export type NoteInput = {
    /** 1-based bar and beat (fractional for offbeats), as read_notes shows them */
    readonly bar: number
    readonly beat: number
    /** "C4", "F#3" or a MIDI number */
    readonly pitch: string | number
    /** Length in beats of the time signature */
    readonly beats: number
    readonly velocity?: number
}

export type WriteNotesRequest = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly mode: "replace" | "add"
    readonly notes: readonly NoteInput[]
}

export type WriteNotesResult = {
    readonly edit: Edit
    readonly written: number
    readonly issues: readonly Pick<CheckIssue, "check" | "severity" | "bar" | "beat" | "message">[]
}

/** Writes the given notes into whole bars of a track, as one undo step, and checks them against the other tracks. */
export const writeNotes = async (studio: Studio, request: WriteNotesRequest): Promise<WriteNotesResult> => {
    if (request.toBar < request.fromBar) {throw new EditError("to_bar must not be before from_bar")}
    const song = await studio.runScript(readNotesScript({ units: null, from: 0, to: null, limit: 20_000 }), { timeoutMs: 60_000 }) as ReadNotesResult
    await studio.endTask().catch(() => undefined)
    const meter: Meter = [song.timeSignature.numerator, song.timeSignature.denominator]
    let span
    try {span = barSpan(request.fromBar, request.toBar, meter)} catch (error) {throw new EditError((error as Error).message)}
    const beat = QUARTER * 4 / meter[1]
    const bar = beat * meter[0]
    const problems: string[] = []
    const notes: PieceNote[] = request.notes.flatMap((n, i) => {
        let pitch: number
        try {pitch = typeof n.pitch === "number" ? n.pitch : parsePitch(n.pitch)} catch (error) {problems.push(`note ${i + 1}: ${(error as Error).message}`); return []}
        const start = Math.round((n.bar - 1) * bar + (n.beat - 1) * beat)
        const duration = Math.round(n.beats * beat)
        if (!(pitch >= 0 && pitch <= 127)) {problems.push(`note ${i + 1}: pitch ${pitch} is outside 0-127`)}
        if (start < span.from || start >= span.to) {problems.push(`note ${i + 1}: bar ${n.bar} beat ${n.beat} is outside bars ${request.fromBar}-${request.toBar}`)}
        if (!(duration > 0)) {problems.push(`note ${i + 1}: length must be more than 0 beats`)}
        const velocity = n.velocity ?? 0.8
        if (!(velocity >= 0 && velocity <= 1)) {problems.push(`note ${i + 1}: velocity must be 0 to 1`)}
        return [{ start, duration: Math.max(1, Math.min(duration, span.to - start)), pitch, velocity }]
    })
    if (problems.length > 0) {throw new EditError(`Not written:\n- ${problems.join("\n- ")}`)}
    if (notes.length === 0) {throw new EditError("No notes to write")}
    const bars = `${request.fromBar}-${request.toBar}`
    const edit = await writeNotesInBars(studio, {
        track: request.track, span, bars, notes, replace: request.mode === "replace",
        title: `${request.mode === "replace" ? "write" : "add"} notes ${request.track} bars ${bars}`, regionLabel: "VibeMIDI: notes",
    })
    const others = song.units.filter(u => u.label !== request.track).flatMap(u => u.notes.filter(n => n.start < span.to && n.start + n.duration > span.from).map(n => ({ ...n, track: u.label })))
    const report = runChecks([...notes.map(n => ({ ...n, track: request.track })), ...others], { meter, style: "popular" })
    const issues = report.issues.filter(i => i.position >= span.from && i.position < span.to).slice(0, 20)
        .map(({ check, severity, bar: b, beat: t, message }) => ({ check, severity, bar: b, beat: t, message }))
    return { edit, written: notes.length, issues }
}
