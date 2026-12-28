// Reading notes and understanding a passage: key, chord progression and what each track does.

import {
    barLength,
    barSpan,
    chordName,
    detectChords,
    detectSongKey,
    dominantInSpan,
    guessRoles,
    keyName,
    keyReport,
    pitchName,
    QUARTER,
    trackStats,
    type AnalysisNote,
    type Meter,
    type TrackRole,
} from "@vibemidi/music-core"
import { readNotesScript, type ReadNotesResult, type SongNote, type Studio } from "@vibemidi/studio-link"
import { EditError } from "./shape-sound.ts"

/** Enough for any realistic track; results shown to a model are cut much shorter. */
const READ_LIMIT = 20_000

const readAll = async (studio: Studio, units: readonly string[] | null): Promise<ReadNotesResult> => {
    try {
        const result = await studio.runScript(readNotesScript({ units, from: 0, to: null, limit: READ_LIMIT }), { timeoutMs: 60_000 })
        return result as ReadNotesResult
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

const meterOf = (song: ReadNotesResult): Meter => [song.timeSignature.numerator, song.timeSignature.denominator]

const checkLabels = (song: ReadNotesResult): void => {
    if (song.missing.length > 0) {
        throw new EditError(`No track named ${song.missing.map(l => `"${l}"`).join(", ")}. Tracks: ${song.labels.join(", ")}`)
    }
    if (song.ambiguous.length > 0) {
        throw new EditError(`More than one track is named ${song.ambiguous.map(l => `"${l}"`).join(", ")}. Rename them so the request is clear.`)
    }
}

/** Whole bars fromBar..toBar, or the whole song. */
const spanOf = (song: ReadNotesResult, fromBar?: number, toBar?: number): { from: number; to: number; fromBar: number; toBar: number } => {
    const meter = meterOf(song)
    const bar = barLength(meter)
    const lastBar = Math.max(1, Math.ceil(song.duration / bar))
    const first = fromBar ?? 1
    const last = toBar ?? lastBar
    if (last < first) {throw new EditError("to_bar must not be before from_bar")}
    try {
        const span = barSpan(first, last, meter)
        return { ...span, fromBar: first, toBar: last }
    } catch (error) {
        throw new EditError(error instanceof Error ? error.message : String(error))
    }
}

const inSpan = (notes: readonly SongNote[], from: number, to: number): SongNote[] =>
    notes.filter(n => n.start < to && n.start + n.duration > from)

const toAnalysis = (notes: readonly SongNote[]): AnalysisNote[] =>
    notes.map(n => ({ start: n.start, duration: n.duration, pitch: n.pitch, velocity: n.velocity }))

export type NoteView = {
    readonly bar: number
    /** 1-based beat within the bar, fractional for offbeats */
    readonly beat: number
    readonly pitch: string
    readonly midi: number
    /** Length in beats */
    readonly beats: number
    readonly velocity: number
}

export type ReadNotesView = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly total: number
    readonly shown: readonly NoteView[]
    readonly truncated: boolean
}

export type ReadNotesRequest = { readonly track: string; readonly fromBar?: number; readonly toBar?: number; readonly limit?: number }

export const readNotes = async (studio: Studio, request: ReadNotesRequest): Promise<ReadNotesView> => {
    const song = await readAll(studio, [request.track])
    checkLabels(song)
    const unit = song.units[0]
    if (unit === undefined) {throw new EditError(`"${request.track}" has no notes`)}
    const span = spanOf(song, request.fromBar, request.toBar)
    const meter = meterOf(song)
    const bar = barLength(meter)
    const beat = QUARTER * 4 / meter[1]
    const notes = inSpan(unit.notes, span.from, span.to)
    const limit = request.limit ?? 400
    const round = (x: number) => Math.round(x * 1000) / 1000
    return {
        track: unit.label,
        fromBar: span.fromBar,
        toBar: span.toBar,
        total: notes.length,
        shown: notes.slice(0, limit).map(n => ({
            bar: Math.floor(n.start / bar) + 1,
            beat: round((n.start % bar) / beat + 1),
            pitch: pitchName(n.pitch),
            midi: n.pitch,
            beats: round(n.duration / beat),
            velocity: round(n.velocity),
        })),
        truncated: notes.length > limit || unit.truncated,
    }
}

export type TrackView = {
    readonly track: string
    readonly instrument: string | null
    readonly role: TrackRole | null
    readonly notes: number
    readonly notesPerBar: number
    readonly range: string | null
    readonly polyphony: number
}

export type AnalysisView = {
    readonly fromBar: number
    readonly toBar: number
    readonly key: { readonly name: string; readonly relative: string; readonly ambiguous: boolean } | null
    /** Bars that share a chord are merged */
    readonly progression: readonly { readonly fromBar: number; readonly toBar: number; readonly chord: string }[]
    readonly tracks: readonly TrackView[]
}

export type AnalyzeRequest = { readonly fromBar?: number; readonly toBar?: number; readonly tracks?: readonly string[] }

const DRUMS = new Set(["Playfield"])

export const analyze = async (studio: Studio, request: AnalyzeRequest = {}): Promise<AnalysisView> => {
    const song = await readAll(studio, request.tracks ?? null)
    checkLabels(song)
    const span = spanOf(song, request.fromBar, request.toBar)
    const bar = barLength(meterOf(song))
    const perUnit = song.units.map(unit => ({ unit, notes: inSpan(unit.notes, span.from, span.to) }))
    const pitched = perUnit.filter(u => u.unit.instrument === null || !DRUMS.has(u.unit.instrument)).flatMap(u => toAnalysis(u.notes))
    const estimate = pitched.length > 0 ? detectSongKey(pitched, span.from, span.to) : null
    const report = estimate === null ? null : keyReport(estimate)
    const chords = estimate === null ? [] : detectChords(pitched, span.from, span.to, { key: estimate })
    const progression: { fromBar: number; toBar: number; chord: string }[] = []
    for (let b = span.fromBar; b <= span.toBar; b++) {
        const start = span.from + (b - span.fromBar) * bar
        const chord = dominantInSpan(chords, start, start + bar)
        const name = chord === null ? "N" : chordName(chord)
        const last = progression.at(-1)
        if (last !== undefined && last.chord === name) {last.toBar = b} else {progression.push({ fromBar: b, toBar: b, chord: name })}
    }
    const stats = perUnit.map(u => ({ label: u.unit.label, instrument: u.unit.instrument, stats: trackStats(toAnalysis(u.notes), span.to - span.from, bar) }))
    const roles = guessRoles(stats, bar)
    return {
        fromBar: span.fromBar,
        toBar: span.toBar,
        key: report === null ? null : { name: keyName(report.key), relative: keyName(report.relative), ambiguous: report.ambiguous },
        progression,
        tracks: stats.map((s, i) => ({
            track: s.label,
            instrument: s.instrument,
            role: roles[i] ?? null,
            notes: s.stats.notes,
            notesPerBar: Math.round(s.stats.density * 10) / 10,
            range: s.stats.lowest === null || s.stats.highest === null ? null : `${pitchName(s.stats.lowest)}-${pitchName(s.stats.highest)}`,
            polyphony: Math.round(s.stats.polyphony * 10) / 10,
        })),
    }
}
