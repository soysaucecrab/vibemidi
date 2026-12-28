// Key and chord analysis of notes. Pure functions on song positions in PPQN (quarter note = 960).

import { QUARTER } from "./time.ts"

export type AnalysisNote = {
    readonly start: number
    readonly duration: number
    readonly pitch: number
    readonly velocity?: number
}

export const PITCH_NAMES: readonly string[] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

// ------------------------------------------------------------------ key

export type Mode = "major" | "minor"
export type Key = { readonly tonic: number; readonly mode: Mode }
export type KeyEstimate = Key & { readonly score: number; readonly ranking: readonly (Key & { readonly score: number })[] }

/** Key profiles, tonic first. Krumhansl & Kessler (1982), and Albrecht & Shanahan (2013) which did better on pop. */
export const KEY_PROFILES = {
    krumhansl: {
        major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
        minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
    },
    albrecht: {
        major: [0.238, 0.006, 0.111, 0.006, 0.137, 0.094, 0.016, 0.214, 0.009, 0.08, 0.008, 0.081],
        minor: [0.22, 0.006, 0.104, 0.123, 0.019, 0.103, 0.012, 0.214, 0.062, 0.022, 0.061, 0.052],
    },
} as const

export type KeyProfile = keyof typeof KEY_PROFILES

export type KeyOptions = {
    /** Default "albrecht" */
    readonly profile?: KeyProfile
    /** Extra weight for the lowest sounding note at each onset. Default 1 */
    readonly bassWeight?: number
}

export const keyName = (key: Key): string => PITCH_NAMES[key.tonic] + (key.mode === "minor" ? "m" : "")

/** Duration-weighted pitch-class histogram of the notes that overlap [from, to). */
export const pitchClassWeights = (notes: readonly AnalysisNote[], from = -Infinity, to = Infinity): number[] => {
    const weights = new Array<number>(12).fill(0)
    for (const note of notes) {
        const overlap = Math.min(to, note.start + note.duration) - Math.max(from, note.start)
        if (overlap > 0) {weights[note.pitch % 12] = (weights[note.pitch % 12] ?? 0) + overlap}
    }
    return weights
}

const correlation = (a: readonly number[], b: readonly number[]): number => {
    const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length
    const ma = mean(a), mb = mean(b)
    let num = 0, da = 0, db = 0
    for (let i = 0; i < a.length; i++) {
        const x = (a[i] ?? 0) - ma, y = (b[i] ?? 0) - mb
        num += x * y
        da += x * x
        db += y * y
    }
    return da === 0 || db === 0 ? 0 : num / Math.sqrt(da * db)
}

