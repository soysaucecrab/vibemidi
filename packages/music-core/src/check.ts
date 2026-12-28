// The checks of SPEC 6.6, as pure functions over notes. Ported from the checker in reference/compose.py (range,
// parallel fifths and octaves, on-beat semitone clashes) and extended with overlap, stuck melody, scope and
// playability. Each finding says where it is and what it is, so a composer (code or model) can fix it.

import { barLength, beats, type Meter, type Span } from "./time.ts"
import { metricWeight } from "./transform.ts"
import { pitchName } from "./tracks.ts"

export type CheckNote = {
    readonly track: string
    /** A single melodic line inside the track, e.g. "S" or "A". Parallels are checked between voices only. */
    readonly voice?: string
    /** PPQN */
    readonly start: number
    readonly duration: number
    readonly pitch: number
    readonly velocity?: number
}

export type CheckKind = "range" | "parallels" | "clash" | "overlap" | "stuck" | "scope" | "playability"

export type CheckIssue = {
    readonly check: CheckKind
    readonly severity: "error" | "warning"
    readonly track: string
    readonly voice?: string
    readonly position: number
    readonly bar: number
    readonly beat: number
    readonly pitches: readonly number[]
    readonly message: string
}

export type Style = "counterpoint" | "popular"

export type CheckOptions = {
    readonly meter: Meter
    /** Counterpoint checks parallels and counts major sevenths as clashes; popular does neither (SPEC 6.6) */
    readonly style: Style
    /** Allowed [low, high] per track label; tracks without an entry are not range-checked */
    readonly ranges?: Readonly<Record<string, readonly [number, number]>>
    /** Notes in a row moving between only two pitches before it counts as stuck. Default 8 */
    readonly stuckLength?: number
    /** Lines (track label, or "track/voice") exempt from the stuck check: inner voices and repeated stabs may stay put */
    readonly stuckSkip?: readonly string[]
    /** Compare with the notes before an edit: nothing outside `range` (and `track`, if given) may change */
    readonly scope?: { readonly before: readonly CheckNote[]; readonly range: Span; readonly track?: string }
    /** Only when asked (SPEC 6.6): each track is one hand */
    readonly playability?: { readonly maxSpan?: number; readonly maxNotes?: number }
}

export type CheckReport = {
    readonly issues: readonly CheckIssue[]
    /** Issues per check; null when the check did not run */
    readonly counts: Readonly<Record<CheckKind, number | null>>
    /** No errors (warnings allowed) */
    readonly passed: boolean
}

const where = (position: number, meter: Meter) => {
    const bar = barLength(meter)
    return {
        position,
        bar: Math.floor(position / bar) + 1,
        beat: Math.round((1 + (position % bar) / beats(1, meter)) * 100) / 100,
    }
}

const end = (n: CheckNote) => n.start + n.duration
const names = (pitches: readonly number[]) => pitches.map(pitchName).join("-")
const lineKey = (n: CheckNote) => n.voice === undefined ? n.track : `${n.track}/${n.voice}`

const groupBy = <T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> => {
    const groups = new Map<string, T[]>()
    for (const item of items) {
        const k = key(item)
        const list = groups.get(k)
        if (list === undefined) {groups.set(k, [item])} else {list.push(item)}
    }
    return groups
}

/** Notes outside their track's range. */
export const checkRange = (notes: readonly CheckNote[], ranges: Readonly<Record<string, readonly [number, number]>>, meter: Meter): CheckIssue[] =>
    notes.flatMap(n => {
        const range = ranges[n.track]
        if (range === undefined || (n.pitch >= range[0] && n.pitch <= range[1])) {return []}
        return [{
            check: "range" as const, severity: "error" as const, track: n.track, ...(n.voice === undefined ? {} : { voice: n.voice }),
            ...where(n.start, meter), pitches: [n.pitch],
            message: `${pitchName(n.pitch)} is outside ${n.track}'s range ${names([range[0], range[1]])}`,
        }]
    })

/** The pitch a line sounds at `t`: the latest note started, the highest if several started together. */
const soundingIn = (line: readonly CheckNote[], t: number): number | null => {
    let best: CheckNote | null = null
    for (const n of line) {
        if (n.start <= t && t < end(n) && (best === null || n.start > best.start || (n.start === best.start && n.pitch > best.pitch))) {best = n}
    }
    return best === null ? null : best.pitch
}

