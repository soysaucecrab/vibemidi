// Four-part voice leading by search: every way to voice each chord in range, then the cheapest path through them
// (dynamic programming). Parallel fifths and octaves are forbidden outright; the rest is cost: movement, leaps,
// doubling, spacing, overlaps, and the resolution of sevenths and leading tones. This is the code side of SPEC 6.5:
// the model picks chords, code places the voices.

import type { ParsedChord, ParsedKey } from "./chords.ts"

export type Voicing = { readonly S: number; readonly A: number; readonly T: number; readonly B: number }
export type VoiceName = keyof Voicing
export type VoiceRanges = Readonly<Record<VoiceName, readonly [number, number]>>

/** Chorale voices for organ: pedal bass, manuals above */
export const ORGAN_CHORALE: VoiceRanges = { S: [60, 79], A: [53, 72], T: [48, 67], B: [36, 60] }
export const PIANO_CHORALE: VoiceRanges = { S: [60, 81], A: [53, 74], T: [45, 67], B: [33, 57] }

export type Slot = {
    readonly chord: ParsedChord
    /** Where a free soprano should be (the section's melodic arch); ignored when `soprano` is given */
    readonly sopranoTarget?: number
    /** A melody note the soprano must have at the slot start (melody texture) */
    readonly soprano?: number
    /** The soprano's last pitch before this slot, when a melody moved inside the previous slot */
    readonly sopranoBefore?: number
    /** A cadence (end of a section): an inversion costs much more here */
    readonly cadence?: boolean
}

export class VoicingError extends Error {
    override name = "VoicingError"
    /** 0-based index of the chord that could not be voiced */
    readonly index: number
    constructor(message: string, index: number) {
        super(message)
        this.index = index
    }
}

const VOICES: readonly VoiceName[] = ["S", "A", "T", "B"]
const PAIRS: readonly (readonly [VoiceName, VoiceName])[] = [["S", "A"], ["S", "T"], ["S", "B"], ["A", "T"], ["A", "B"], ["T", "B"]]

const pitchesOf = (range: readonly [number, number], pcs: readonly number[]): number[] => {
    const out: number[] = []
    for (let p = range[0]; p <= range[1]; p++) {if (pcs.includes(p % 12)) {out.push(p)}}
    return out
}

/** Every voicing of a slot's chord within the ranges, with its own (static) cost. */
const candidates = (slot: Slot, ranges: VoiceRanges, key: ParsedKey): { v: Voicing; cost: number }[] => {
    const { chord } = slot
    const out: { v: Voicing; cost: number }[] = []
    const sopranos = slot.soprano === undefined ? pitchesOf(ranges.S, chord.tones) : [slot.soprano]
    // the bass: as written for a slash chord; otherwise root position, or an inversion at a price
    const basses: { pc: number; cost: number }[] = chord.slash ? [{ pc: chord.bass, cost: 0 }] : chord.tones.flatMap(pc => {
        const interval = (pc - chord.root + 12) % 12
        const cost = interval === 0 ? 0 : interval === 3 || interval === 4 ? 3 : interval === 10 || interval === 11 ? 5 : interval === 7 ? 9 : null
        return cost === null ? [] : [{ pc, cost: cost * (slot.cadence === true ? 4 : 1) }]
    })
    for (const bass of basses) for (const B of pitchesOf(ranges.B, [bass.pc])) {
        for (const T of pitchesOf(ranges.T, chord.tones)) {
            if (T <= B || T - B > 24) {continue}
            for (const A of pitchesOf(ranges.A, chord.tones)) {
                if (A <= T || A - T > 12) {continue}
                for (const S of sopranos) {
                    if (S <= A || S - A > 12) {continue}
                    const pcs = [B, T, A, S].map(p => p % 12)
                    if (!chord.essential.every(pc => pcs.includes(pc)) || !pcs.includes(chord.root)) {continue}
                    let cost = bass.cost
                    // in an inversion the bass note is not doubled (except the root of a second inversion is not in the bass anyway)
                    if (bass.pc !== chord.root && pcs.filter(x => x === bass.pc).length > 1) {cost += 3}
                    const fifth = (chord.root + 7) % 12
                    if (chord.tones.includes(fifth) && chord.tones.length === 3 && !pcs.includes(fifth)) {cost += 2}
                    const count = (pc: number) => pcs.filter(x => x === pc).length
                    if (chord.tones.includes(key.leadingTone) && count(key.leadingTone) > 1) {cost += 6}
                    if (chord.seventh !== null && count(chord.seventh) > 1) {cost += 8}
                    const third = chord.tones[1]
                    if (third !== undefined && chord.quality === "" && count(third) > 1) {cost += 1}
                    if (T - B > 19) {cost += 2}
                    // under a given melody note, avoid a voice a semitone (or major seventh) away when another voicing can
                    if (slot.soprano !== undefined) {
                        for (const x of [A, T, B]) {if (Math.abs(S - x) % 12 === 1 || Math.abs(S - x) % 12 === 11) {cost += 10}}
                    }
                    // a free soprano follows the section's arch and stays in its singing range
                    if (slot.soprano === undefined) {
                        cost += Math.max(0, 64 - S, S - 77) * 0.5
                        if (slot.sopranoTarget !== undefined) {cost += Math.abs(S - slot.sopranoTarget) * 1.2}
                    }
                    out.push({ v: { S, A, T, B }, cost })
                }
            }
        }
    }
    return out
}