/** Notes that are the lowest sounding pitch when they start. */
export const bassLine = (notes: readonly AnalysisNote[]): AnalysisNote[] => {
    const sorted = [...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const out: AnalysisNote[] = []
    const sounding: AnalysisNote[] = []
    for (const note of sorted) {
        for (let i = sounding.length - 1; i >= 0; i--) {
            const other = sounding[i] as AnalysisNote
            if (other.start + other.duration <= note.start) {sounding.splice(i, 1)}
        }
        if (!sounding.some(other => other.pitch < note.pitch)) {out.push(note)}
        sounding.push(note)
    }
    return out
}

/** Key-profile correlation (Krumhansl-Schmuckler) over all 24 keys. Returns null when there are no notes. */
export const detectKey = (notes: readonly AnalysisNote[], from?: number, to?: number, options: KeyOptions = {}): KeyEstimate | null => {
    const profiles = KEY_PROFILES[options.profile ?? "albrecht"]
    const bassWeight = options.bassWeight ?? 1
    const weights = pitchClassWeights(notes, from, to)
    if (bassWeight > 0) {
        pitchClassWeights(bassLine(notes), from, to).forEach((w, i) => {weights[i] = (weights[i] ?? 0) + bassWeight * w})
    }
    if (weights.every(w => w === 0)) {return null}
    const ranking: (Key & { score: number })[] = []
    for (let tonic = 0; tonic < 12; tonic++) {
        for (const [mode, profile] of [["major", profiles.major], ["minor", profiles.minor]] as const) {
            const rotated = profile.map((_, i) => profile[(i - tonic + 12) % 12] ?? 0)
            ranking.push({ tonic, mode, score: correlation(weights, rotated) })
        }
    }
    ranking.sort((a, b) => b.score - a.score)
    const best = ranking[0] as Key & { score: number }
    return { tonic: best.tonic, mode: best.mode, score: best.score, ranking }
}

// ------------------------------------------------------------------ chords

export type Quality = "M" | "m" | "dim" | "aug" | "sus2" | "sus4" | "7" | "M7" | "m7" | "m7b5" | "dim7" | "6" | "m6"

export const QUALITY_INTERVALS: Readonly<Record<Quality, readonly number[]>> = {
    M: [0, 4, 7],
    m: [0, 3, 7],
    dim: [0, 3, 6],
    aug: [0, 4, 8],
    sus2: [0, 2, 7],
    sus4: [0, 5, 7],
    "7": [0, 4, 7, 10],
    M7: [0, 4, 7, 11],
    m7: [0, 3, 7, 10],
    m7b5: [0, 3, 6, 10],
    dim7: [0, 3, 6, 9],
    "6": [0, 4, 7, 9],
    m6: [0, 3, 7, 9],
}

const QUALITIES = Object.keys(QUALITY_INTERVALS) as Quality[]

export type Chord = { readonly root: number; readonly quality: Quality; readonly bass: number }

/** Triad family used for "major/minor" scoring: dominant and major sevenths count as major, and so on. */
export const chordFamily = (quality: string): "maj" | "min" | "dim" | "aug" | "sus" | "other" => {
    if (["M", "7", "D7", "M7", "6", "maj", "maj7", "9", "M9", "add9"].includes(quality)) {return "maj"}
    if (["m", "m7", "m6", "mM7", "min", "min7", "m9"].includes(quality)) {return "min"}
    if (["dim", "dim7", "m7b5", "hdim7", "o", "o7", "ø"].includes(quality)) {return "dim"}
    if (["aug", "+", "aug7", "+7"].includes(quality)) {return "aug"}
    if (quality.startsWith("sus")) {return "sus"}
    return "other"
}

export const chordName = (chord: Chord): string => {
    const base = PITCH_NAMES[chord.root] + (chord.quality === "M" ? "" : chord.quality)
    return chord.bass === chord.root ? base : `${base}/${PITCH_NAMES[chord.bass]}`
}

export type ChordOptions = {
    /** Analysis step in PPQN. Default one quarter note */
    readonly step?: number
    /** Cost of changing chord between steps, relative to a full-scale emission. Default 0.35 */
    readonly changeCost?: number
    /** Bonus for chords whose tones all belong to the key's scale. Default 0.08 */
    readonly diatonicBonus?: number
    /** Key to favour; detected from the notes when omitted */
    readonly key?: Key | null
    /**
     * The bass of a step is the lowest note sounding in a window of this length around it, aligned to `from`
     * (PPQN). Default: the step itself. A half-bar window scored the same on POP909-CL dev (88.1 vs 88.2 %), a whole
     * bar worse (84.0 %): pop harmony moves within the bar.
     */
    readonly bassWindow?: number
}

export type ChordSegment = Chord & { readonly from: number; readonly to: number }

const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]
const MINOR_SCALE = [0, 2, 3, 5, 7, 8, 10, 11] // natural minor plus the leading tone

const scaleOf = (key: Key): Set<number> =>
    new Set((key.mode === "major" ? MAJOR_SCALE : MINOR_SCALE).map(i => (i + key.tonic) % 12))

type Candidate = { readonly root: number; readonly quality: Quality; readonly tones: Set<number>; readonly diatonic: boolean }

const candidates = (key: Key | null): Candidate[] => {
    const scale = key === null ? null : scaleOf(key)
    const out: Candidate[] = []
    for (let root = 0; root < 12; root++) {
        for (const quality of QUALITIES) {
            const tones = new Set(QUALITY_INTERVALS[quality].map(i => (i + root) % 12))
            out.push({ root, quality, tones, diatonic: scale !== null && [...tones].every(t => scale.has(t)) })
        }
    }
    return out
}

/** How well a chord explains one step's pitch classes, roughly in [-1, 1.3]. */
const emission = (candidate: Candidate, weights: readonly number[], total: number, bass: number | null, diatonicBonus: number): number => {
    let inside = 0
    let missing = 0
    for (let pc = 0; pc < 12; pc++) {
        const w = (weights[pc] as number) / total
        if (candidate.tones.has(pc)) {
            inside += w
            if (w < 0.03) {missing++}
        }
    }
    const outside = 1 - inside
    let score = inside - 0.9 * outside - 0.12 * missing
    if (bass !== null) {
        if (bass === candidate.root) {score += 0.15} else if (candidate.tones.has(bass)) {score += 0.04} else {score -= 0.05}
    }
    if (candidate.tones.size > 3) {score -= 0.04}
    if (candidate.quality === "M" || candidate.quality === "m") {score += 0.03}
    if (candidate.diatonic) {score += diatonicBonus}
    return score
}

