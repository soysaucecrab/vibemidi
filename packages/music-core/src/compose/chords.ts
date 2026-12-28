// Chord symbols and keys for composition. A blueprint names chords as symbols ("Cm", "G7", "Bb/D", "F#dim7");
// code turns them into pitch classes and decides which tones four voices must keep.

const NOTE_PC: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }

/** Intervals above the root for each quality suffix. */
export const CHORD_QUALITIES: Readonly<Record<string, readonly number[]>> = {
    "": [0, 4, 7],
    "m": [0, 3, 7],
    "7": [0, 4, 7, 10],
    "maj7": [0, 4, 7, 11],
    "m7": [0, 3, 7, 10],
    "mmaj7": [0, 3, 7, 11],
    "dim": [0, 3, 6],
    "dim7": [0, 3, 6, 9],
    "m7b5": [0, 3, 6, 10],
    "aug": [0, 4, 8],
    "sus2": [0, 2, 7],
    "sus4": [0, 5, 7],
    "7sus4": [0, 5, 7, 10],
    "6": [0, 4, 7, 9],
    "m6": [0, 3, 7, 9],
    "9": [0, 4, 7, 10, 2],
    "add9": [0, 4, 7, 2],
}

const ALIASES: Readonly<Record<string, string>> = {
    "M": "", "maj": "", "min": "m", "-": "m", "M7": "maj7", "Δ": "maj7", "Δ7": "maj7", "min7": "m7", "-7": "m7",
    "°": "dim", "o": "dim", "°7": "dim7", "o7": "dim7", "ø": "m7b5", "ø7": "m7b5", "+": "aug", "sus": "sus4",
    "mM7": "mmaj7", "m(maj7)": "mmaj7", "min6": "m6",
}

export type ParsedChord = {
    readonly symbol: string
    readonly root: number
    readonly quality: string
    /** Pitch classes, root first */
    readonly tones: readonly number[]
    /** Pitch class in the bass (the root unless a slash chord) */
    readonly bass: number
    /** The symbol named its bass ("Bb/D"): the voicer keeps it; otherwise it may choose an inversion */
    readonly slash: boolean
    /** Tones four voices must contain: all but a perfect fifth when the chord has four or more tones */
    readonly essential: readonly number[]
    /** The chord's seventh, which should resolve down by step */
    readonly seventh: number | null
}

export class ChordError extends Error {
    override name = "ChordError"
}

const parseRoot = (text: string): { pc: number; rest: string } | null => {
    const match = /^([A-G])([#b♯♭]?)(.*)$/.exec(text)
    if (match === null) {return null}
    const [, letter, accidental, rest] = match as unknown as [string, string, string, string]
    const shift = accidental === "#" || accidental === "♯" ? 1 : accidental === "b" || accidental === "♭" ? -1 : 0
    return { pc: ((NOTE_PC[letter] as number) + shift + 12) % 12, rest }
}

export const parseChord = (symbol: string): ParsedChord => {
    const text = symbol.trim()
    const [main, slash, ...extra] = text.split("/")
    if (main === undefined || extra.length > 0) {throw new ChordError(`Cannot read chord "${symbol}"`)}
    const root = parseRoot(main)
    if (root === null) {throw new ChordError(`Cannot read chord "${symbol}": it must start with a note name like C, F# or Bb`)}
    const quality = ALIASES[root.rest] ?? root.rest
    const intervals = CHORD_QUALITIES[quality]
    if (intervals === undefined) {
        throw new ChordError(`Unknown chord quality "${root.rest}" in "${symbol}". Known: ${Object.keys(CHORD_QUALITIES).map(q => q === "" ? "(major)" : q).join(", ")}`)
    }
    let bass = root.pc
    if (slash !== undefined) {
        const parsed = parseRoot(slash)
        if (parsed === null || parsed.rest !== "") {throw new ChordError(`Cannot read the bass note of "${symbol}"`)}
        bass = parsed.pc
    }
    const tones = intervals.map(i => (root.pc + i) % 12)
    const essential = intervals.length >= 4 ? intervals.filter(i => i !== 7).map(i => (root.pc + i) % 12) : tones
    const seventhInterval = intervals.find(i => i === 10 || i === 11 || (quality === "dim7" && i === 9))
    return {
        symbol: text, root: root.pc, quality, tones, bass, slash: slash !== undefined,
        essential: [...new Set([...essential, bass])],
        seventh: seventhInterval === undefined ? null : (root.pc + seventhInterval) % 12,
    }
}

export type ParsedKey = {
    readonly name: string
    readonly tonic: number
    readonly minor: boolean
    /** Natural major, or harmonic minor (raised seventh) */
    readonly scale: readonly number[]
    readonly leadingTone: number
}

const MAJOR = [0, 2, 4, 5, 7, 9, 11]
const HARMONIC_MINOR = [0, 2, 3, 5, 7, 8, 11]

/** "C", "Cm", "C minor", "F# major", "Bb minor" */
export const parseKey = (name: string): ParsedKey => {
    const text = name.trim()
    const root = parseRoot(text)
    if (root === null) {throw new ChordError(`Cannot read key "${name}"`)}
    const rest = root.rest.trim().toLowerCase()
    const minor = rest === "m" || rest === "min" || rest === "minor"
    if (!minor && rest !== "" && rest !== "major" && rest !== "maj") {throw new ChordError(`Cannot read key "${name}": use e.g. "C major" or "A minor"`)}
    return {
        name: text, tonic: root.pc, minor,
        scale: (minor ? HARMONIC_MINOR : MAJOR).map(i => (root.pc + i) % 12),
        leadingTone: (root.pc + 11) % 12,
    }
}

const PITCH = /^([A-G])([#b♯♭]?)(-?\d)$/

/** "C4" = 60, "F#3" = 54, "Bb5" = 82 */
export const parsePitch = (name: string): number => {
    const match = PITCH.exec(name.trim())
    if (match === null) {throw new ChordError(`Cannot read pitch "${name}": use e.g. C4, F#3, Bb5`)}
    const [, letter, accidental, octave] = match as unknown as [string, string, string, string]
    const shift = accidental === "#" || accidental === "♯" ? 1 : accidental === "b" || accidental === "♭" ? -1 : 0
    return (Number(octave) + 1) * 12 + (NOTE_PC[letter] as number) + shift
}
