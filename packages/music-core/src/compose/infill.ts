// Filling selected bars of a track so they fit what is around them (SPEC M5), by rule: the harmony comes from the
// other tracks (or the phrase before), and three candidates come from the track's own material: the pattern before
// the gap carried on, the pattern after it pulled in, and a new line joining the notes on either side.

import { detectChords, detectSongKey, QUALITY_INTERVALS, type AnalysisNote, type ChordSegment, type Key } from "../analysis.ts"
import { barLength, QUARTER, type Meter } from "../time.ts"
import { metricWeight } from "../transform.ts"

export type InfillNote = { readonly start: number; readonly duration: number; readonly pitch: number; readonly velocity: number }

export type InfillRequest = {
    /** The track to fill, all its notes in song positions */
    readonly target: readonly InfillNote[]
    /** Every other track's notes */
    readonly others: readonly InfillNote[]
    /** The bars to fill, whole bars in PPQN */
    readonly from: number
    readonly to: number
    readonly meter: Meter
}

export type InfillStrategy = "continue" | "mirror" | "new-line"

export type InfillCandidate = {
    readonly id: 1 | 2 | 3
    readonly strategy: InfillStrategy
    readonly description: string
    readonly notes: readonly InfillNote[]
}

export type InfillResult = {
    readonly key: Key | null
    /** Where the harmony came from */
    readonly harmonySource: "other tracks" | "phrase before" | "phrase after"
    readonly harmony: readonly ChordSegment[]
    readonly candidates: readonly InfillCandidate[]
}

export class InfillError extends Error {
    override name = "InfillError"
}

const tonesOf = (chord: { readonly root: number; readonly quality: keyof typeof QUALITY_INTERVALS }): number[] =>
    QUALITY_INTERVALS[chord.quality].map(i => (chord.root + i) % 12)

const chordAt = (segments: readonly ChordSegment[], t: number): ChordSegment | null =>
    segments.find(s => s.from <= t && t < s.to) ?? segments.at(-1) ?? null

const inSpan = (notes: readonly InfillNote[], from: number, to: number) => notes.filter(n => n.start >= from && n.start < to)
const asAnalysis = (notes: readonly InfillNote[]): AnalysisNote[] => notes.map(n => ({ start: n.start, duration: n.duration, pitch: n.pitch, velocity: n.velocity }))

const scaleOf = (key: Key | null): number[] => {
    if (key === null) {return [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]}
    const steps = key.mode === "major" ? [0, 2, 4, 5, 7, 9, 11] : [0, 2, 3, 5, 7, 8, 10, 11]
    return steps.map(s => (key.tonic + s) % 12)
}

/** The pitch nearest `p` whose pitch class is in `pcs`, within [low, high] when possible. */
const nearestIn = (p: number, pcs: readonly number[], low: number, high: number): number => {
    let best = p, bestCost = Number.POSITIVE_INFINITY
    for (let q = p - 7; q <= p + 7; q++) {
        if (!pcs.includes(((q % 12) + 12) % 12)) {continue}
        const cost = Math.abs(q - p) + (q < low || q > high ? 6 : 0)
        if (cost < bestCost) {best = q; bestCost = cost}
    }
    return best
}

/**
 * Moves a passage written over one harmony onto another: chord tones keep their role (root, third, fifth, seventh),
 * other notes move with the root and settle on the key's scale.
 */
const rehome = (
    notes: readonly InfillNote[], shift: number, sourceHarmony: readonly ChordSegment[], targetHarmony: readonly ChordSegment[],
    key: Key | null, low: number, high: number,
): InfillNote[] => {
    const scale = scaleOf(key)
    return notes.map(n => {
        const source = chordAt(sourceHarmony, n.start)
        const target = chordAt(targetHarmony, n.start + shift)
        if (source === null || target === null) {return { ...n, start: n.start + shift }}
        const sourceTones = tonesOf(source), targetTones = tonesOf(target)
        const role = sourceTones.indexOf(n.pitch % 12)
        const moved = n.pitch + (((target.root - source.root) % 12) + 18) % 12 - 6
        const pitch = role >= 0 && role < targetTones.length
            ? nearestIn(moved, [targetTones[role] as number], low, high)
            : nearestIn(moved, scale, low, high)
        return { ...n, start: n.start + shift, pitch }
    })
}