/**
 * Chord recognition by template matching per step and Viterbi smoothing across steps. Steps with no sounding
 * notes keep the previous chord. Returns merged segments.
 */
export const detectChords = (notes: readonly AnalysisNote[], from: number, to: number, options: ChordOptions = {}): ChordSegment[] => {
    const step = options.step ?? QUARTER
    const changeCost = options.changeCost ?? 0.35
    const diatonicBonus = options.diatonicBonus ?? 0.08
    const key = options.key === undefined ? detectKey(notes, from, to) : options.key
    const list = candidates(key)
    const bassWindow = options.bassWindow ?? step
    const steps: { from: number; to: number; weights: number[]; total: number; bass: number | null }[] = []
    for (let t = from; t < to; t += step) {
        const end = Math.min(to, t + step)
        const weights = pitchClassWeights(notes, t, end)
        const total = weights.reduce((s, w) => s + w, 0)
        const windowStart = from + Math.floor((t - from) / bassWindow) * bassWindow
        const windowEnd = Math.max(end, windowStart + bassWindow)
        let bass: number | null = null
        let lowest = Infinity
        for (const note of notes) {
            if (note.start < windowEnd && note.start + note.duration > windowStart && note.pitch < lowest) {
                lowest = note.pitch
                bass = note.pitch % 12
            }
        }
        steps.push({ from: t, to: end, weights, total, bass })
    }
    if (steps.length === 0) {return []}
    // Viterbi: score[c] = best path score ending in candidate c
    let score = list.map(() => 0)
    const back: number[][] = []
    steps.forEach((s, i) => {
        const emit = s.total > 0 ? list.map(c => emission(c, s.weights, s.total, s.bass, diatonicBonus)) : list.map(() => 0)
        if (i === 0) {
            score = emit
            back.push(list.map((_, c) => c))
            return
        }
        const prev = score
        let bestPrev = 0
        for (let c = 1; c < list.length; c++) {if ((prev[c] ?? 0) > (prev[bestPrev] ?? 0)) {bestPrev = c}}
        const pointers: number[] = []
        score = list.map((_, c) => {
            const stay = prev[c] ?? 0
            const move = (prev[bestPrev] ?? 0) - changeCost
            pointers.push(stay >= move ? c : bestPrev)
            return Math.max(stay, move) + (emit[c] ?? 0)
        })
        back.push(pointers)
    })
    let current = 0
    for (let c = 1; c < list.length; c++) {if ((score[c] ?? 0) > (score[current] ?? 0)) {current = c}}
    const path = new Array<number>(steps.length).fill(0)
    for (let i = steps.length - 1; i >= 0; i--) {
        path[i] = current
        current = back[i]?.[current] ?? 0
    }
    // A silent step keeps the chord before it rather than changing early
    for (let i = 1; i < steps.length; i++) {
        if ((steps[i]?.total ?? 0) === 0) {path[i] = path[i - 1] ?? 0}
    }
    const segments: ChordSegment[] = []
    steps.forEach((s, i) => {
        const candidate = list[path[i] ?? 0] as Candidate
        const bass = s.bass !== null && candidate.tones.has(s.bass) ? s.bass : candidate.root
        const last = segments.at(-1)
        if (last && last.root === candidate.root && last.quality === candidate.quality) {
            segments[segments.length - 1] = { ...last, to: s.to }
        } else {
            segments.push({ root: candidate.root, quality: candidate.quality, bass, from: s.from, to: s.to })
        }
    })
    return segments
}

/** The chord sounding longest within [from, to), from a list of segments with arbitrary labels. */
export const dominantInSpan = <T extends { readonly from: number; readonly to: number }>(segments: readonly T[], from: number, to: number): T | null => {
    let best: T | null = null
    let bestOverlap = 0
    for (const segment of segments) {
        const overlap = Math.min(to, segment.to) - Math.max(from, segment.from)
        if (overlap > bestOverlap) {
            best = segment
            bestOverlap = overlap
        }
    }
    return best
}

// ------------------------------------------------------------------ song key

