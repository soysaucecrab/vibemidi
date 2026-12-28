// Note transforms for edits: pure functions from a note list to a new note list. A note that survives keeps its id;
// a changed note keeps its id with new values; a removed note is absent. Positions are song PPQN.

import { QUARTER, barLength, type Meter } from "./time.ts"

export type EditableNote = {
    readonly id: string
    readonly start: number
    readonly duration: number
    readonly pitch: number
    /** 0..1 */
    readonly velocity: number
}

export type NoteOp = "thin" | "transpose" | "velocity" | "legato" | "staccato" | "quantize" | "humanize"

/** What each operation does and which words ask for it (SPEC 6.3): data, so contributors can extend it. */
export const NOTE_OPS: Readonly<Record<NoteOp, {
    readonly kind: "notes" | "performance"
    readonly expressions: { readonly ko: readonly string[]; readonly en: readonly string[] }
    readonly amount: string
    readonly defaultAmount: number
}>> = {
    thin: {
        kind: "notes",
        expressions: { ko: ["덜 바쁘게", "단순하게", "음 좀 빼", "여유 있게"], en: ["less busy", "simpler", "sparser"] },
        amount: "0..1, share of the weak-beat notes to remove; downbeats always stay",
        defaultAmount: 0.5,
    },
    transpose: {
        kind: "notes",
        expressions: { ko: ["올려", "내려", "옥타브 위로", "반음 올려"], en: ["up", "down", "an octave higher"] },
        amount: "semitones, -24..24",
        defaultAmount: 12,
    },
    velocity: {
        kind: "performance",
        expressions: { ko: ["세게 쳐", "여리게", "강하게", "부드럽게 쳐"], en: ["play harder", "play softer"] },
        amount: "-1..1, relative change of velocity",
        defaultAmount: 0.2,
    },
    legato: {
        kind: "performance",
        expressions: { ko: ["이어지게", "레가토로", "끊기지 않게"], en: ["legato", "connected"] },
        amount: "0..1, how much of each gap to the next note to fill",
        defaultAmount: 0.8,
    },
    staccato: {
        kind: "performance",
        expressions: { ko: ["짧게 끊어서", "스타카토로", "톡톡 튀게"], en: ["staccato", "short and detached"] },
        amount: "0..1, how much to shorten each note (1 keeps 30 %)",
        defaultAmount: 0.6,
    },
    quantize: {
        kind: "performance",
        expressions: { ko: ["박자 맞춰", "칼박으로", "정박으로"], en: ["quantize", "tighten the timing"] },
        amount: "0..1, strength towards the sixteenth-note grid",
        defaultAmount: 1,
    },
    humanize: {
        kind: "performance",
        expressions: { ko: ["사람이 친 것처럼", "자연스럽게", "기계 같지 않게"], en: ["humanize", "less robotic"] },
        amount: "0..1, size of the timing and velocity variations",
        defaultAmount: 0.5,
    },
}

export class TransformError extends Error {
    override name = "TransformError"
}

/** Notes closer than this count as starting together. */
const ONSET_TOLERANCE = QUARTER / 16

/** 4 = downbeat, 3 = strong mid-bar beat, 2 = other beat, 1 = half beat, 0 = finer. */
export const metricWeight = (start: number, meter: Meter, barStart = 0): number => {
    const bar = barLength(meter)
    const beat = (QUARTER * 4) / meter[1]
    const pos = (((start - barStart) % bar) + bar) % bar
    const near = (grid: number) => {
        const r = pos % grid
        return r <= ONSET_TOLERANCE || grid - r <= ONSET_TOLERANCE
    }
    if (pos <= ONSET_TOLERANCE || bar - pos <= ONSET_TOLERANCE) {return 4}
    const [numerator, denominator] = meter
    const strongMid = numerator === 4 ? 2 * beat : numerator === 6 && denominator === 8 ? 3 * beat : null
    if (strongMid !== null && Math.abs(pos - strongMid) <= ONSET_TOLERANCE) {return 3}
    if (near(beat)) {return 2}
    if (near(beat / 2)) {return 1}
    return 0
}

const groupOnsets = (notes: readonly EditableNote[]): EditableNote[][] => {
    const sorted = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const groups: EditableNote[][] = []
    for (const note of sorted) {
        const last = groups.at(-1)
        if (last !== undefined && note.start - (last[0] as EditableNote).start <= ONSET_TOLERANCE) {last.push(note)} else {groups.push([note])}
    }
    return groups
}

/**
 * "Less busy": removes onsets on weak beats first (finest subdivisions, then half beats, then beats), never the
 * downbeat. Chords go as a whole. In a single line, the note before a removed one is held until the next note that
 * stays, so the line does not turn into gaps.
 */
