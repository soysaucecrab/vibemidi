// What a track does in a passage: range, density, polyphony, and a guess at its role. Pure and heuristic.

import type { AnalysisNote } from "./analysis.ts"
import { PITCH_NAMES } from "./analysis.ts"

export type TrackRole = "melody" | "chords" | "bass" | "drums" | "pad" | "counter"

export type TrackStats = {
    readonly notes: number
    readonly lowest: number | null
    readonly highest: number | null
    readonly medianPitch: number | null
    /** Notes per bar over the span */
    readonly density: number
    /** Average number of notes sounding while any note sounds */
    readonly polyphony: number
    /** Median note length in PPQN */
    readonly medianDuration: number | null
}

const median = (values: readonly number[]): number | null => {
    if (values.length === 0) {return null}
    const sorted = [...values].sort((a, b) => a - b)
    const mid = Math.floor(sorted.length / 2)
    return sorted.length % 2 === 1 ? sorted[mid] as number : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2
}

export const trackStats = (notes: readonly AnalysisNote[], spanLength: number, barLength: number): TrackStats => {
    // polyphony: total sounding note time divided by the time at least one note sounds
    const edges = notes.flatMap(n => [[n.start, 1], [n.start + n.duration, -1]] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1])
    let active = 0, last = 0, covered = 0, weighted = 0
    for (const [time, delta] of edges) {
        if (active > 0) {
            covered += time - last
            weighted += (time - last) * active
        }
        active += delta
        last = time
    }
    const pitches = notes.map(n => n.pitch)
    return {
        notes: notes.length,
        lowest: pitches.length > 0 ? Math.min(...pitches) : null,
        highest: pitches.length > 0 ? Math.max(...pitches) : null,
        medianPitch: median(pitches),
        density: spanLength > 0 ? notes.length / (spanLength / barLength) : 0,
        polyphony: covered > 0 ? weighted / covered : 0,
        medianDuration: median(notes.map(n => n.duration)),
    }
}

/** Instruments whose notes are drum hits rather than pitches. */
const DRUM_INSTRUMENTS = new Set(["Playfield"])

export type RoleInput = { readonly label: string; readonly instrument: string | null; readonly stats: TrackStats }

/**
 * A first guess at each track's role, judged against the other tracks: drums by instrument, then polyphonic tracks
 * as chords (pads when notes are held for more than a bar and a half), the lowest mostly-monophonic track as bass, the highest as melody, and
 * any other single line as a counter line. Tracks without notes get no role.
 */
export const guessRoles = (tracks: readonly RoleInput[], barLength: number): (TrackRole | null)[] => {
    const roles: (TrackRole | null)[] = tracks.map(() => null)
    const lines: number[] = []
    tracks.forEach((track, i) => {
        if (track.stats.notes === 0) {return}
        if (track.instrument !== null && DRUM_INSTRUMENTS.has(track.instrument)) {roles[i] = "drums"; return}
        if (track.stats.polyphony >= 1.8) {
            roles[i] = (track.stats.medianDuration ?? 0) >= 1.5 * barLength ? "pad" : "chords"
            return
        }
        lines.push(i)
    })
    if (lines.length === 0) {return roles}
    const byPitch = [...lines].sort((a, b) => (tracks[a]?.stats.medianPitch ?? 0) - (tracks[b]?.stats.medianPitch ?? 0))
    const lowest = byPitch[0] as number
    const highest = byPitch.at(-1) as number
    if ((tracks[lowest]?.stats.medianPitch ?? 99) < 55) {roles[lowest] = "bass"}
    if (roles[highest] === null) {roles[highest] = "melody"}
    for (const i of lines) {if (roles[i] === null) {roles[i] = "counter"}}
    return roles
}

export const pitchName = (pitch: number): string => `${PITCH_NAMES[pitch % 12]}${Math.floor(pitch / 12) - 1}`
