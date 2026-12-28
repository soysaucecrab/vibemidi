// Turns a blueprint into notes, section by section, and checks every section (SPEC 6.5, 6.6). Deterministic: the
// same blueprint always gives the same notes, so a section can be composed again on its own, continuing from the
// sections before it.

import { runChecks, type CheckNote, type CheckReport, type Style } from "../check.ts"
import { INSTRUMENT_RANGES } from "../instruments.ts"
import { barLength, QUARTER } from "../time.ts"
import { parseBlueprint, type Blueprint, type Ensemble, type ParsedBlueprint, type ParsedSection, type Texture } from "./blueprint.ts"
import type { ParsedChord } from "./chords.ts"
import { composeFugue, FugueError, type FugueNote, type FugueVoice } from "./fugue.ts"
import { ORGAN_CHORALE, PIANO_CHORALE, voiceLead, VoicingError, type Slot, type Voicing } from "./voicing.ts"

export type ComposedNote = CheckNote & { readonly velocity: number }

export type Part = "rh" | "lh" | "pedal"

export const ENSEMBLE_TRACKS: Readonly<Record<Ensemble, Partial<Record<Part, string>>>> = {
    organ: { rh: "Organ Manual I", lh: "Organ Manual II", pedal: "Organ Pedal" },
    piano: { rh: "Piano RH", lh: "Piano LH" },
}

const TRACK_RANGES: Readonly<Record<string, readonly [number, number]>> = {
    "Organ Manual I": INSTRUMENT_RANGES["organ-manual"],
    "Organ Manual II": INSTRUMENT_RANGES["organ-manual"],
    "Organ Pedal": INSTRUMENT_RANGES["organ-pedal"],
    "Piano RH": INSTRUMENT_RANGES.piano,
    "Piano LH": INSTRUMENT_RANGES.piano,
}

const CHECK_STYLE: Readonly<Record<Texture, Style>> = { chorale: "counterpoint", melody: "counterpoint", toccata: "counterpoint", arpeggio: "popular", fugue: "counterpoint" }

export type ComposedSection = {
    readonly name: string
    readonly texture: Texture
    /** 1-based bars in the piece, counted from the piece's first bar */
    readonly fromBar: number
    readonly toBar: number
    /** PPQN, from the piece's start */
    readonly start: number
    readonly end: number
    readonly dynamic: number
    readonly notes: readonly ComposedNote[]
    readonly report: CheckReport
}

export type ComposedPiece = {
    readonly parsed: ParsedBlueprint
    readonly tracks: readonly string[]
    readonly sections: readonly ComposedSection[]
    /** Musical advice that is not an error, e.g. not ending on the tonic */
    readonly advice: readonly string[]
}

const GAP = 30
const SIXTEENTH = QUARTER / 4

const FIGURES: readonly (readonly number[])[] = [
    [2, 1, 0, 1, 2, 0, 1, 0],
    [4, 3, 2, 3, 2, 1, 2, 0],
    [2, 1, 0, 1, 2, 0, 1, 0],
    [0, 1, 2, 3, 4, 3, 2, 1],
]

/** Left-hand stabs per bar of sixteen sixteenths: [onset, length] */
const STABS: readonly (readonly [number, number])[] = [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]]

const velocityOf = (dynamic: number, accent = false) => Math.min(1, 0.5 + 0.4 * dynamic + (accent ? 0.06 : 0))

const chordTonesIn = (chord: ParsedChord, low: number, high: number): number[] => {
    const out: number[] = []
    for (let p = low; p <= high; p++) {if (chord.tones.includes(p % 12)) {out.push(p)}}
    return out
}

type Context = {
    readonly ensemble: Ensemble
    readonly tracks: Partial<Record<Part, string>>
    readonly section: ParsedSection
    readonly start: number
    readonly slotLength: number
    readonly voicings: readonly Voicing[]
}

const track = (ctx: Context, part: Part): string => {
    const name = ctx.tracks[part] ?? ctx.tracks.lh
    if (name === undefined) {throw new Error(`No track for ${part}`)}
    return name
}