/** Lays a pattern over the gap: the whole source if it is as long as the gap, otherwise its last bar again and again. */
const tile = (source: readonly InfillNote[], sourceFrom: number, length: number, bar: number): { notes: InfillNote[]; origin: number[] } => {
    const span = source.length === 0 ? 0 : length
    const notes: InfillNote[] = [], origin: number[] = []
    if (span === 0) {return { notes, origin }}
    const covered = source.every(n => n.start >= sourceFrom && n.start < sourceFrom + length)
    const unit = covered ? length : bar
    const unitFrom = covered ? sourceFrom : sourceFrom + length - bar
    const unitNotes = source.filter(n => n.start >= unitFrom && n.start < unitFrom + unit)
    for (let offset = 0; offset < length; offset += unit) {
        for (const n of unitNotes) {
            const start = n.start - unitFrom + offset
            if (start >= length) {continue}
            notes.push({ ...n, start, duration: Math.min(n.duration, length - start) })
            origin.push(n.start)
        }
    }
    return { notes, origin }
}

/** The gap's rhythm, its notes moved onto the gap's harmony. */
const fromPattern = (
    request: InfillRequest, sourceFrom: number, harmony: readonly ChordSegment[], sourceHarmony: readonly ChordSegment[], key: Key | null, low: number, high: number,
): InfillNote[] => {
    const length = request.to - request.from
    const bar = barLength(request.meter)
    const source = inSpan(request.target, sourceFrom, sourceFrom + length)
    const laid = tile(source, sourceFrom, length, bar)
    // rehome each note from where it came from to where it lands
    return laid.notes.map((n, i) => {
        const originStart = laid.origin[i] as number
        const [moved] = rehome([{ ...n, start: originStart }], request.from + n.start - originStart, sourceHarmony, harmony, key, low, high)
        return moved as InfillNote
    })
}

/** A new single line on a rhythm: chord tones on strong beats, steps between, joining the notes either side. */
const newLine = (
    request: InfillRequest, rhythm: readonly InfillNote[], harmony: readonly ChordSegment[], key: Key | null, low: number, high: number,
    before: number | null, after: number | null,
): InfillNote[] => {
    const onsets = [...new Map(rhythm.map(n => [n.start, n])).values()].sort((a, b) => a.start - b.start)
    if (onsets.length === 0) {return []}
    const pitches: number[] = []
    for (let p = low; p <= high; p++) {pitches.push(p)}
    const scale = scaleOf(key)
    const bar = barLength(request.meter)
    const unary = onsets.map((n, i) => {
        const chord = chordAt(harmony, n.start)
        const tones = chord === null ? scale : tonesOf(chord)
        const weight = metricWeight(n.start, request.meter, Math.floor(n.start / bar) * bar)
        return pitches.map(p => {
            let cost = 0
            if (!tones.includes(p % 12)) {cost += weight >= 2 ? 4 : 0.5}
            if (!scale.includes(p % 12)) {cost += 3}
            if (i === onsets.length - 1 && after !== null) {cost += Math.abs(p - after) * 0.6}
            return cost
        })
    })
    const move = (a: number, b: number) => {
        const leap = Math.abs(a - b)
        return leap === 0 ? 1.5 : leap <= 2 ? 0 : leap <= 4 ? 0.8 : leap <= 7 ? 2.5 : 6
    }
    let cost = pitches.map((p, j) => (unary[0] as number[])[j] as number + (before === null ? 0 : move(before, p)))
    const back: number[][] = []
    for (let i = 1; i < onsets.length; i++) {
        const next: number[] = [], from: number[] = []
        for (let j = 0; j < pitches.length; j++) {
            let best = Number.POSITIVE_INFINITY, arg = 0
            for (let k = 0; k < pitches.length; k++) {
                const total = (cost[k] as number) + move(pitches[k] as number, pitches[j] as number)
                if (total < best) {best = total; arg = k}
            }
            next.push(best + ((unary[i] as number[])[j] as number))
            from.push(arg)
        }
        cost = next
        back.push(from)
    }
    let index = cost.indexOf(Math.min(...cost))
    const chosen: number[] = []
    for (let i = onsets.length - 1; i >= 0; i--) {
        chosen.push(pitches[index] as number)
        if (i > 0) {index = (back[i - 1] as number[])[index] as number}
    }
    chosen.reverse()
    return onsets.map((n, i) => ({ ...n, pitch: chosen[i] as number }))
}

