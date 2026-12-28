// The fugue texture (SPEC 6.5): the model writes the subject and the harmonic plan; code places the entries
// (subject, answer at the dominant, subject, answer) and finds the free counterpoint by search. This is the part
// reference/compose.py wrote by hand.

import { QUARTER } from "../time.ts"
import { metricWeight } from "../transform.ts"
import type { Meter } from "../time.ts"
import type { ParsedChord, ParsedKey } from "./chords.ts"

export type FugueVoice = "S" | "A" | "T" | "B"
export type FugueNote = { readonly voice: FugueVoice; readonly start: number; readonly duration: number; readonly pitch: number; readonly entry: boolean }

export class FugueError extends Error {
    override name = "FugueError"
}

/** Fugue voices: wider than chorale voices, since lines move more */
export const FUGUE_RANGES: Readonly<Record<FugueVoice, readonly [number, number]>> = { S: [60, 84], A: [53, 77], T: [45, 69], B: [36, 62] }

export type FugueRequest = {
    readonly subject: readonly { readonly start: number; readonly duration: number; readonly pitch: number }[]
    /** Subject length in PPQN (whole bars) */
    readonly subjectLength: number
    /** Section length in PPQN */
    readonly length: number
    readonly chords: readonly ParsedChord[]
    readonly slotLength: number
    readonly key: ParsedKey
    readonly meter: Meter
    /** Entry order; the first voice states the subject alone */
    readonly voices: readonly FugueVoice[]
    /** Voices sharing one track must never sound the same pitch together */
    readonly sameTrack: (a: FugueVoice, b: FugueVoice) => boolean
}

const HIGH_TO_LOW: readonly FugueVoice[] = ["S", "A", "T", "B"]

/**
 * The answer: the subject a fifth higher. A subject that opens on the dominant note is answered with the tonic there
 * (a tonal answer), so the answer does not run off to the dominant's dominant.
 */
export const answerOf = (subject: FugueRequest["subject"], key: ParsedKey): FugueRequest["subject"] => {
    const dominant = (key.tonic + 7) % 12
    return subject.map((n, i) => ({ ...n, pitch: n.pitch + (i === 0 && n.pitch % 12 === dominant ? 5 : 7) }))
}

/** Moves a line by octaves so it fits the range best; null if no octave fits it whole. */
const fitOctave = (line: FugueRequest["subject"], range: readonly [number, number]): FugueRequest["subject"] | null => {
    const low = Math.min(...line.map(n => n.pitch)), high = Math.max(...line.map(n => n.pitch))
    let best: number | null = null
    for (let shift = -48; shift <= 48; shift += 12) {
        if (low + shift < range[0] || high + shift > range[1]) {continue}
        const centre = (low + high) / 2 + shift - (range[0] + range[1]) / 2
        if (best === null || Math.abs(centre) < Math.abs((low + high) / 2 + best - (range[0] + range[1]) / 2)) {best = shift}
    }
    return best === null ? null : line.map(n => ({ ...n, pitch: n.pitch + (best as number) }))
}

const sounding = (notes: readonly FugueNote[], t: number): FugueNote[] => notes.filter(n => n.start <= t && t < n.start + n.duration)