/** How strongly each chord role points at a key: [interval from tonic, qualities, weight]. */
const MAJOR_ROLES: readonly (readonly [number, readonly string[], number])[] = [
    [0, ["M", "M7", "6", "sus2", "sus4"], 2], [5, ["M", "M7", "6", "sus2", "sus4"], 1], [7, ["M", "7", "sus4", "sus2"], 1.2],
    [9, ["m", "m7"], 1], [2, ["m", "m7"], 0.8], [4, ["m", "m7"], 0.5],
]
const MINOR_ROLES: readonly (readonly [number, readonly string[], number])[] = [
    [0, ["m", "m7", "m6", "sus2", "sus4"], 2], [5, ["m", "m7"], 1], [7, ["M", "7", "m", "m7"], 1], [8, ["M", "M7"], 1],
    [3, ["M", "M7"], 0.6], [10, ["M", "7"], 0.8],
]

/** Time-weighted fit of chords to a key's functions: tonic counts most, chords outside the key count against. */
export const chordRoleScore = (chords: readonly ChordSegment[], key: Key): number => {
    const roles = key.mode === "major" ? MAJOR_ROLES : MINOR_ROLES
    let total = 0
    let score = 0
    for (const chord of chords) {
        const length = chord.to - chord.from
        const interval = (chord.root - key.tonic + 12) % 12
        const role = roles.find(([r, qualities]) => r === interval && qualities.includes(chord.quality))
        score += (role ? role[2] : -0.5) * length
        total += length
    }
    return total === 0 ? 0 : score / total
}

const tonicFit = (chord: ChordSegment | undefined, key: Key): number => {
    if (chord === undefined || chord.root !== key.tonic) {return 0}
    const minor = ["m", "m7", "m6"].includes(chord.quality)
    return (key.mode === "minor") === minor ? 1 : 0.3
}

export type SongKeyOptions = KeyOptions & {
    /** Weight of the chord-role fit. Default 0.3 */
    readonly roleWeight?: number
    /** Bonus when the last chord is the tonic chord. Default 0.2 */
    readonly finalWeight?: number
}

/**
 * The key of a whole passage: profile correlation plus how the chords behave in each candidate key and whether the
 * passage ends on its tonic. Weights were chosen on a POP909-CL dev split (90-91 % there), never on the test set.
 */
export const detectSongKey = (notes: readonly AnalysisNote[], from?: number, to?: number, options: SongKeyOptions = {}): KeyEstimate | null => {
    const profile = detectKey(notes, from, to, options)
    if (profile === null) {return null}
    const start = from ?? Math.min(...notes.map(n => n.start))
    const end = to ?? Math.max(...notes.map(n => n.start + n.duration))
    const chords = detectChords(notes, start, end, { key: null })
    const roleWeight = options.roleWeight ?? 0.3
    const finalWeight = options.finalWeight ?? 0.2
    const ranking = profile.ranking.map(k => ({
        tonic: k.tonic, mode: k.mode,
        score: k.score + roleWeight * chordRoleScore(chords, k) + finalWeight * tonicFit(chords.at(-1), k),
    })).sort((a, b) => b.score - a.score)
    const best = ranking[0] as Key & { score: number }
    return { tonic: best.tonic, mode: best.mode, score: best.score, ranking }
}

// ------------------------------------------------------------------ reporting a key

/** The relative major of a minor key, or the relative minor of a major key: same key signature. */
export const relativeKey = (key: Key): Key =>
    key.mode === "major" ? { tonic: (key.tonic + 9) % 12, mode: "minor" } : { tonic: (key.tonic + 3) % 12, mode: "major" }

export type KeyReport = {
    readonly key: Key
    /** Same key signature, other mode */
    readonly relative: Key
    /** Score lead over the relative key. Small means the passage could be heard either way */
    readonly margin: number
    readonly ambiguous: boolean
}

/**
 * Below this lead the relative key is reported as a real alternative. On a POP909-CL dev split about 5 % of pieces
 * fall below it; the key signature itself (key or relative) was right for 96-100 %.
 */
export const AMBIGUOUS_KEY_MARGIN = 0.1

export const keyReport = (estimate: KeyEstimate): KeyReport => {
    const relative = relativeKey(estimate)
    const other = estimate.ranking.find(k => k.tonic === relative.tonic && k.mode === relative.mode)
    const margin = other === undefined ? Infinity : estimate.score - other.score
    return { key: { tonic: estimate.tonic, mode: estimate.mode }, relative, margin, ambiguous: margin < AMBIGUOUS_KEY_MARGIN }
}