/** Close voicings of the gap's chords on a rhythm, for a chord track. */
const voicedChords = (rhythm: readonly InfillNote[], harmony: readonly ChordSegment[], low: number, high: number, voices: number): InfillNote[] => {
    const onsets = [...new Map(rhythm.map(n => [n.start, n])).values()].sort((a, b) => a.start - b.start)
    let centre = Math.round((low + high) / 2)
    return onsets.flatMap(n => {
        const chord = chordAt(harmony, n.start)
        if (chord === null) {return []}
        const tones = tonesOf(chord)
        const options: number[] = []
        for (let p = low; p <= high; p++) {if (tones.includes(p % 12)) {options.push(p)}}
        const picked = options.sort((a, b) => Math.abs(a - centre) - Math.abs(b - centre)).slice(0, voices).sort((a, b) => a - b)
        centre = Math.round(picked.reduce((s, p) => s + p, 0) / Math.max(1, picked.length))
        return picked.map(pitch => ({ ...n, pitch }))
    })
}

const tidy = (notes: readonly InfillNote[], from: number, to: number): InfillNote[] => {
    const seen = new Set<string>()
    const sorted = [...notes].filter(n => n.start >= from && n.start < to).sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const out: InfillNote[] = []
    for (const n of sorted) {
        const key = `${n.start}:${n.pitch}`
        if (seen.has(key)) {continue}
        seen.add(key)
        // the same pitch must not overlap itself, nor run past the gap
        const next = sorted.find(m => m.pitch === n.pitch && m.start > n.start)
        const end = Math.min(n.start + n.duration, to, next?.start ?? to)
        out.push({ ...n, duration: Math.max(QUARTER / 8, end - n.start) })
    }
    return out
}

const same = (a: readonly InfillNote[], b: readonly InfillNote[]): boolean =>
    a.length === b.length && a.every((n, i) => n.start === (b[i] as InfillNote).start && n.pitch === (b[i] as InfillNote).pitch)

/** Splits each note in two and walks to the next one through a scale or chord step. */
const walk = (
    notes: readonly InfillNote[], harmony: readonly ChordSegment[], key: Key | null, low: number, high: number, after: number | null, meter: Meter,
): InfillNote[] => {
    const scale = scaleOf(key)
    const sorted = [...notes].sort((a, b) => a.start - b.start)
    void meter
    return sorted.flatMap((n, i) => {
        const half = Math.floor(n.duration / 2)
        if (half < QUARTER / 4) {return [n]}
        const next = sorted[i + 1]?.pitch ?? after ?? n.pitch
        const chord = chordAt(harmony, n.start + half)
        const direction = next > n.pitch ? 1 : next < n.pitch ? -1 : 1
        // a step toward the next note, on the scale; a chord tone when the next note is the same
        const pcs = next === n.pitch && chord !== null ? tonesOf(chord) : scale
        let passing = n.pitch + direction
        while (!pcs.includes(((passing % 12) + 12) % 12) && Math.abs(passing - n.pitch) < 7) {passing += direction}
        if (passing < low - 2 || passing > high + 2) {passing = n.pitch}
        return [{ ...n, duration: half }, { ...n, start: n.start + half, duration: n.duration - half, pitch: passing }]
    })
}

/** The same rhythm, with a different chord tone on each note. */
const otherTones = (notes: readonly InfillNote[], harmony: readonly ChordSegment[], low: number, high: number): InfillNote[] =>
    notes.map(n => {
        const chord = chordAt(harmony, n.start)
        if (chord === null) {return n}
        const tones = tonesOf(chord)
        const others = tones.filter(pc => pc !== n.pitch % 12)
        return { ...n, pitch: nearestIn(n.pitch, others.length > 0 ? others : tones, low, high) }
    })