/** Parallel unisons, octaves and fifths between two voices that both move in the same direction. */
export const checkParallels = (notes: readonly CheckNote[], meter: Meter): CheckIssue[] => {
    const voices = [...groupBy(notes.filter(n => n.voice !== undefined), lineKey).entries()]
    const issues: CheckIssue[] = []
    for (let a = 0; a < voices.length; a++) {
        for (let b = a + 1; b < voices.length; b++) {
            const [keyA, lineA] = voices[a] as [string, CheckNote[]]
            const [keyB, lineB] = voices[b] as [string, CheckNote[]]
            const times = [...new Set([...lineA, ...lineB].map(n => n.start))].sort((x, y) => x - y)
            for (let i = 1; i < times.length; i++) {
                const t1 = times[i - 1] as number, t2 = times[i] as number
                const w = soundingIn(lineA, t1), x = soundingIn(lineB, t1), y = soundingIn(lineA, t2), z = soundingIn(lineB, t2)
                if (w === null || x === null || y === null || z === null || w === y || x === z) {continue}
                const before = Math.abs(w - x) % 12, after = Math.abs(y - z) % 12
                if (before !== after || (after !== 0 && after !== 7) || (y - w) * (z - x) <= 0) {continue}
                const first = lineA[0] as CheckNote
                issues.push({
                    check: "parallels", severity: "error", track: first.track, ...where(t2, meter), pitches: [y, z],
                    message: `Parallel ${after === 0 ? "octaves" : "fifths"} between ${keyA} and ${keyB}: ${names([w, x])} -> ${names([y, z])}`,
                })
            }
        }
    }
    return issues
}

/**
 * Semitone clashes between notes sounding on a beat where something starts. Errors when both notes start there,
 * warnings when one is held: human pop songs (POP909) have about 0.35 per bar, mostly against held notes.
 */
export const checkClashes = (notes: readonly CheckNote[], meter: Meter, style: Style): CheckIssue[] => {
    const bar = barLength(meter)
    const onBeats = [...new Set(notes.map(n => n.start))].filter(t => metricWeight(t, meter, Math.floor(t / bar) * bar) >= 2).sort((x, y) => x - y)
    const issues: CheckIssue[] = []
    for (const t of onBeats) {
        const sounding = notes.filter(n => n.start <= t && t < end(n))
        for (let i = 0; i < sounding.length; i++) {
            for (let j = i + 1; j < sounding.length; j++) {
                const p = sounding[i] as CheckNote, q = sounding[j] as CheckNote
                const interval = Math.abs(p.pitch - q.pitch) % 12
                if (p.pitch === q.pitch || !(interval === 1 || (style === "counterpoint" && interval === 11))) {continue}
                // only report a clash when at least one of the two notes starts here, so a held clash is reported once
                if (p.start !== t && q.start !== t) {continue}
                const [low, high] = p.pitch < q.pitch ? [p, q] : [q, p]
                // Struck together it is a voicing error; against a held note it is often a suspension or passing note
                const struck = p.start === t && q.start === t
                issues.push({
                    check: "clash", severity: struck ? "error" : "warning", track: high.track, ...where(t, meter), pitches: [low.pitch, high.pitch],
                    message: `${interval === 1 ? "Semitone" : "Major seventh"} clash on the beat${struck ? "" : " against a held note"}: `
                        + `${pitchName(low.pitch)} (${lineKey(low)}) against ${pitchName(high.pitch)} (${lineKey(high)})`,
                })
            }
        }
    }
    return issues
}

/** The same pitch overlapping itself in one track. */
export const checkOverlaps = (notes: readonly CheckNote[], meter: Meter): CheckIssue[] =>
    [...groupBy(notes, n => `${n.track}\u0000${n.pitch}`).values()].flatMap(group => {
        const sorted = [...group].sort((a, b) => a.start - b.start)
        return sorted.slice(1).flatMap((n, i) => {
            const prev = sorted[i] as CheckNote
            if (n.start >= end(prev)) {return []}
            return [{
                check: "overlap" as const, severity: "error" as const, track: n.track, ...where(n.start, meter), pitches: [n.pitch],
                message: `${pitchName(n.pitch)} starts again before the previous one ends`,
            }]
        })
    })

/** A line: a voice's notes, or a track's highest note at each onset. */
const lines = (notes: readonly CheckNote[]): Map<string, CheckNote[]> => {
    const out = new Map<string, CheckNote[]>()
    for (const [key, group] of groupBy(notes, lineKey)) {
        const top = new Map<number, CheckNote>()
        for (const n of group) {
            const held = top.get(n.start)
            if (held === undefined || n.pitch > held.pitch) {top.set(n.start, n)}
        }
        out.set(key, [...top.values()].sort((a, b) => a.start - b.start))
    }
    return out
}