/** One free line for `voice` over [from, to), on a grid, against every note already placed. Second-order search. */
const freeLine = (
    voice: FugueVoice, from: number, to: number, grid: number, start: number | null, fixed: readonly FugueNote[], request: FugueRequest,
): FugueNote[] => {
    const range = FUGUE_RANGES[voice]
    const pitches: number[] = []
    for (let p = range[0]; p <= range[1]; p++) {pitches.push(p)}
    const steps: number[] = []
    for (let t = from; t < to; t += grid) {steps.push(t)}
    if (steps.length === 0) {return []}
    const { meter, chords, slotLength } = request
    const bar = QUARTER * 4 * meter[0] / meter[1]
    const higher = HIGH_TO_LOW.slice(0, HIGH_TO_LOW.indexOf(voice)), lower = HIGH_TO_LOW.slice(HIGH_TO_LOW.indexOf(voice) + 1)
    const chordAt = (t: number) => chords[Math.min(chords.length - 1, Math.floor(t / slotLength))] as ParsedChord
    // unary costs per step and pitch, and whether a pitch is dissonant there (a passing tone may be)
    const unary: number[][] = [], dissonant: boolean[][] = []
    const weights = steps.map(t => metricWeight(t, meter, Math.floor(t / bar) * bar))
    steps.forEach((t, i) => {
        const others = sounding(fixed, t)
        const weight = weights[i] as number
        const chord = chordAt(t)
        const last = i === steps.length - 1
        unary.push(pitches.map(p => {
            let cost = 0
            for (const o of others) {
                const interval = Math.abs(p - o.pitch) % 12
                if (p === o.pitch) {cost += request.sameTrack(voice, o.voice) ? 1000 : 4}
                if (interval === 1 || interval === 11) {cost += weight >= 3 ? 14 : weight === 2 ? 8 : 1.5}
                else if (interval === 2 || interval === 10 || interval === 6) {cost += weight >= 3 ? 5 : weight === 2 ? 2 : 0.5}
                if (higher.includes(o.voice) && p > o.pitch) {cost += 6}
                if (lower.includes(o.voice) && p < o.pitch) {cost += 6}
            }
            if (!chord.tones.includes(p % 12)) {cost += weight >= 3 ? 4 : weight === 2 ? 1.5 : 0.3}
            if (last && !chord.tones.includes(p % 12)) {cost += 1000}
            cost += Math.abs(p - (range[0] + range[1]) / 2) * 0.05
            return cost
        }))
        dissonant.push(pitches.map(p => others.some(o => [1, 2, 6, 10, 11].includes(Math.abs(p - o.pitch) % 12)) || !chord.tones.includes(p % 12)))
    })
    // the other voices that move between consecutive steps, worked out once per step
    const movers: { from: number; to: number }[][] = steps.map((t1, i) => {
        if (i === 0 && start === null) {return []}
        // a checker compares consecutive onsets of the two voices: the other voice's pitch just before this step
        const before = sounding(fixed, t1 - 1)
        return sounding(fixed, t1).flatMap(o1 => {
            const o0 = before.find(x => x.voice === o1.voice)
            return o0 === undefined || o0.pitch === o1.pitch ? [] : [{ from: o0.pitch, to: o1.pitch }]
        })
    })
    const parallel = (i: number, p0: number, p1: number): boolean => {
        if (p0 === p1) {return false}
        for (const o of movers[i] as { from: number; to: number }[]) {
            if ((p1 - p0) * (o.to - o.from) <= 0) {continue}
            const a = Math.abs(p0 - o.from) % 12, b = Math.abs(p1 - o.to) % 12
            if (a === b && (b === 0 || b === 7)) {return true}
        }
        return false
    }
    const move = (p0: number, p1: number): number => {
        const leap = Math.abs(p1 - p0)
        return leap === 0 ? 2 : leap <= 2 ? 0 : leap <= 4 ? 1 : leap <= 7 ? 3 : leap <= 12 ? 6 : Number.POSITIVE_INFINITY
    }
    const n = pitches.length
    // state (a, b): pitch index at step i-1 and step i
    const INF = Number.POSITIVE_INFINITY
    let cost = new Array<number>(n * n).fill(INF)
    const back: Int32Array[] = []
    const startIndex = start === null ? -1 : pitches.indexOf(start)
    for (let b = 0; b < n; b++) {
        const p1 = pitches[b] as number
        if (start !== null) {
            if (parallel(0, start, p1)) {continue}
            // the previous pitch (the entry's last note) may lie outside the free range: keep it as a pseudo-state
            const a = startIndex >= 0 ? startIndex : b
            cost[a * n + b] = Math.min(cost[a * n + b] as number, (unary[0] as number[])[b] as number + move(start, p1))
        } else {
            cost[b * n + b] = (unary[0] as number[])[b] as number
        }
    }
    for (let i = 1; i < steps.length; i++) {
        const next = new Array<number>(n * n).fill(INF)
        const from2 = new Int32Array(n * n).fill(-1)
        for (let a = 0; a < n; a++) {
            for (let b = 0; b < n; b++) {
                const base = cost[a * n + b] as number
                if (base === INF) {continue}
                const pa = i === 1 && start !== null && startIndex < 0 ? start : pitches[a] as number
                const pb = pitches[b] as number
                for (let c = 0; c < n; c++) {
                    const pc = pitches[c] as number
                    let total = base + ((unary[i] as number[])[c] as number) + move(pb, pc)
                    if (total >= (next[b * n + c] as number)) {continue}
                    if (parallel(i, pb, pc)) {continue}
                    // after a leap, step back the other way
                    if (Math.abs(pb - pa) >= 5 && ((pc - pb) * (pb - pa) > 0 || Math.abs(pc - pb) > 2)) {total += 3}
                    // do not wobble between two notes
                    if (pc === pa && pb !== pc) {total += 1.5}
                    // a dissonance on a weak step is fine as a passing tone: stepwise in and out in one direction
                    if ((weights[i - 1] as number) < 2 && (dissonant[i - 1] as boolean[])[b] && Math.abs(pb - pa) <= 2 && Math.abs(pc - pb) <= 2 && (pb - pa) * (pc - pb) > 0) {total -= 1}
                    if (total < (next[b * n + c] as number)) {
                        next[b * n + c] = total
                        from2[b * n + c] = a
                    }
                }
            }
        }
        if (next.every(x => x === INF)) {throw new FugueError(`No counterpoint for ${voice} fits at beat ${(steps[i] as number) / QUARTER + 1} without parallels`)}
        cost = next
        back.push(from2)
    }
    let best = 0
    for (let s = 1; s < n * n; s++) {if ((cost[s] as number) < (cost[best] as number)) {best = s}}
    if (cost[best] === INF) {throw new FugueError(`No counterpoint for ${voice} fits`)}
    const path: number[] = []
    let a = Math.floor(best / n), b = best % n
    path.push(b)
    for (let i = steps.length - 1; i >= 1; i--) {
        const prev = (back[i - 1] as Int32Array)[a * n + b] as number
        path.push(a)
        b = a
        a = prev
    }
    path.reverse()
    return steps.map((t, i) => ({
        voice, start: t, duration: i === steps.length - 1 ? to - t : grid, pitch: pitches[path[i] as number] as number, entry: false,
    }))
}