/** Three candidates for the gap. Deterministic. */
export const infill = (request: InfillRequest): InfillResult => {
    const { from, to, meter } = request
    const length = to - from
    const bar = barLength(meter)
    if (length <= 0 || from % bar !== 0 || to % bar !== 0) {throw new InfillError("Fill whole bars")}
    const context = [...inSpan(request.target, Math.max(0, from - 4 * bar), from), ...inSpan(request.target, to, to + 4 * bar)]
    if (context.length === 0) {throw new InfillError("The track has no notes in the four bars before or after, so there is nothing to continue. Compose new material instead.")}
    const all = [...request.target.filter(n => n.start < from || n.start >= to), ...request.others]
    // the key around the gap, not of the whole project: a project can hold pieces in several keys
    const near = all.filter(n => n.start >= from - 4 * bar && n.start < to + 4 * bar)
    const key = detectSongKey(asAnalysis(near.length > 0 ? near : all))
    const low = Math.min(...context.map(n => n.pitch)), high = Math.max(...context.map(n => n.pitch))
    const othersInGap = request.others.filter(n => n.start < to && n.start + n.duration > from)
    // the harmony of the gap: from the other tracks if they play enough there (three pitch classes make a chord),
    // otherwise the phrase before (or after) again
    let harmony: ChordSegment[]
    let harmonySource: InfillResult["harmonySource"]
    if (new Set(othersInGap.map(n => n.pitch % 12)).size >= 3) {
        harmony = detectChords(asAnalysis(request.others), from, to, { key })
        harmonySource = "other tracks"
    } else {
        const useBefore = from - length >= 0 && all.some(n => n.start >= from - length && n.start < from)
        const sourceFrom = useBefore ? from - length : to
        const shift = from - sourceFrom
        harmony = detectChords(asAnalysis(all), sourceFrom, sourceFrom + length, { key }).map(s => ({ ...s, from: s.from + shift, to: s.to + shift }))
        harmonySource = useBefore ? "phrase before" : "phrase after"
        // a bass note another track already plays in the gap wins: use a chord built on it where the copy disagrees
        harmony = harmony.map(segment => {
            const bassNote = othersInGap.filter(n => n.start < segment.to && n.start + n.duration > segment.from).sort((a, b) => a.pitch - b.pitch)[0]
            if (bassNote === undefined || tonesOf(segment).includes(bassNote.pitch % 12)) {return segment}
            const root = bassNote.pitch % 12
            const scale = scaleOf(key)
            const minorThird = scale.includes((root + 3) % 12) && !scale.includes((root + 4) % 12)
            return { ...segment, root, bass: root, quality: minorThird ? "m" as const : "M" as const }
        })
    }
    const harmonyOf = (sourceFrom: number) => detectChords(asAnalysis(all), Math.max(0, sourceFrom), Math.max(0, sourceFrom) + length, { key })
    const polyphonic = context.length / new Set(context.map(n => n.start)).size > 1.5
    const voices = Math.max(2, Math.min(4, Math.round(context.length / new Set(context.map(n => n.start)).size)))
    const beforeNotes = inSpan(request.target, from - length, from)
    const afterNotes = inSpan(request.target, to, to + length)
    const lastBefore = [...request.target.filter(n => n.start < from)].sort((a, b) => b.start - a.start)[0]?.pitch ?? null
    const firstAfter = [...request.target.filter(n => n.start >= to)].sort((a, b) => a.start - b.start)[0]?.pitch ?? null

    const continued = beforeNotes.length > 0 ? fromPattern(request, from - length, harmony, harmonyOf(from - length), key, low, high) : []
    const mirrored = afterNotes.length > 0 ? fromPattern(request, to, harmony, harmonyOf(to), key, low, high) : []
    const rhythm = continued.length > 0 ? continued : mirrored
    const line = polyphonic
        ? voicedChords(rhythm, harmony, low, high, voices)
        : newLine(request, rhythm, harmony, key, low, high, lastBefore, firstAfter)
    const drafts: InfillCandidate[] = [
        { id: 1, strategy: "continue", description: "The bars before carried on, moved onto the gap's chords", notes: tidy(continued.length > 0 ? continued : mirrored, from, to) },
        { id: 2, strategy: "mirror", description: "The bars after pulled in, moved onto the gap's chords", notes: tidy(mirrored.length > 0 ? mirrored : continued, from, to) },
        { id: 3, strategy: "new-line", description: polyphonic ? "Fresh voicings of the gap's chords on the same rhythm" : "A new line on the same rhythm, joining the notes on either side", notes: tidy(line, from, to) },
    ]
    // three candidates should sound different: replace a repeat with a variation of it
    const candidates: InfillCandidate[] = []
    for (const draft of drafts) {
        if (!candidates.some(c => same(c.notes, draft.notes))) {
            candidates.push(draft)
            continue
        }
        const variants = [
            { what: "walking: passing notes between the chord tones", notes: walk(draft.notes, harmony, key, low, high, firstAfter, request.meter) },
            { what: "other chord tones on the beats", notes: otherTones(draft.notes, harmony, low, high) },
            { what: "an octave away", notes: draft.notes.map(n => ({ ...n, pitch: n.pitch + (n.pitch + 12 <= high + 5 ? 12 : -12) })) },
        ].map(v => ({ ...v, notes: tidy(v.notes, from, to) }))
        const fresh = variants.find(v => v.notes.length > 0 && !candidates.some(c => same(c.notes, v.notes)) && !same(v.notes, draft.notes))
        candidates.push(fresh === undefined ? draft : { ...draft, description: `${draft.description}, varied (${fresh.what})`, notes: fresh.notes })
    }
    return { key, harmonySource, harmony, candidates }
}
