// Playing a bowed string line from plain MIDI: the rules a player applies without thinking. Pure: notes in, notes and a
// volume curve out. Numbers are data (STRING_PERFORMANCE); `amount` 0..1 scales every deviation.

import { QUARTER, type Meter } from "./time.ts"
import { metricWeight, removeOverlaps, type EditableNote } from "./transform.ts"

export const STRING_PERFORMANCE = {
    /** A rest of this many beats or more ends a phrase */
    phraseRestBeats: 0.5,
    /** A note this long (beats) ends its phrase */
    phraseNoteBeats: 4,
    /** Velocity added at the phrase peak and taken at its ends, at amount 1 (velocity is 0..1) */
    arcDepth: 0.2,
    /** Where the peak sits when the phrase has no single highest note (0..1 of the phrase) */
    defaultPeak: 0.6,
    /** Velocity taken from the last note of a phrase, at amount 1 */
    phraseEndSoften: 0.08,
    /** Velocity added on strong beats, at amount 1 */
    accent: 0.04,
    /** Notes closer than this (beats) are bowed together: the first is lengthened to overlap the next */
    legatoGapBeats: 0.25,
    /** Overlap of joined notes in seconds, at amount 1 */
    overlapSeconds: 0.04,
    /** A note sounding this long (seconds) or longer swells */
    swellSeconds: 1.2,
    /** Swell shape in dB from the resting level, at amount 1: start, peak (at peakAt of the note), end */
    swell: { startDb: -8, peakDb: 4, peakAt: 0.45, endDb: -5 },
    /** Timing spread in seconds and velocity spread, at amount 1 */
    humanizeSeconds: 0.008,
    humanizeVelocity: 0.03,
    /**
     * Notes a player bounces off the string (spiccato) instead of bowing on it: any note this short (seconds), or a
     * detached one (a gap of `detachedGap` of the time to the next onset) up to `detachedSeconds`
     */
    short: { seconds: 0.2, detachedSeconds: 0.45, detachedGap: 0.25 },
} as const

/** Ids of the notes a player would play short and off the string (spiccato), from their length and the gap after them */
export const shortNotes = (notes: readonly EditableNote[], bpm: number): Set<string> => {
    const { seconds, detachedSeconds, detachedGap } = STRING_PERFORMANCE.short
    const ppqnPerSecond = (QUARTER * bpm) / 60
    const groups = onsets(notes)
    const out = new Set<string>()
    groups.forEach((group, i) => {
        const next = groups[i + 1]
        for (const note of group) {
            const length = note.duration / ppqnPerSecond
            const spacing = next === undefined ? Number.POSITIVE_INFINITY : (next[0] as EditableNote).start - note.start
            const gap = spacing - note.duration
            const detached = next === undefined ? false : gap >= detachedGap * spacing
            if (length <= seconds || (detached && length <= detachedSeconds)) {out.add(note.id)}
        }
    })
    return out
}

/** A point of the volume curve: song PPQN and dB relative to the track's resting level */
export type VolumePoint = { readonly position: number; readonly db: number }

export type Performance = {
    readonly notes: EditableNote[]
    readonly volume: VolumePoint[]
    readonly phrases: number
    readonly swells: number
    readonly joined: number
}

const clamp01 = (v: number): number => Math.min(1, Math.max(0.01, v))
const round3 = (v: number): number => Math.round(v * 1000) / 1000

/** Deterministic noise in -1..1 from a string, so the same notes always perform the same way */
const noise = (key: string): number => {
    let h = 2166136261
    for (let i = 0; i < key.length; i++) {h = Math.imul(h ^ key.charCodeAt(i), 16777619)}
    h = Math.imul(h ^ (h >>> 15), h | 1)
    return ((h >>> 0) / 4294967296) * 2 - 1
}

/** Notes that start together (double stops) act as one */
const onsets = (notes: readonly EditableNote[]): EditableNote[][] => {
    const sorted = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const groups: EditableNote[][] = []
    for (const note of sorted) {
        const last = groups[groups.length - 1]
        if (last !== undefined && (last[0] as EditableNote).start === note.start) {last.push(note)} else {groups.push([note])}
    }
    return groups
}

const end = (group: readonly EditableNote[]): number => Math.max(...group.map(n => n.start + n.duration))
const top = (group: readonly EditableNote[]): number => Math.max(...group.map(n => n.pitch))

/** Splits a line into phrases at rests and after long notes */
export const phrases = (notes: readonly EditableNote[], meter: Meter): EditableNote[][][] => {
    const beat = (QUARTER * 4) / meter[1]
    const groups = onsets(notes)
    const out: EditableNote[][][] = []
    let current: EditableNote[][] = []
    groups.forEach((group, i) => {
        current.push(group)
        const next = groups[i + 1]
        const long = (end(group) - (group[0] as EditableNote).start) >= STRING_PERFORMANCE.phraseNoteBeats * beat
        const rest = next !== undefined && next[0] !== undefined && next[0].start - end(group) >= STRING_PERFORMANCE.phraseRestBeats * beat
        if (next === undefined || long || rest) {
            out.push(current)
            current = []
        }
    })
    return out
}