/** Runs of `length` or more notes that move between only two pitches (SPEC 9: the scale stuck at the range edge). */
export const checkStuck = (notes: readonly CheckNote[], meter: Meter, length = 8, skip: readonly string[] = []): CheckIssue[] => {
    const issues: CheckIssue[] = []
    for (const [key, line] of lines(notes)) {
        if (skip.includes(key)) {continue}
        const report = (from: number, to: number) => {
            const run = line.slice(from, to)
            const pitches = [...new Set(run.map(n => n.pitch))].sort((a, b) => a - b)
            if (run.length < length || pitches.length !== 2) {return}
            const first = run[0] as CheckNote
            issues.push({
                check: "stuck", severity: "warning", track: first.track, ...(first.voice === undefined ? {} : { voice: first.voice }),
                ...where(first.start, meter), pitches,
                message: `${key} moves only between ${names(pitches)} for ${run.length} notes`,
            })
        }
        let start = 0
        for (let i = 1; i < line.length; i++) {
            if (new Set(line.slice(start, i + 1).map(n => n.pitch)).size <= 2) {continue}
            report(start, i)
            // the new run keeps the block of repeated pitch just before the third pitch
            let back = i - 1
            while (back > start && (line[back - 1] as CheckNote).pitch === (line[i - 1] as CheckNote).pitch) {back--}
            start = back
        }
        report(start, line.length)
    }
    return issues
}

const noteKey = (n: CheckNote) => `${n.track}\u0000${n.voice ?? ""}\u0000${n.start}\u0000${n.duration}\u0000${n.pitch}\u0000${n.velocity ?? ""}`

/** Notes outside the requested range (and track) that were added or removed by an edit. */
export const checkScope = (before: readonly CheckNote[], after: readonly CheckNote[], range: Span, meter: Meter, track?: string): CheckIssue[] => {
    const outside = (n: CheckNote) => (track !== undefined && n.track !== track) || n.start < range.from || n.start >= range.to
    const count = (list: readonly CheckNote[]) => {
        const map = new Map<string, { note: CheckNote; n: number }>()
        for (const note of list.filter(outside)) {
            const k = noteKey(note)
            const entry = map.get(k)
            if (entry === undefined) {map.set(k, { note, n: 1 })} else {entry.n++}
        }
        return map
    }
    const was = count(before), now = count(after)
    const issues: CheckIssue[] = []
    for (const [k, { note, n }] of was) {
        for (let i = (now.get(k)?.n ?? 0); i < n; i++) {
            issues.push({ check: "scope", severity: "error", track: note.track, ...where(note.start, meter), pitches: [note.pitch], message: `${pitchName(note.pitch)} outside the requested range was removed or changed` })
        }
    }
    for (const [k, { note, n }] of now) {
        for (let i = (was.get(k)?.n ?? 0); i < n; i++) {
            issues.push({ check: "scope", severity: "error", track: note.track, ...where(note.start, meter), pitches: [note.pitch], message: `${pitchName(note.pitch)} outside the requested range was added or changed` })
        }
    }
    return issues.sort((a, b) => a.position - b.position)
}

/** One hand per track: the span and number of notes sounding at each onset. */
export const checkPlayability = (notes: readonly CheckNote[], meter: Meter, maxSpan = 14, maxNotes = 5): CheckIssue[] =>
    [...groupBy(notes, n => n.track).values()].flatMap(group => {
        const onsets = [...new Set(group.map(n => n.start))].sort((a, b) => a - b)
        return onsets.flatMap(t => {
            const pitches = group.filter(n => n.start <= t && t < end(n)).map(n => n.pitch).sort((a, b) => a - b)
            const low = pitches[0] as number, high = pitches.at(-1) as number
            const track = (group[0] as CheckNote).track
            const found: CheckIssue[] = []
            if (high - low > maxSpan) {
                found.push({ check: "playability", severity: "warning", track, ...where(t, meter), pitches, message: `One hand would span ${high - low} semitones (${names([low, high])}), more than ${maxSpan}` })
            }
            if (pitches.length > maxNotes) {
                found.push({ check: "playability", severity: "warning", track, ...where(t, meter), pitches, message: `One hand would hold ${pitches.length} notes, more than ${maxNotes}` })
            }
            return found
        })
    })

/** Runs every check that applies and says whether the notes pass (no errors). */
export const runChecks = (notes: readonly CheckNote[], options: CheckOptions): CheckReport => {
    const { meter, style } = options
    const byCheck: Record<CheckKind, CheckIssue[] | null> = {
        range: options.ranges === undefined ? null : checkRange(notes, options.ranges, meter),
        parallels: style === "counterpoint" ? checkParallels(notes, meter) : null,
        clash: checkClashes(notes, meter, style),
        overlap: checkOverlaps(notes, meter),
        stuck: checkStuck(notes, meter, options.stuckLength, options.stuckSkip),
        scope: options.scope === undefined ? null : checkScope(options.scope.before, notes, options.scope.range, meter, options.scope.track),
        playability: options.playability === undefined ? null : checkPlayability(notes, meter, options.playability.maxSpan, options.playability.maxNotes),
    }
    const issues = Object.values(byCheck).flatMap(list => list ?? []).sort((a, b) => a.position - b.position)
    const counts = Object.fromEntries(Object.entries(byCheck).map(([k, list]) => [k, list === null ? null : list.length])) as Record<CheckKind, number | null>
    return { issues, counts, passed: issues.every(issue => issue.severity !== "error") }
}