const realize: Readonly<Record<Exclude<Texture, "fugue">, (ctx: Context) => ComposedNote[]>> = {
    chorale: ctx => {
        const v = velocityOf(ctx.section.plan.dynamic)
        const bassPart: Part = ctx.ensemble === "organ" ? "pedal" : "lh"
        return ctx.voicings.flatMap((voicing, i) => {
            const start = ctx.start + i * ctx.slotLength, duration = ctx.slotLength - GAP
            return [
                { track: track(ctx, "rh"), voice: "S", start, duration, pitch: voicing.S, velocity: v },
                { track: track(ctx, "rh"), voice: "A", start, duration, pitch: voicing.A, velocity: v },
                { track: track(ctx, "lh"), voice: "T", start, duration, pitch: voicing.T, velocity: v },
                { track: track(ctx, bassPart), voice: "B", start, duration, pitch: voicing.B, velocity: v },
            ]
        })
    },
    melody: ctx => {
        const v = velocityOf(ctx.section.plan.dynamic)
        const bassPart: Part = ctx.ensemble === "organ" ? "pedal" : "lh"
        const theme = ctx.section.theme.map(n => ({ track: track(ctx, "rh"), voice: "S", start: ctx.start + n.start, duration: n.duration - GAP, pitch: n.pitch, velocity: Math.min(1, v + 0.08) }))
        const harmony = ctx.voicings.flatMap((voicing, i) => {
            const start = ctx.start + i * ctx.slotLength, duration = ctx.slotLength - GAP
            return [
                { track: track(ctx, "lh"), voice: "A", start, duration, pitch: voicing.A, velocity: v },
                { track: track(ctx, "lh"), voice: "T", start, duration, pitch: voicing.T, velocity: v },
                { track: track(ctx, bassPart), voice: "B", start, duration, pitch: voicing.B, velocity: v },
            ]
        })
        return [...theme, ...harmony]
    },
    toccata: ctx => {
        const notes: ComposedNote[] = []
        const { dynamic } = ctx.section.plan
        const halfBar = 8 * SIXTEENTH
        const sectionLength = ctx.voicings.length * ctx.slotLength
        const chordAt = (offset: number) => Math.min(ctx.voicings.length - 1, Math.floor(offset / ctx.slotLength))
        for (let half = 0; half * halfBar < sectionLength; half++) {
            const offset = half * halfBar
            const i = chordAt(offset)
            const chord = ctx.section.chords[i] as ParsedChord
            const voicing = ctx.voicings[i] as Voicing
            const ladder = chordTonesIn(chord, 55, 91)
            let base = 0
            ladder.forEach((p, k) => {if (Math.abs(p - voicing.S) < Math.abs((ladder[base] as number) - voicing.S)) {base = k}})
            base = Math.max(0, Math.min(base - 1, ladder.length - 5))
            const figure = FIGURES[half % FIGURES.length] as readonly number[]
            figure.forEach((step, k) => {
                const pitch = ladder[Math.min(ladder.length - 1, base + step)] as number
                notes.push({ track: track(ctx, "rh"), start: ctx.start + offset + k * SIXTEENTH, duration: SIXTEENTH - GAP, pitch, velocity: velocityOf(dynamic, k === 0) })
            })
        }
        const barTicks = 16 * SIXTEENTH
        for (let bar = 0; bar * barTicks < sectionLength; bar++) {
            for (const [onset, length] of STABS) {
                const offset = bar * barTicks + onset * SIXTEENTH
                if (offset >= sectionLength) {continue}
                const voicing = ctx.voicings[chordAt(offset)] as Voicing
                const duration = Math.min(length * SIXTEENTH, sectionLength - offset) - GAP
                for (const pitch of [voicing.T, voicing.A]) {
                    notes.push({ track: track(ctx, "lh"), start: ctx.start + offset, duration, pitch, velocity: velocityOf(dynamic, onset === 0) })
                }
            }
        }
        // the pedal leaps by octaves; on piano it shares the left hand with the stabs, so it only leaps down
        const organ = ctx.ensemble === "organ"
        const pedalPart: Part = organ ? "pedal" : "lh"
        const [low, high] = organ ? INSTRUMENT_RANGES["organ-pedal"] : [28, 55]
        for (let beat = 0; beat * QUARTER < sectionLength; beat++) {
            const offset = beat * QUARTER
            const voicing = ctx.voicings[chordAt(offset)] as Voicing
            const up = organ && voicing.B + 12 <= high ? voicing.B + 12 : voicing.B
            const down = voicing.B - 12 >= low ? voicing.B - 12 : voicing.B
            const pitch = beat % 2 === 0 ? voicing.B : (up !== voicing.B ? up : down)
            notes.push({ track: track(ctx, pedalPart), start: ctx.start + offset, duration: QUARTER - GAP, pitch, velocity: velocityOf(dynamic, beat % 2 === 0) })
        }
        return notes
    },
    arpeggio: ctx => {
        const notes: ComposedNote[] = []
        const { dynamic } = ctx.section.plan
        const eighth = QUARTER / 2
        const pattern = [0, 1, 2, 3, 2, 1]
        ctx.voicings.forEach((voicing, i) => {
            const chord = ctx.section.chords[i] as ParsedChord
            const start = ctx.start + i * ctx.slotLength
            const ladder = chordTonesIn(chord, voicing.T, voicing.T + 19)
            for (let k = 0; k * eighth < ctx.slotLength; k++) {
                const pitch = ladder[(pattern[k % pattern.length] as number) % ladder.length] as number
                notes.push({ track: track(ctx, "rh"), start: start + k * eighth, duration: eighth - GAP, pitch, velocity: velocityOf(dynamic * 0.8, k === 0) })
            }
            const bassPart: Part = ctx.ensemble === "organ" ? "pedal" : "lh"
            notes.push({ track: track(ctx, bassPart), start, duration: ctx.slotLength - GAP, pitch: voicing.B, velocity: velocityOf(dynamic) })
            if (ctx.ensemble === "organ") {
                notes.push({ track: track(ctx, "lh"), start, duration: ctx.slotLength - GAP, pitch: voicing.A - 12 > voicing.B ? voicing.A - 12 : voicing.A, velocity: velocityOf(dynamic * 0.7) })
            }
        })
        return notes
    },
}