export const thin = (notes: readonly EditableNote[], amount: number, meter: Meter): EditableNote[] => {
    if (amount <= 0 || notes.length === 0) {return [...notes]}
    const groups = groupOnsets(notes)
    const single = groups.every(g => g.length === 1)
    const removable = groups
        .map((group, index) => ({ group, index, weight: metricWeight((group[0] as EditableNote).start, meter) }))
        .filter(g => g.weight < 4)
        // weakest first; within a level, every other one before its neighbours so the result stays even
        .sort((a, b) => a.weight - b.weight || (a.index % 2) - (b.index % 2) || a.index - b.index)
    const count = Math.round(Math.min(1, amount) * removable.length)
    const removed = new Set(removable.slice(0, count).map(g => g.index))
    const out: EditableNote[] = []
    groups.forEach((group, index) => {
        if (removed.has(index)) {return}
        if (!single) {
            out.push(...group)
            return
        }
        const note = group[0] as EditableNote
        // hold through the removed notes that follow, up to the next kept onset
        let end = note.start + note.duration
        for (let next = index + 1; next < groups.length && removed.has(next); next++) {
            const gone = (groups[next] as EditableNote[])[0] as EditableNote
            end = Math.max(end, gone.start + gone.duration)
        }
        const nextKept = groups.slice(index + 1).find((_, i) => !removed.has(index + 1 + i))
        if (nextKept !== undefined) {end = Math.min(end, (nextKept[0] as EditableNote).start)}
        out.push(end === note.start + note.duration ? note : { ...note, duration: end - note.start })
    })
    return out
}

export const transpose = (notes: readonly EditableNote[], semitones: number): EditableNote[] => {
    if (!Number.isInteger(semitones)) {throw new TransformError("Transposition must be whole semitones")}
    return notes.map(note => {
        const pitch = note.pitch + semitones
        if (pitch < 0 || pitch > 127) {throw new TransformError(`Note ${note.pitch} would leave the MIDI range`)}
        return semitones === 0 ? note : { ...note, pitch }
    })
}

const clampVelocity = (v: number) => Math.min(1, Math.max(0.01, v))

export const scaleVelocity = (notes: readonly EditableNote[], amount: number): EditableNote[] =>
    notes.map(note => amount === 0 ? note : { ...note, velocity: Math.round(clampVelocity(note.velocity * (1 + amount)) * 1000) / 1000 })

/** Fills `amount` of the gap between each note and the next onset of the line. */
export const legato = (notes: readonly EditableNote[], amount: number): EditableNote[] => {
    const groups = groupOnsets(notes)
    return groups.flatMap((group, i) => {
        const next = groups[i + 1]
        if (next === undefined) {return group}
        const nextStart = (next[0] as EditableNote).start
        return group.map(note => {
            const gap = nextStart - (note.start + note.duration)
            return gap > 0 && amount > 0 ? { ...note, duration: Math.round(note.duration + amount * gap) } : note
        })
    })
}

export const staccato = (notes: readonly EditableNote[], amount: number): EditableNote[] =>
    notes.map(note => amount <= 0 ? note : { ...note, duration: Math.max(QUARTER / 16, Math.round(note.duration * (1 - 0.7 * Math.min(1, amount)))) })

/** Moves starts towards the grid (default sixteenth notes); lengths stay. */
export const quantize = (notes: readonly EditableNote[], strength: number, grid = QUARTER / 4): EditableNote[] =>
    notes.map(note => {
        const target = Math.round(note.start / grid) * grid
        const start = Math.round(note.start + Math.min(1, strength) * (target - note.start))
        return start === note.start ? note : { ...note, start: Math.max(0, start) }
    })

/** Deterministic pseudo-random numbers, so the same request gives the same result. */
const mulberry32 = (seed: number) => () => {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

const hash = (text: string): number => {
    let h = 2166136261
    for (let i = 0; i < text.length; i++) {h = Math.imul(h ^ text.charCodeAt(i), 16777619)}
    return h >>> 0
}

/** Small timing (up to 1/32 note at amount 1) and velocity (up to ±0.12) variations. Chords move together. */
export const humanize = (notes: readonly EditableNote[], amount: number): EditableNote[] => {
    if (amount <= 0) {return [...notes]}
    const groups = groupOnsets(notes)
    return groups.flatMap(group => {
        const random = mulberry32(hash(group.map(n => n.id).join("|")))
        const shift = Math.round((random() * 2 - 1) * amount * (QUARTER / 8))
        return group.map(note => ({
            ...note,
            start: Math.max(0, note.start + shift),
            velocity: Math.round(clampVelocity(note.velocity + (random() * 2 - 1) * 0.12 * amount) * 1000) / 1000,
        }))
    })
}

/** Same pitch must not overlap itself: the earlier note is cut where the next one starts. */
export const removeOverlaps = (notes: readonly EditableNote[]): EditableNote[] => {
    const sorted = [...notes].sort((a, b) => a.pitch - b.pitch || a.start - b.start)
    const out: EditableNote[] = []
    sorted.forEach((note, i) => {
        const next = sorted[i + 1]
        if (next !== undefined && next.pitch === note.pitch && note.start + note.duration > next.start) {
            out.push({ ...note, duration: Math.max(1, next.start - note.start) })
        } else {
            out.push(note)
        }
    })
    return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
}

export const applyNoteOp = (notes: readonly EditableNote[], op: NoteOp, amount: number, meter: Meter): EditableNote[] => {
    switch (op) {
        case "thin": return thin(notes, amount, meter)
        case "transpose": return transpose(notes, Math.round(amount))
        case "velocity": return scaleVelocity(notes, amount)
        case "legato": return legato(notes, amount)
        case "staccato": return staccato(notes, amount)
        case "quantize": return quantize(notes, amount)
        case "humanize": return humanize(notes, amount)
    }
}
