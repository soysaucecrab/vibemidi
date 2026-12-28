// Read-only templates for notes. openDAW stores note positions relative to their region and lets regions loop;
// these templates unroll loops and return song positions (PPQN), clipped to the requested span.

import { script, type StudioScript } from "./scripts.ts"

export type SongNote = {
    /** Song position and length in PPQN */
    readonly start: number
    readonly duration: number
    readonly pitch: number
    /** 0..1 */
    readonly velocity: number
    /** The region it comes from; looped copies share it */
    readonly region: string
}

export type NoteRegionInfo = {
    readonly uuid: string
    readonly position: number
    readonly duration: number
    readonly loopDuration: number
    readonly loopOffset: number
    readonly label: string
}

export type UnitNotes = {
    readonly label: string
    readonly kind: string
    /** Instrument key, e.g. "Vaporisateur" or "Playfield"; null for units without an instrument */
    readonly instrument: string | null
    readonly regions: readonly NoteRegionInfo[]
    readonly notes: readonly SongNote[]
    /** True when more notes matched than `limit` */
    readonly truncated: boolean
}

export type ReadNotesParams = {
    /** Unit labels to read; null reads every unit that has note tracks */
    readonly units: readonly string[] | null
    /** Span in PPQN; to: null means the end of the song */
    readonly from: number
    readonly to: number | null
    /** Per unit, to keep results small */
    readonly limit: number
}

export type ReadNotesResult = {
    readonly bpm: number
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly duration: number
    readonly labels: readonly string[]
    /** Requested labels that match no unit, or more than one */
    readonly missing: readonly string[]
    readonly ambiguous: readonly string[]
    readonly units: readonly UnitNotes[]
}

/** Read-only. Notes of the requested units in song positions, loops unrolled. */
export const readNotesScript = (params: ReadNotesParams): StudioScript => script`
const P = ${params}
const project = await openDAW.getProject()
const to = P.to === null ? project.duration : P.to
const all = project.audioUnits
const missing = [], ambiguous = []
let units
if (P.units === null) {
    units = all.filter(unit => unit.noteTracks.length > 0)
} else {
    units = []
    for (const label of P.units) {
        const found = all.filter(unit => unit.label === label)
        if (found.length === 0) {missing.push(label)} else if (found.length > 1) {ambiguous.push(label)} else {units.push(found[0])}
    }
}
const read = unit => {
    const regions = [], notes = []
    let truncated = false
    for (const track of unit.noteTracks) {
        for (const region of track.regions) {
            const loop = region.loopDuration > 0 ? region.loopDuration : region.duration
            regions.push({uuid: region.uuid, position: region.position, duration: region.duration,
                loopDuration: region.loopDuration, loopOffset: region.loopOffset, label: region.label})
            if (region.position >= to || region.position + region.duration <= P.from) {continue}
            for (const event of region.events) {
                // playback time t inside the region shows content (t + loopOffset) mod loop
                const first = event.position - region.loopOffset
                const k0 = Math.ceil(-first / loop)
                for (let k = k0; ; k++) {
                    const t = first + k * loop
                    if (t >= region.duration) {break}
                    const cycleEnd = (k + 1) * loop - region.loopOffset
                    const length = Math.min(event.duration, region.duration - t, cycleEnd - t)
                    const start = region.position + t
                    if (start < to && start + length > P.from && length > 0) {
                        if (notes.length >= P.limit) {truncated = true; break}
                        notes.push({start, duration: length, pitch: event.pitch, velocity: event.velocity, region: region.uuid})
                    }
                }
            }
        }
    }
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    const instrument = unit.instrument && typeof unit.instrument.key === "string" ? unit.instrument.key : null
    return {label: unit.label, kind: unit.kind, instrument, regions, notes, truncated}
}
return {
    bpm: project.bpm,
    timeSignature: {numerator: project.timeSignature.numerator, denominator: project.timeSignature.denominator},
    duration: project.duration,
    labels: all.map(unit => unit.label),
    missing, ambiguous,
    units: units.map(read)
}`
