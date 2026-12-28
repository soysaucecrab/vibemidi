// compose_section (SPEC 6.5): composes one section of a blueprint in code, checks it, writes it into the open
// project as one undo step, reads it back, and records how to take it out again.

import {
    barLength, BlueprintError, composePiece, ENSEMBLE_TRACKS, VoicingError, type Blueprint, type CheckIssue, type ComposedPiece,
} from "@vibemidi/music-core"
import {
    INSTRUMENT_PATCHES, PARAMETERS, readNotesScript, readPieceScript, revertPieceScript, toAutomation, UserCancelledError, writePieceScript,
    type PatchName, type PieceInverse, type PieceNote, type PieceRegionRead, type PieceSpec, type ReadNotesResult, type RevertPieceResult,
    type Studio, type WritePieceResult,
} from "@vibemidi/studio-link"
import { EditError, newEditId, SilentFailureError, type Edit } from "./shape-sound.ts"

const PATCH_OF: Readonly<Record<string, PatchName>> = {
    "Organ Manual I": "organ-principal",
    "Organ Manual II": "organ-flute",
    "Organ Pedal": "organ-pedal",
    "Piano RH": "keys",
    "Piano LH": "keys",
}

/** How far below the patch's own level a dynamic of 0 sits */
const DYNAMIC_RANGE_DB = 12

export type ComposeRequest = {
    readonly blueprint: Blueprint
    /** 1-based section number */
    readonly section: number
    /** The song bar where the piece starts. Default 1 */
    readonly startBar?: number
}

export type IssueView = Pick<CheckIssue, "check" | "severity" | "track" | "bar" | "beat" | "message">

export type SectionCheck = {
    readonly name: string
    readonly texture: string
    readonly fromBar: number
    readonly toBar: number
    readonly passed: boolean
    readonly errors: number
    readonly warnings: number
    readonly issues: readonly IssueView[]
}

export type ComposeResult = {
    readonly section: SectionCheck
    readonly written: boolean
    readonly edit: Edit | null
    readonly notes: Readonly<Record<string, number>>
    readonly created: readonly string[]
    readonly advice: readonly string[]
    /** e.g. the project kept its own tempo */
    readonly remarks: readonly string[]
}

const compose = (blueprint: Blueprint, through?: number): ComposedPiece => {
    try {
        return composePiece(blueprint, through)
    } catch (error) {
        if (error instanceof BlueprintError || error instanceof VoicingError) {throw new EditError(error.message)}
        throw error
    }
}

const view = (piece: ComposedPiece, index: number, barOffset: number, limit = 20): SectionCheck => {
    const section = piece.sections[index]
    if (section === undefined) {throw new EditError(`There is no section ${index + 1}`)}
    const ordered = [...section.report.issues].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1) || a.position - b.position)
    return {
        name: section.name, texture: section.texture,
        fromBar: section.fromBar + barOffset, toBar: section.toBar + barOffset,
        passed: section.report.passed,
        errors: section.report.issues.filter(i => i.severity === "error").length,
        warnings: section.report.issues.filter(i => i.severity === "warning").length,
        issues: ordered.slice(0, limit).map(({ check, severity, track, bar, beat, message }) => ({ check, severity, track, bar: bar + barOffset, beat, message })),
    }
}

/** Composes the whole blueprint without writing anything, so it can be checked before approval. */
export const checkBlueprint = (blueprint: Blueprint, startBar = 1): { readonly sections: readonly SectionCheck[]; readonly advice: readonly string[] } => {
    const piece = compose(blueprint)
    return { sections: piece.sections.map((_, i) => view(piece, i, startBar - 1)), advice: piece.advice }
}

const sameNotes = (want: readonly PieceNote[], got: readonly PieceNote[] | null): boolean => {
    if (got === null || got.length !== want.length) {return false}
    const key = (n: PieceNote) => `${n.start}:${n.duration}:${n.pitch}`
    const sort = (list: readonly PieceNote[]) => [...list].sort((a, b) => key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)
    const a = sort(want), b = sort(got)
    return a.every((n, i) => key(n) === key(b[i] as PieceNote) && Math.abs(n.velocity - (b[i] as PieceNote).velocity) < 1e-3)
}