/** The theme pitch sounding at `t`, or the next one inside the slot; and the last one sounding before `t`. */
const themeAround = (section: ParsedSection, from: number, to: number) => {
    const at = section.theme.find(n => n.start <= from && from < n.start + n.duration) ?? section.theme.find(n => n.start >= from && n.start < to)
    const before = [...section.theme].reverse().find(n => n.start < from)
    return { at: at?.pitch, before: before?.pitch }
}

type Join = { readonly voicing: Voicing; readonly slot: Slot }

/** Fugue voices on the ensemble's tracks: soprano and alto share the right hand (or Manual I) */
const FUGUE_PARTS: Readonly<Record<FugueVoice, Part>> = { S: "rh", A: "rh", T: "lh", B: "pedal" }

const fugueSection = (
    parsed: ParsedBlueprint, section: ParsedSection, index: number, bar: number, start: number, slotLength: number, tracks: Partial<Record<Part, string>>,
): { notes: ComposedNote[]; last: Voicing } => {
    const { ensemble, meter } = parsed.blueprint
    const voices: FugueVoice[] = ensemble === "organ" ? ["A", "S", "T", "B"] : ["A", "S", "T"]
    const trackOf = (v: FugueVoice) => tracks[FUGUE_PARTS[v]] ?? tracks.lh ?? ""
    const subjectLength = section.theme.reduce((end, n) => Math.max(end, n.start + n.duration), 0)
    const barTicks = barLength(meter)
    let notes: FugueNote[]
    try {
        notes = composeFugue({
            subject: section.theme, subjectLength: Math.ceil(subjectLength / barTicks) * barTicks, length: section.plan.bars * barTicks,
            chords: section.chords, slotLength, key: parsed.key, meter, voices, sameTrack: (a, b) => trackOf(a) === trackOf(b),
        })
    } catch (error) {
        if (error instanceof FugueError) {throw new VoicingError(`Section ${index + 1} "${section.plan.name}" (from bar ${bar}): ${error.message}`, 0)}
        throw error
    }
    const v = (accent: boolean) => Math.min(1, 0.5 + 0.4 * section.plan.dynamic + (accent ? 0.06 : 0))
    const composed = notes.map(n => ({ track: trackOf(n.voice), voice: n.voice, start: start + n.start, duration: n.duration - GAP, pitch: n.pitch, velocity: v(n.entry) }))
    const lastOf = (voice: FugueVoice) => [...notes].reverse().find(n => n.voice === voice)?.pitch
    const finals = voices.map(lastOf).filter((p): p is number => p !== undefined).sort((a, b) => b - a)
    const [s, a, t, b] = finals as [number, number, number, number | undefined]
    return { notes: composed, last: { S: s, A: a, T: t, B: b ?? t - 12 } }
}