/** Entries in turn, then free counterpoint for each voice after its entry, to the end of the section. */
export const composeFugue = (request: FugueRequest): FugueNote[] => {
    const { voices, subjectLength, length, key } = request
    if (subjectLength * voices.length > length) {
        throw new FugueError(`A fugue for ${voices.length} voices with a ${subjectLength / (QUARTER * 4 * request.meter[0] / request.meter[1])}-bar subject needs at least ${voices.length} times that many bars`)
    }
    const last = request.subject.at(-1)
    if (last === undefined || last.start + last.duration > subjectLength) {throw new FugueError("The subject must fit its length")}
    const answer = answerOf(request.subject, key)
    const fixed: FugueNote[] = []
    const entryEnd = new Map<FugueVoice, { end: number; pitch: number }>()
    voices.forEach((voice, i) => {
        const line = fitOctave(i % 2 === 0 ? request.subject : answer, FUGUE_RANGES[voice])
        if (line === null) {throw new FugueError(`The ${i % 2 === 0 ? "subject" : "answer"} spans more than the ${voice} voice can sing; keep the subject within an octave and a fifth`)}
        const offset = i * subjectLength
        for (const n of line) {fixed.push({ voice, start: offset + n.start, duration: n.duration, pitch: n.pitch, entry: true })}
        const lastNote = line.at(-1)
        entryEnd.set(voice, { end: offset + subjectLength, pitch: lastNote?.pitch ?? 0 })
    })
    // free counterpoint in the order voices finish their entries; the pedal moves in half notes
    for (const voice of voices) {
        const after = entryEnd.get(voice)
        if (after === undefined || after.end >= length) {continue}
        const grid = voice === "B" ? QUARTER * 2 : QUARTER
        fixed.push(...freeLine(voice, after.end, length, grid, after.pitch, fixed, request))
    }
    return fixed.sort((a, b) => a.start - b.start || HIGH_TO_LOW.indexOf(a.voice) - HIGH_TO_LOW.indexOf(b.voice))
}
