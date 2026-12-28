// fill_bars (SPEC M5): fills whole bars of a track so they fit around them, offering three candidates. Each call writes
// one candidate as one undo step; calling again with another candidate replaces it, so the user can listen in turn.

import {
    barSpan, chordName, infill, InfillError, pitchName, runChecks, type InfillCandidate, type InfillNote, type Meter,
} from "@vibemidi/music-core"
import { readNotesScript, type ReadNotesResult, type Studio } from "@vibemidi/studio-link"
import { EditError, type Edit } from "./shape-sound.ts"
import { writeNotesInBars } from "./write-notes.ts"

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

    const edit = await writeNotesInBars(studio, {
        track: request.track, span, bars: `${request.fromBar}-${request.toBar}`, notes: chosen.notes, replace: true,
        title: `fill ${request.track} bars ${request.fromBar}-${request.toBar} (candidate ${choice})`, regionLabel: REGION_LABEL,
    })
    return summary(request, result, views, choice, edit)
}

const summary = (request: FillRequest, result: ReturnType<typeof infill>, candidates: readonly CandidateView[], choice: number, edit: Edit): FillResult => ({
    track: request.track, fromBar: request.fromBar, toBar: request.toBar,
    key: result.key === null ? null : `${["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][result.key.tonic]} ${result.key.mode}`,
    harmony: result.harmony.map(s => chordName(s)).join(" "),
    harmonySource: result.harmonySource,
    written: choice, candidates, edit,
})
