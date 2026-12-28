// The `check` tool (SPEC 6.6): runs music-core's checks on the notes of the open song.

import {
    barLength, INSTRUMENT_RANGES, runChecks, type CheckIssue, type CheckKind, type CheckNote, type Instrument, type Meter, type Style,
} from "@vibemidi/music-core"
import { readNotesScript, type ReadNotesResult, type Studio } from "@vibemidi/studio-link"
import { EditError } from "./shape-sound.ts"

export type CheckRequest = {
    /** Track labels; all tracks with notes when omitted */
    readonly tracks?: readonly string[]
    readonly fromBar?: number
    readonly toBar?: number
    readonly style: Style
    /** Per track: an instrument name from INSTRUMENT_RANGES, or [low, high] MIDI numbers */
    readonly ranges?: Readonly<Record<string, Instrument | readonly [number, number]>>
    readonly playability?: boolean
    /** Issues listed in the result; counts always cover all. Default 50 */
    readonly limit?: number
}

export type CheckView = {
    readonly fromBar: number
    readonly toBar: number
    readonly tracks: readonly string[]
    readonly style: Style
    readonly passed: boolean
    readonly errors: number
    readonly warnings: number
    readonly counts: Readonly<Record<CheckKind, number | null>>
    readonly issues: readonly Pick<CheckIssue, "check" | "severity" | "track" | "bar" | "beat" | "message">[]
    readonly truncated: boolean
}

export const checkSong = async (studio: Studio, request: CheckRequest): Promise<CheckView> => {
    let song: ReadNotesResult
    try {
        song = await studio.runScript(readNotesScript({ units: request.tracks ?? null, from: 0, to: null, limit: 20_000 }), { timeoutMs: 60_000 }) as ReadNotesResult
    } finally {
        await studio.endTask().catch(() => undefined)
    }
    if (song.missing.length > 0) {throw new EditError(`No track named ${song.missing.map(l => `"${l}"`).join(", ")}. Tracks: ${song.labels.join(", ")}`)}
    if (song.ambiguous.length > 0) {throw new EditError(`More than one track is named ${song.ambiguous.map(l => `"${l}"`).join(", ")}.`)}
    const meter: Meter = [song.timeSignature.numerator, song.timeSignature.denominator]
    const bar = barLength(meter)
    const fromBar = request.fromBar ?? 1
    const toBar = request.toBar ?? Math.max(1, Math.ceil(song.duration / bar))
    if (toBar < fromBar) {throw new EditError("to_bar must not be before from_bar")}
    const from = (fromBar - 1) * bar, to = toBar * bar
    const notes: CheckNote[] = song.units.flatMap(unit => unit.notes
        .filter(n => n.start >= from && n.start < to)
        .map(n => ({ track: unit.label, start: n.start, duration: n.duration, pitch: n.pitch })))
    const ranges: Record<string, readonly [number, number]> = {}
    for (const [track, range] of Object.entries(request.ranges ?? {})) {
        if (typeof range === "string") {
            if (!(range in INSTRUMENT_RANGES)) {throw new EditError(`Unknown instrument "${range}". Known: ${Object.keys(INSTRUMENT_RANGES).join(", ")}`)}
            ranges[track] = INSTRUMENT_RANGES[range]
        } else {
            ranges[track] = range
        }
    }
    const report = runChecks(notes, {
        meter, style: request.style,
        ...(request.ranges === undefined ? {} : { ranges }),
        ...(request.playability === true ? { playability: {} } : {}),
    })
    const limit = request.limit ?? 50
    // errors first, so a cut list still shows what blocks a pass
    const ordered = [...report.issues].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) || a.position - b.position)
    return {
        fromBar, toBar,
        tracks: song.units.map(u => u.label),
        style: request.style,
        passed: report.passed,
        errors: report.issues.filter(i => i.severity === "error").length,
        warnings: report.issues.filter(i => i.severity === "warning").length,
        counts: report.counts,
        issues: ordered.slice(0, limit).map(({ check, severity, track, bar: b, beat, message }) => ({ check, severity, track, bar: b, beat, message })),
        truncated: ordered.length > limit,
    }
}