/** One pass over the sections. `first` is what sounds before section 1 (the loop's last chord on later passes). */
const composeSections = (parsed: ParsedBlueprint, last: number, first: Join | undefined): { sections: ComposedSection[]; end: Join | undefined; firstVoicing: Voicing | undefined } => {
    const { ensemble, meter } = parsed.blueprint
    const tracks = ENSEMBLE_TRACKS[ensemble]
    const ranges = ensemble === "organ" ? ORGAN_CHORALE : PIANO_CHORALE
    const barTicks = barLength(meter)
    const sections: ComposedSection[] = []
    let start = 0, bar = 1
    let previous = first
    let previousNotes: readonly ComposedNote[] = []
    let firstVoicing: Voicing | undefined
    for (const [index, section] of parsed.sections.entries()) {
        if (index > last) {break}
        const slotLength = barTicks / section.slotsPerBar
        // a free soprano rises to a peak about 60% of the way through the section and comes down to the tonic
        const startTarget = 67
        const endTarget = 64 + ((parsed.key.tonic - 64) % 12 + 12) % 12
        const peak = Math.max(startTarget, endTarget) + 5
        const arch = (i: number) => {
            const x = section.chords.length === 1 ? 1 : i / (section.chords.length - 1)
            return x <= 0.6
                ? startTarget + (peak - startTarget) * Math.sin((x / 0.6) * Math.PI / 2)
                : endTarget + (peak - endTarget) * Math.cos(((x - 0.6) / 0.4) * Math.PI / 2)
        }
        const slots: Slot[] = section.chords.map((chord, i) => {
            const cadence = i === section.chords.length - 1
            if (section.plan.texture !== "melody") {return { chord, sopranoTarget: arch(i), cadence }}
            const around = themeAround(section, i * slotLength, (i + 1) * slotLength)
            return { chord, cadence, ...(around.at === undefined ? {} : { soprano: around.at }), ...(around.before === undefined ? {} : { sopranoBefore: around.before }) }
        })
        if (section.plan.texture === "fugue") {
            const fugue = fugueSection(parsed, section, index, bar, start, slotLength, tracks)
            const end = start + section.plan.bars * barTicks
            const join = previousNotes.filter(n => n.start + n.duration >= start - slotLength)
            const report = runChecks([...join, ...fugue.notes], { meter, style: "counterpoint", ranges: TRACK_RANGES })
            const own = { ...report, issues: report.issues.filter(issue => issue.position >= start) }
            sections.push({
                name: section.plan.name, texture: "fugue", fromBar: bar, toBar: bar + section.plan.bars - 1,
                start, end, dynamic: section.plan.dynamic, notes: fugue.notes, report: { ...own, passed: own.issues.every(i => i.severity !== "error") },
            })
            if (index === 0) {firstVoicing = fugue.last}
            previous = { voicing: fugue.last, slot: { chord: section.chords.at(-1) as ParsedChord } }
            previousNotes = fugue.notes
            start = end
            bar += section.plan.bars
            continue
        }
        let voicings: Voicing[]
        try {
            voicings = voiceLead(slots, ranges, parsed.key, previous)
        } catch (error) {
            if (!(error instanceof VoicingError)) {throw error}
            // say where, in the piece's bars, so the plan can be fixed without counting chords
            const at = error.index
            const where = `bar ${bar + Math.floor(at / section.slotsPerBar)}, beat ${1 + (at % section.slotsPerBar) * (meter[0] / section.slotsPerBar)}`
            throw new VoicingError(`Section ${index + 1} "${section.plan.name}", ${where}: ${error.message}. `
                + (section.plan.texture === "melody" ? "Change this chord, the theme note there, or give a slash bass." : "Change this chord or give a slash bass."), at)
        }
        if (index === 0) {firstVoicing = voicings[0]}
        const notes = realize[section.plan.texture as Exclude<Texture, "fugue">]({ ensemble, tracks, section, start, slotLength, voicings })
        const end = start + section.plan.bars * barTicks
        // check the section together with the last chord before it, so the join is checked too
        const join = previousNotes.filter(n => n.start + n.duration >= start - slotLength)
        const report = runChecks([...join, ...notes], { meter, style: CHECK_STYLE[section.plan.texture], ranges: TRACK_RANGES, stuckSkip: stuckSkipFor(tracks, section.plan.texture) })
        const own = { ...report, issues: report.issues.filter(issue => issue.position >= start) }
        sections.push({
            name: section.plan.name, texture: section.plan.texture, fromBar: bar, toBar: bar + section.plan.bars - 1,
            start, end, dynamic: section.plan.dynamic, notes, report: { ...own, passed: own.issues.every(i => i.severity !== "error") },
        })
        // the next section joins from what actually sounded last: under a melody that is the theme's last note
        const lastVoicing = voicings.at(-1) as Voicing
        const lastTheme = section.theme.at(-1)
        previous = { voicing: lastTheme === undefined ? lastVoicing : { ...lastVoicing, S: lastTheme.pitch }, slot: slots.at(-1) as Slot }
        previousNotes = notes
        start = end
        bar += section.plan.bars
    }
    return { sections, end: previous, firstVoicing }
}

