// The blueprint (SPEC 6.5): what the model decides. Sections, key, tempo, chords and an optional theme. Code reads
// it, says exactly what is wrong with it, and places every note.

import { barLength, QUARTER, type Meter } from "../time.ts"
import { parseChord, parseKey, parsePitch, type ChordError, type ParsedChord, type ParsedKey } from "./chords.ts"

export const ENSEMBLES = ["organ", "piano"] as const
export type Ensemble = typeof ENSEMBLES[number]

export const TEXTURES = {
    chorale: "Four voices in block chords, one chord per slot (hymn, grand organ chords)",
    melody: "The theme on top, three voices of harmony below it",
    toccata: "Running sixteenths in the right hand over the chords, left-hand stabs, pedal on the roots",
    arpeggio: "Broken chords in eighths over a bass (loops, gentle accompaniment)",
    fugue: "The theme as a fugue subject: entries in turn (subject, answer at the dominant, subject, answer), free counterpoint around them",
} as const
export type Texture = keyof typeof TEXTURES

export type ThemeNote = {
    /** "C5", "Eb4", or null for a rest */
    readonly pitch: string | null
    /** Length in quarter notes */
    readonly beats: number
}

export type SectionPlan = {
    readonly name: string
    readonly bars: number
    readonly texture: Texture
    /** ParsedChord symbols, evenly spread: one per bar, or two or four per bar (three per bar in 3/4 or 6/8) */
    readonly chords: readonly string[]
    /** 0 (soft) to 1 (full organ) */
    readonly dynamic: number
    /** The melody for the melody texture, filling the section exactly; for the fugue texture, the subject (whole bars) */
    readonly theme?: readonly ThemeNote[]
}

export type Blueprint = {
    readonly title: string
    readonly key: string
    readonly meter: Meter
    readonly bpm: number
    readonly ensemble: Ensemble
    readonly sections: readonly SectionPlan[]
    /** Repeats seamlessly (games): the last chord leads back to the first, and openDAW loops the piece */
    readonly loop?: boolean
}

export type ParsedSection = {
    readonly plan: SectionPlan
    readonly chords: readonly ParsedChord[]
    readonly slotsPerBar: number
    readonly theme: readonly { readonly start: number; readonly duration: number; readonly pitch: number }[]
}

export type ParsedBlueprint = {
    readonly blueprint: Blueprint
    readonly key: ParsedKey
    readonly sections: readonly ParsedSection[]
}

export class BlueprintError extends Error {
    override name = "BlueprintError"
    readonly problems: readonly string[]

    constructor(problems: readonly string[]) {
        super(`The blueprint has ${problems.length} problem${problems.length === 1 ? "" : "s"}:\n- ${problems.join("\n- ")}`)
        this.problems = problems
    }
}

/** Textures whose voices are checked as counterpoint, where a major seventh struck together counts as a clash */
const STRICT: readonly Texture[] = ["chorale", "melody", "toccata", "fugue"]

/**
 * Checks everything and lists every problem at once, so one fix round is enough. With `through`, only the sections up
 * to that index are read: composing section 2 should not wait for a problem in section 5.
 */