const transition = (from: Voicing, to: Voicing, fromSlot: Slot, toSlot: Slot, key: ParsedKey): number => {
    const before: Voicing = { ...from, S: toSlot.sopranoBefore ?? from.S }
    for (const [x, y] of PAIRS) {
        const a1 = before[x], b1 = before[y], a2 = to[x], b2 = to[y]
        if (a1 === a2 || b1 === b2) {continue}
        if ((a2 - a1) * (b2 - b1) <= 0) {continue}
        const i1 = Math.abs(a1 - b1) % 12, i2 = Math.abs(a2 - b2) % 12
        if (i1 === i2 && (i2 === 0 || i2 === 7)) {return Number.POSITIVE_INFINITY}
    }
    let cost = Math.abs(to.A - from.A) + Math.abs(to.T - from.T) + 0.5 * Math.abs(to.B - from.B)
    if (toSlot.soprano === undefined) {
        // a soprano is a melody: steps are best, standing still is dull, leaps cost more the wider they are
        const leap = Math.abs(to.S - before.S)
        cost += leap === 0 ? 2 : leap <= 2 ? 0.5 : leap <= 4 ? 1.5 : leap <= 7 ? 3 : 6
    }
    // hidden fifths or octaves between the outer voices, approached by a soprano leap
    const outer = Math.abs(to.S - to.B) % 12
    if ((outer === 0 || outer === 7) && (to.S - before.S) * (to.B - from.B) > 0 && Math.abs(to.S - before.S) > 2) {cost += 3}
    // overlaps: a voice moving past where its neighbour just was
    if (to.A > before.S || to.S < from.A || to.T > from.A || to.A < from.T || to.B > from.T || to.T < from.B) {cost += 2}
    for (const v of ["A", "T"] as const) {
        const leap = Math.abs(to[v] - from[v])
        if (leap > 5) {cost += leap - 5}
    }
    if (toSlot.soprano === undefined && Math.abs(to.S - before.S) > 7) {cost += 3}
    if (Math.abs(to.B - from.B) > 12) {cost += 3}
    // a seventh resolves down by step, unless the next chord keeps it
    const seventh = fromSlot.chord.seventh
    if (seventh !== null && !toSlot.chord.tones.includes(seventh)) {
        for (const v of VOICES) {
            if (from[v] % 12 !== seventh) {continue}
            const step = from[v] - to[v]
            if (step !== 1 && step !== 2) {cost += 4}
        }
    }
    // a leading tone in the soprano rises to the tonic when the next chord has it
    if (before.S % 12 === key.leadingTone && toSlot.chord.tones.includes(key.tonic) && to.S - before.S !== 1) {cost += 3}
    return cost
}

/**
 * The cheapest voice leading through the slots. `previous` is the last chord of the previous section, so sections
 * join smoothly and without parallels across the join.
 */
export const voiceLead = (
    slots: readonly Slot[], ranges: VoiceRanges, key: ParsedKey, previous?: { readonly voicing: Voicing; readonly slot: Slot },
): Voicing[] => {
    if (slots.length === 0) {return []}
    const layers = slots.map((slot, i) => {
        const list = candidates(slot, ranges, key)
        if (list.length === 0) {
            throw new VoicingError(`ParsedChord ${i + 1} (${slot.chord.symbol}) cannot be voiced in four parts within the ranges`
                + (slot.soprano === undefined ? "" : ` under the melody note ${slot.soprano}`), i)
        }
        return list
    })
    const first = layers[0] as { v: Voicing; cost: number }[]
    let costs = first.map(c => c.cost + (previous === undefined ? 0 : transition(previous.voicing, c.v, previous.slot, slots[0] as Slot, key)))
    if (costs.every(x => x === Number.POSITIVE_INFINITY)) {
        throw new VoicingError(`No voicing of the first chord (${(slots[0] as Slot).chord.symbol}) avoids parallels from the previous section`, 0)
    }
    const back: number[][] = []
    for (let i = 1; i < layers.length; i++) {
        const layer = layers[i] as { v: Voicing; cost: number }[]
        const prevLayer = layers[i - 1] as { v: Voicing; cost: number }[]
        const next: number[] = []
        const from: number[] = []
        for (const c of layer) {
            let best = Number.POSITIVE_INFINITY, arg = -1
            for (let j = 0; j < prevLayer.length; j++) {
                const base = costs[j] as number
                if (base >= best) {continue}
                const total = base + transition((prevLayer[j] as { v: Voicing }).v, c.v, slots[i - 1] as Slot, slots[i] as Slot, key)
                if (total < best) {best = total; arg = j}
            }
            next.push(best + c.cost)
            from.push(arg)
        }
        if (next.every(x => x === Number.POSITIVE_INFINITY)) {
            throw new VoicingError(`No voicing of chord ${i + 1} (${(slots[i] as Slot).chord.symbol}) avoids parallel fifths or octaves from chord ${i}`, i)
        }
        costs = next
        back.push(from)
    }
    let index = costs.indexOf(Math.min(...costs))
    const path: Voicing[] = []
    for (let i = layers.length - 1; i >= 0; i--) {
        path.push(((layers[i] as { v: Voicing }[])[index] as { v: Voicing }).v)
        if (i > 0) {index = (back[i - 1] as number[])[index] as number}
    }
    return path.reverse()
}