/** Inner voices may stay put, and stabs repeat their chord: only melodic lines are checked for being stuck. */
const stuckSkipFor = (tracks: Partial<Record<Part, string>>, texture: Texture): string[] =>
    [`${tracks.rh}/A`, `${tracks.lh}/A`, `${tracks.lh}/T`,
        ...(texture === "toccata" || texture === "arpeggio" ? [tracks.lh ?? ""] : []),
        // the toccata pedal leaps between a root and its octave on purpose
        ...(texture === "toccata" ? [tracks.pedal ?? ""] : [])]

const sameVoicing = (a: Voicing | undefined, b: Voicing | undefined) =>
    a !== undefined && b !== undefined && a.S === b.S && a.A === b.A && a.T === b.T && a.B === b.B

/**
 * Composes the blueprint's sections in order, through section index `through` (all when omitted). Throws
 * BlueprintError for a bad plan and VoicingError when chords cannot be voiced; check failures are reported per section.
 * A looping blueprint is composed whole, with section 1 voiced from the last chord, so the seam joins like any other.
 */
export const composePiece = (blueprint: Blueprint, through?: number): ComposedPiece => {
    const loop = blueprint.loop === true
    const parsed = parseBlueprint(blueprint, loop ? undefined : through)
    const all = parsed.sections.length - 1
    let pass = composeSections(parsed, loop ? all : through ?? all, undefined)
    if (loop) {
        // voice the opening from the closing chord until the opening stops changing (it settles in a pass or two)
        for (let i = 0; i < 4; i++) {
            const next = composeSections(parsed, all, pass.end)
            const settled = sameVoicing(next.firstVoicing, pass.firstVoicing)
            pass = next
            if (settled) {break}
        }
        // check across the seam: the last chord followed by the first, as if the piece started again
        const lastSection = pass.sections.at(-1) as ComposedSection
        const firstSection = pass.sections[0] as ComposedSection
        const slot = (s: ComposedSection, i: number) => barLength(blueprint.meter) / (parsed.sections[i] as ParsedSection).slotsPerBar
        const tail = lastSection.notes.filter(n => n.start + n.duration >= lastSection.end - slot(lastSection, all))
        const head = firstSection.notes.filter(n => n.start < slot(firstSection, 0)).map(n => ({ ...n, start: n.start + lastSection.end }))
        const seam = runChecks([...tail, ...head], { meter: blueprint.meter, style: CHECK_STYLE[firstSection.texture], stuckSkip: stuckSkipFor(ENSEMBLE_TRACKS[blueprint.ensemble], firstSection.texture) })
        const issues = seam.issues.filter(i => i.position >= lastSection.end && i.check !== "stuck").map(i => ({ ...i, message: `Across the loop (back to bar 1): ${i.message}` }))
        if (issues.length > 0) {
            const report = { ...lastSection.report, issues: [...lastSection.report.issues, ...issues] }
            pass.sections[all] = { ...lastSection, report: { ...report, passed: report.issues.every(i => i.severity !== "error") } }
        }
    }
    const sections = pass.sections.slice(0, (through ?? all) + 1)
    const advice: string[] = []
    const lastChord = parsed.sections.at(-1)?.chords.at(-1)
    const firstChord = parsed.sections[0]?.chords[0]
    if (loop) {
        if (through === undefined && lastChord !== undefined && firstChord !== undefined && lastChord.root === firstChord.root) {
            advice.push(`The loop ends on ${lastChord.symbol}, the chord it starts with; a dominant at the end leads back more smoothly`)
        }
    } else if (through === undefined && lastChord !== undefined && lastChord.root !== parsed.key.tonic) {
        advice.push(`The piece ends on ${lastChord.symbol}, not on the tonic of ${parsed.key.name}`)
    }
    return { parsed, tracks: Object.values(ENSEMBLE_TRACKS[blueprint.ensemble]), sections, advice }
}