export const parseBlueprint = (blueprint: Blueprint, through?: number): ParsedBlueprint => {
    const problems: string[] = []
    let key: ParsedKey | null = null
    try {key = parseKey(blueprint.key)} catch (error) {problems.push((error as Error).message)}
    const [numerator, denominator] = blueprint.meter
    if (![2, 3, 4, 6, 9, 12].includes(numerator) || ![2, 4, 8].includes(denominator)) {problems.push(`Meter ${numerator}/${denominator} is not supported`)}
    if (!(blueprint.bpm >= 30 && blueprint.bpm <= 240)) {problems.push(`Tempo ${blueprint.bpm} must be between 30 and 240 BPM`)}
    if (!ENSEMBLES.includes(blueprint.ensemble)) {problems.push(`Unknown ensemble "${blueprint.ensemble}". Known: ${ENSEMBLES.join(", ")}`)}
    if (blueprint.sections.length === 0) {problems.push("There are no sections")}
    if (blueprint.loop !== undefined && typeof blueprint.loop !== "boolean") {problems.push("loop must be true or false")}
    const barTicks = barLength(blueprint.meter)
    const sections: ParsedSection[] = []
    blueprint.sections.slice(0, through === undefined ? undefined : through + 1).forEach((plan, index) => {
        const label = `Section ${index + 1} "${plan.name}"`
        if (!(Number.isInteger(plan.bars) && plan.bars >= 1 && plan.bars <= 64)) {problems.push(`${label}: bars must be a whole number from 1 to 64`)}
        if (!(plan.texture in TEXTURES)) {problems.push(`${label}: unknown texture "${plan.texture}". Known: ${Object.keys(TEXTURES).join(", ")}`)}
        if (!(plan.dynamic >= 0 && plan.dynamic <= 1)) {problems.push(`${label}: dynamic must be between 0 and 1`)}
        const chords: ParsedChord[] = []
        plan.chords.forEach((symbol, i) => {
            try {
                const chord = parseChord(symbol)
                if (STRICT.includes(plan.texture) && (chord.quality === "maj7" || chord.quality === "mmaj7")) {
                    problems.push(`${label}: chord ${i + 1} "${symbol}" puts a major seventh against its root, which clashes in the ${plan.texture} texture; use a triad or a dominant seventh`)
                }
                chords.push(chord)
            } catch (error) {
                problems.push(`${label}: ${(error as ChordError).message}`)
            }
        })
        const slotsPerBar = plan.chords.length / plan.bars
        const allowed = numerator % 3 === 0 && numerator > 3 ? [1, 2] : numerator === 3 ? [1, 3] : [1, 2, 4]
        if (!allowed.includes(slotsPerBar)) {
            problems.push(`${label}: ${plan.chords.length} chords for ${plan.bars} bars; give ${allowed.map(n => n * plan.bars).join(" or ")} chords (${allowed.join(" or ")} per bar)`)
        }
        const theme: { start: number; duration: number; pitch: number }[] = []
        if (plan.texture === "melody" || plan.texture === "fugue") {
            if (plan.theme === undefined || plan.theme.length === 0) {
                problems.push(`${label}: the ${plan.texture} texture needs a theme${plan.texture === "fugue" ? " (the subject)" : ""}`)
            } else {
                let at = 0
                for (const [i, note] of plan.theme.entries()) {
                    if (!(note.beats > 0)) {problems.push(`${label}: theme note ${i + 1} must last more than 0 beats`); continue}
                    const duration = Math.round(note.beats * QUARTER)
                    if (note.pitch !== null) {
                        try {theme.push({ start: at, duration, pitch: parsePitch(note.pitch) })} catch (error) {problems.push(`${label}: theme note ${i + 1}: ${(error as Error).message}`)}
                    }
                    at += duration
                }
                if (plan.texture === "melody") {
                    const want = plan.bars * barTicks
                    if (at !== want) {problems.push(`${label}: the theme lasts ${at / QUARTER} quarter notes but ${plan.bars} bars need ${want / QUARTER}`)}
                    const outside = theme.filter(n => n.pitch < 60 || n.pitch > 84)
                    if (outside.length > 0) {problems.push(`${label}: theme notes must lie between C4 and C6 to sit above the harmony`)}
                } else {
                    const voices = blueprint.ensemble === "organ" ? 4 : 3
                    const subjectBars = at / barTicks
                    if (!Number.isInteger(subjectBars) || subjectBars < 1 || subjectBars > 4) {
                        problems.push(`${label}: the subject lasts ${at / QUARTER} quarter notes; make it 1 to 4 whole bars`)
                    } else if (plan.bars < voices * subjectBars) {
                        problems.push(`${label}: ${voices} entries of a ${subjectBars}-bar subject need at least ${voices * subjectBars} bars (the rest is an episode)`)
                    }
                    const pitches = theme.map(n => n.pitch)
                    if (pitches.length > 0 && Math.max(...pitches) - Math.min(...pitches) > 19) {problems.push(`${label}: keep the subject within an octave and a fifth so every voice can sing it`)}
                }
            }
        }
        sections.push({ plan, chords, slotsPerBar, theme })
    })
    if (problems.length > 0 || key === null) {throw new BlueprintError(problems)}
    return { blueprint, key, sections }
}