const withTask = async <T>(studio: Studio, title: string, work: () => Promise<T>): Promise<T> => {
    await studio.endTask()
    await studio.beginTask(title)
    try {
        return await work()
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

export const composeSection = async (studio: Studio, request: ComposeRequest): Promise<ComposeResult> => {
    const { blueprint } = request
    const index = request.section - 1
    const startBar = request.startBar ?? 1
    if (!Number.isInteger(request.section) || index < 0 || index >= blueprint.sections.length) {
        throw new EditError(`Section must be 1 to ${blueprint.sections.length}`)
    }
    const piece = compose(blueprint, index)
    const section = piece.sections[index]
    if (section === undefined) {throw new EditError(`There is no section ${request.section}`)}
    const check = view(piece, index, startBar - 1)
    const advice = index === blueprint.sections.length - 1 ? compose(blueprint).advice : []
    if (!section.report.passed) {
        return { section: check, written: false, edit: null, notes: {}, created: [], advice, remarks: ["Not written: fix the blueprint so the checks pass (change the chords or the theme where the errors are)."] }
    }

    // the project as it is: tempo, meter and whether it has any notes at all
    let song: ReadNotesResult
    try {
        song = await studio.runScript(readNotesScript({ units: null, from: 0, to: null, limit: 1 }), { timeoutMs: 60_000 }) as ReadNotesResult
    } finally {
        await studio.endTask().catch(() => undefined)
    }
    const remarks: string[] = []
    const empty = song.units.every(unit => unit.notes.length === 0)
    const [numerator, denominator] = blueprint.meter
    if (!empty && (song.timeSignature.numerator !== numerator || song.timeSignature.denominator !== denominator)) {
        throw new EditError(`The project is in ${song.timeSignature.numerator}/${song.timeSignature.denominator} but the blueprint is in ${numerator}/${denominator}. Use the project's meter.`)
    }
    if (!empty && song.bpm !== blueprint.bpm) {remarks.push(`The project keeps its own tempo of ${song.bpm} BPM (the blueprint asked for ${blueprint.bpm}).`)}

    const offset = (startBar - 1) * barLength(blueprint.meter)
    const from = offset + section.start, to = offset + section.end
    const regionLabel = `VibeMIDI: ${blueprint.title} – ${section.name}`
    const trackNames = Object.values(ENSEMBLE_TRACKS[blueprint.ensemble])
    const mapping = PARAMETERS.AudioUnit?.volume?.mapping
    if (mapping === undefined) {throw new Error("No volume mapping")}
    const spec: PieceSpec = {
        from, to, regionLabel,
        tracks: trackNames.map(label => {
            const patch = PATCH_OF[label] ?? "keys"
            const db = INSTRUMENT_PATCHES[patch].volume - DYNAMIC_RANGE_DB * (1 - section.dynamic)
            return {
                label, patch,
                notes: section.notes.filter(n => n.track === label).map(n => ({ start: offset + n.start, duration: n.duration, pitch: n.pitch, velocity: n.velocity })),
                volume: toAutomation(mapping, db),
            }
        }),
        markers: [{ position: from, label: section.name }],
        tempo: empty ? { bpm: blueprint.bpm, meter: blueprint.meter } : null,
        loop: blueprint.loop === true && index === blueprint.sections.length - 1 ? { from: offset, to } : null,
    }

    const title = `VibeMIDI: compose ${section.name}`
    const written = await withTask(studio, title, async () => {
        const result = await studio.runScript(writePieceScript(spec), { timeoutMs: 120_000 }) as WritePieceResult
        if (!result.written) {
            const where = result.region === undefined ? "" : ` (a region "${result.region.label}" at ${result.region.position})`
            throw new EditError(result.reason === "occupied"
                ? `Bars ${check.fromBar}-${check.toBar} of "${result.track}" already have notes${where}. Choose a start bar after them.`
                : result.reason === "ambiguous" ? `More than one track is named "${result.track}".` : `"${result.track}" cannot hold notes.`, result)
        }
        const back = await studio.runScript(readPieceScript({ from, regionLabel, tracks: trackNames }), { timeoutMs: 60_000 }) as { tracks: PieceRegionRead[] }
        for (const track of spec.tracks) {
            const read = back.tracks.find(t => t.label === track.label)
            if (read === undefined || !sameNotes(track.notes, read.notes)) {
                throw new SilentFailureError(`openDAW did not take the notes of "${track.label}". Nothing may have changed; check the project and try again.`, read)
            }
        }
        return result
    }).catch(error => {
        if (error instanceof UserCancelledError) {throw new EditError("Cancelled in openDAW. The section may be partly written; use openDAW's undo to remove it.")}
        throw error
    })

    const inverse: PieceInverse = {
        regionLabel, from,
        tracks: written.tracks.map(t => ({
            label: t.label, region: t.region, notes: t.notes, restore: t.replaced,
            automation: t.automation !== null && "region" in t.automation ? { region: t.automation.region, restore: t.automation.replaced } : null,
        })),
        created: written.created, markers: written.markers, tempo: written.tempo, duration: written.duration, loop: written.loop,
    }
    for (const t of written.tracks) {
        if (t.automation !== null && "skipped" in t.automation) {remarks.push(`${t.label}: no dynamics automation, ${t.automation.skipped}.`)}
    }
    const edit: Edit = {
        id: newEditId(), title: `compose ${section.name}`, kind: "compose",
        range: { from, to, track: trackNames.join(", ") },
        ops: [{ op: "piece.write", params: { regionLabel, from, to, tracks: trackNames } }],
        inverse: [{ op: "piece.revert", params: inverse }],
    }
    if (spec.loop !== null) {remarks.push(`openDAW now loops bars ${startBar}-${check.toBar}.`)}
    return {
        section: check, written: true, edit,
        notes: Object.fromEntries(spec.tracks.map(t => [t.label, t.notes.length])),
        created: written.created, advice, remarks,
    }
}

/** Takes a composed section out again, as one undo step. */
export const revertPiece = async (studio: Studio, title: string, inverse: PieceInverse): Promise<void> => {
    await withTask(studio, `VibeMIDI: revert ${title}`, async () => {
        const result = await studio.runScript(revertPieceScript(inverse), { timeoutMs: 60_000 }) as RevertPieceResult
        if (!result.reverted) {
            throw new EditError(result.reason === "changed"
                ? `Not reverted: "${result.track}" was changed after VibeMIDI wrote it. Use openDAW's undo instead.`
                : `Not reverted: the section on "${result.track}" is gone already.`, result)
        }
        const back = await studio.runScript(readPieceScript({ from: inverse.from, regionLabel: inverse.regionLabel, tracks: inverse.tracks.map(t => t.label) }), { timeoutMs: 60_000 }) as { tracks: PieceRegionRead[] }
        const restoring = new Set(inverse.tracks.filter(t => t.restore.length > 0).map(t => t.label))
        if (back.tracks.some(t => t.notes !== null && !restoring.has(t.label))) {
            throw new SilentFailureError("openDAW did not apply the revert. Check the project and try again.", back)
        }
    })
}