/**
 * Performs a bowed line. Dynamics follow each phrase towards its highest note; strong beats lean a little; the last
 * note of a phrase eases off; notes bowed together overlap slightly; long notes swell (a volume curve, since one
 * recorded note cannot change its own loudness); timing and velocity vary a little. Written dynamics stay the base.
 */
export const performStrings = (
    notes: readonly EditableNote[],
    options: { readonly meter: Meter; readonly bpm: number; readonly amount: number; readonly short?: ReadonlySet<string> },
): Performance => {
    const short = options.short ?? new Set<string>()
    const { meter, bpm } = options
    const amount = Math.min(1, Math.max(0, options.amount))
    const P = STRING_PERFORMANCE
    const beat = (QUARTER * 4) / meter[1]
    const ppqnPerSecond = (QUARTER * bpm) / 60
    const out: EditableNote[] = []
    const volume: VolumePoint[] = []
    let joined = 0, swells = 0
    const split = phrases(notes, meter)
    for (const phrase of split) {
        const first = (phrase[0]?.[0] as EditableNote).start
        const last = end(phrase[phrase.length - 1] as EditableNote[])
        const span = Math.max(1, last - first)
        const highest = Math.max(...phrase.map(top))
        const peaks = phrase.filter(g => top(g) === highest)
        let joinedBefore = false
        const peakAt = peaks.length === 1 ? ((peaks[0]?.[0] as EditableNote).start - first) / span : P.defaultPeak
        phrase.forEach((group, i) => {
            const start = (group[0] as EditableNote).start
            const t = (start - first) / span
            // -1 at the phrase ends, +1 at the peak
            const arc = phrase.length === 1 ? 0 : t <= peakAt ? (peakAt === 0 ? 1 : -1 + 2 * (t / peakAt)) : (peakAt === 1 ? 1 : 1 - 2 * ((t - peakAt) / (1 - peakAt)))
            const lean = metricWeight(start, meter) >= 3 ? P.accent : 0
            const ending = i === phrase.length - 1 && phrase.length > 1 ? P.phraseEndSoften : 0
            const next = phrase[i + 1]
            const gap = next === undefined ? Number.POSITIVE_INFINITY : (next[0] as EditableNote).start - end(group)
            // a short (spiccato) note keeps its length: it leaves the string
            const join = next !== undefined && gap < P.legatoGapBeats * beat && !group.some(note => short.has(note.id))
            const shift = Math.round(noise(`${start}:t`) * P.humanizeSeconds * amount * ppqnPerSecond)
            for (const note of group) {
                const velocity = note.velocity + amount * ((P.arcDepth / 2) * arc + lean - ending + noise(`${note.id}:v`) * P.humanizeVelocity)
                const overlap = join ? Math.round(P.overlapSeconds * amount * ppqnPerSecond) : 0
                const duration = join ? (next[0] as EditableNote).start - note.start + overlap : note.duration
                out.push({ ...note, start: Math.max(0, note.start + shift), duration: Math.max(1, duration), velocity: round3(clamp01(velocity)) })
            }
            // swell a long note; bowed on from the note before, it starts at rest (no step in the earlier note's tail) and grows
            const length = end(group) - start
            if (amount > 0 && length / ppqnPerSecond >= P.swellSeconds && !group.some(note => short.has(note.id))) {
                const stop = start + length
                const resume = next === undefined ? stop + Math.round(0.3 * ppqnPerSecond) : (next[0] as EditableNote).start
                const bowedOn = i > 0 && joinedBefore
                const lead = Math.round(0.03 * ppqnPerSecond)
                volume.push(
                    { position: Math.max(0, start - lead), db: 0 },
                    { position: start, db: bowedOn ? 0 : round3(P.swell.startDb * amount) },
                    { position: Math.round(start + P.swell.peakAt * length), db: round3(P.swell.peakDb * amount) },
                    { position: stop, db: round3(P.swell.endDb * amount) },
                    { position: Math.max(stop + 1, resume), db: 0 },
                )
                swells++
            }
            if (join) {joined++}
            joinedBefore = join
        })
    }
    return { notes: removeOverlaps(out), volume: dedupe(volume), phrases: split.length, swells, joined }
}

/** Keeps the point pushed last at each position (a swell's start wins over the previous swell's return to rest) */
const dedupe = (points: readonly VolumePoint[]): VolumePoint[] => {
    const at = new Map<number, VolumePoint>()
    for (const p of points) {at.set(p.position, p)}
    return [...at.values()].sort((a, b) => a.position - b.position)
}
