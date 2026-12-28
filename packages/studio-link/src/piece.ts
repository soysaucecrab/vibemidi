// Templates that put a composed section into the open project and take it out again (SPEC 6.5). Each section is
// one note region per track, labelled so composing the same section again replaces it. Instruments are made from
// patches when a track does not exist. Nothing is written over a region that is not VibeMIDI's own.

import { script, type StudioScript } from "./scripts.ts"

/** A Vaporisateur patch with up to two oscillators and its effects. Waveform: 0 sine, 1 triangle, 2 saw, 3 square. */
export type InstrumentPatch = {
    readonly instrument: "Vaporisateur"
    /** Unit volume in dB */
    readonly volume: number
    readonly props: Readonly<Record<string, number>>
    readonly oscillators: readonly { readonly waveform: number; readonly volume: number; readonly octave: number }[]
    readonly effects: readonly { readonly key: string; readonly props: Readonly<Record<string, number | boolean | string>> }[]
}

const HALL = { key: "Reverb", props: { label: "VibeMIDI Hall", decay: 0.82, preDelay: 0.04, damp: 0.45, filter: 0, dry: 0, wet: -9 } }

/**
 * Simple instruments built from openDAW's own synth, so no sample or soundfont file is needed. Levels leave headroom:
 * a full toccata on all three organ tracks peaked at -1 dBFS before they were lowered by 3 dB (2026-12-29).
 */
export const INSTRUMENT_PATCHES = {
    // principal chorus: 8' and 4'
    "organ-principal": {
        instrument: "Vaporisateur", volume: -13,
        props: { cutoff: 5200, resonance: 0.1, attack: 0.03, decay: 0.2, sustain: 1, release: 0.25 },
        oscillators: [{ waveform: 1, volume: -6, octave: 0 }, { waveform: 3, volume: -20, octave: 1 }],
        effects: [HALL],
    },
    // softer flute stop: 8' and 4'
    "organ-flute": {
        instrument: "Vaporisateur", volume: -15,
        props: { cutoff: 3600, resonance: 0.1, attack: 0.04, decay: 0.2, sustain: 1, release: 0.25 },
        oscillators: [{ waveform: 0, volume: -6, octave: 0 }, { waveform: 1, volume: -16, octave: 1 }],
        effects: [HALL],
    },
    // pedal: 16' and 8'
    "organ-pedal": {
        instrument: "Vaporisateur", volume: -12,
        props: { cutoff: 1800, resonance: 0.1, attack: 0.05, decay: 0.2, sustain: 1, release: 0.3 },
        oscillators: [{ waveform: 1, volume: -6, octave: -1 }, { waveform: 0, volume: -10, octave: 0 }],
        effects: [HALL],
    },
    "keys": {
        instrument: "Vaporisateur", volume: -12,
        props: { cutoff: 3500, resonance: 0.1, attack: 0.002, decay: 0.8, sustain: 0.25, release: 0.4 },
        oscillators: [{ waveform: 1, volume: -6, octave: 0 }],
        effects: [{ key: "Reverb", props: { label: "VibeMIDI Room", decay: 0.5, preDelay: 0.01, damp: 0.5, filter: 0, dry: 0, wet: -16 } }],
    },
} as const satisfies Record<string, InstrumentPatch>

export type PatchName = keyof typeof INSTRUMENT_PATCHES

export type PieceNote = { readonly start: number; readonly duration: number; readonly pitch: number; readonly velocity: number }

export type PieceTrack = {
    readonly label: string
    readonly patch: PatchName
    /** Song positions in PPQN, all inside [from, to) */
    readonly notes: readonly PieceNote[]
    /** Unit volume automation for the section, as an automation value 0..1; null for none */
    readonly volume: number | null
}

export type PieceSpec = {
    /** Section span in song positions */
    readonly from: number
    readonly to: number
    /** Label of every region this section writes, e.g. "VibeMIDI: Toccata" */
    readonly regionLabel: string
    readonly tracks: readonly PieceTrack[]
    readonly markers: readonly { readonly position: number; readonly label: string }[]
    /** Set the project's tempo and meter (only when composing into an empty project) */
    readonly tempo: { readonly bpm: number; readonly meter: readonly [number, number] } | null
    /** Loop this span in openDAW (a looping piece, written with its last section) */
    readonly loop: { readonly from: number; readonly to: number } | null
}

export type LoopState = { readonly enabled: boolean; readonly from: number; readonly to: number }

export type SavedRegion = { readonly position: number; readonly duration: number; readonly label: string; readonly events: readonly PieceNote[] }
export type SavedAutomation = { readonly position: number; readonly duration: number; readonly label: string; readonly events: readonly { readonly position: number; readonly value: number }[] }

export type WrittenTrack = {
    readonly label: string
    readonly region: string
    readonly notes: number
    /** VibeMIDI's earlier version of this section, replaced */
    readonly replaced: readonly SavedRegion[]
    readonly automation: { readonly region: string; readonly replaced: SavedAutomation | null } | { readonly skipped: string } | null
}

export type WritePieceResult =
    | {
        readonly written: true
        readonly created: readonly string[]
        readonly tracks: readonly WrittenTrack[]
        readonly markers: readonly { readonly position: number; readonly label: string }[]
        readonly tempo: { readonly bpm: number; readonly meter: readonly [number, number] } | null
        readonly duration: number | null
        /** The loop as it was, when this section set it */
        readonly loop: LoopState | null
    }
    | { readonly written: false; readonly reason: "ambiguous" | "no-note-track" | "occupied"; readonly track: string; readonly region?: { readonly position: number; readonly duration: number; readonly label: string } }

/** Writes one section. Checks every track first, so a refusal changes nothing. */
export const writePieceScript = (spec: PieceSpec, patches: Readonly<Record<string, InstrumentPatch>> = INSTRUMENT_PATCHES): StudioScript => script`
const SPEC = ${spec}
const PATCHES = ${patches}
const project = await openDAW.getProject()
const length = SPEC.to - SPEC.from
const ours = r => r.label === SPEC.regionLabel && r.position === SPEC.from && r.duration === length
const overlaps = r => r.position < SPEC.to && SPEC.from < r.position + r.duration
const plans = []
for (const t of SPEC.tracks) {
    const units = project.audioUnits.filter(u => u.label === t.label)
    if (units.length > 1) {return {written: false, reason: "ambiguous", track: t.label}}
    const unit = units[0] ?? null
    const replace = []
    if (unit !== null) {
        const track = unit.noteTracks[0]
        if (track === undefined) {return {written: false, reason: "no-note-track", track: t.label}}
        for (const r of track.regions) {
            if (!overlaps(r)) {continue}
            if (!ours(r)) {return {written: false, reason: "occupied", track: t.label, region: {position: r.position, duration: r.duration, label: r.label}}}
            replace.push(r)
        }
    }
    plans.push({t, unit, replace})
}
let tempo = null
if (SPEC.tempo !== null) {
    tempo = {bpm: project.bpm, meter: [project.timeSignature.numerator, project.timeSignature.denominator]}
    project.bpm = SPEC.tempo.bpm
    project.timeSignature = {numerator: SPEC.tempo.meter[0], denominator: SPEC.tempo.meter[1]}
}
let duration = null
if (project.duration < SPEC.to) {
    duration = project.duration
    project.duration = SPEC.to
}
const created = []
const tracks = []
for (const {t, unit: found, replace} of plans) {
    let unit = found
    if (unit === null) {
        const patch = PATCHES[t.patch]
        unit = project.addInstrumentUnit(patch.instrument, {label: t.label, volume: patch.volume}, patch.props)
        patch.oscillators.forEach((o, i) => {
            const osc = unit.instrument.oscillators[i]
            osc.waveform = o.waveform
            osc.volume = o.volume
            osc.octave = o.octave
        })
        for (const effect of patch.effects) {unit.addAudioEffect(effect.key, effect.props)}
        created.push(t.label)
    }
    const replaced = replace.map(r => ({position: r.position, duration: r.duration, label: r.label,
        events: r.events.map(e => ({start: r.position + e.position, duration: e.duration, pitch: e.pitch, velocity: e.velocity}))}))
    for (const r of replace) {r.remove()}
    const region = unit.noteTracks[0].addRegion({position: SPEC.from, duration: length, label: SPEC.regionLabel})
    region.addEvents(t.notes.map(n => ({position: n.start - SPEC.from, duration: n.duration, pitch: n.pitch, velocity: n.velocity})))
    let automation = null
    if (t.volume !== null) {
        const lane = unit.valueTrack(unit, "volume") ?? unit.addValueTrack(unit, "volume")
        const other = lane.regions.find(r => overlaps(r) && !ours(r))
        if (other !== undefined) {
            automation = {skipped: "the volume already has automation here"}
        } else {
            const old = lane.regions.find(ours)
            const saved = old === undefined ? null : {position: old.position, duration: old.duration, label: old.label, events: old.events.map(e => ({position: e.position, value: e.value}))}
            if (old !== undefined) {old.remove()}
            const lr = lane.addRegion({position: SPEC.from, duration: length, label: SPEC.regionLabel})
            lr.addEvents([{position: 0, value: t.volume}, {position: length, value: t.volume}])
            automation = {region: lr.uuid, replaced: saved}
        }
    }
    tracks.push({label: t.label, region: region.uuid, notes: t.notes.length, replaced, automation})
}
let loop = null
if (SPEC.loop !== null) {
    loop = {enabled: project.loop.enabled, from: project.loop.from, to: project.loop.to}
    project.loop.from = SPEC.loop.from
    project.loop.to = SPEC.loop.to
    project.loop.enabled = true
}
const markers = []
for (const m of SPEC.markers) {
    if (!project.markers.some(x => x.position === m.position && x.label === m.label)) {
        project.addMarker({position: m.position, label: m.label})
        markers.push(m)
    }
}
project.openInStudio()
return {written: true, created, tracks, markers, tempo, duration, loop}`

export type PieceRegionRead = {
    readonly label: string
    readonly notes: readonly PieceNote[] | null
    readonly volume: readonly number[] | null
}

/** Read-only. The notes (song positions) and volume automation of this section's regions on each track. */
export const readPieceScript = (spec: { readonly from: number; readonly regionLabel: string; readonly tracks: readonly string[] }): StudioScript => script`
const SPEC = ${spec}
const project = await openDAW.getProject()
const find = list => list.find(r => r.label === SPEC.regionLabel && r.position === SPEC.from)
return {tracks: SPEC.tracks.map(label => {
    const unit = project.audioUnits.find(u => u.label === label)
    if (unit === undefined) {return {label, notes: null, volume: null}}
    const region = unit.noteTracks[0] === undefined ? undefined : find(unit.noteTracks[0].regions)
    const lane = unit.valueTrack(unit, "volume")
    const automation = lane === null ? undefined : find(lane.regions)
    return {
        label,
        notes: region === undefined ? null : region.events.map(e => ({start: region.position + e.position, duration: e.duration, pitch: e.pitch, velocity: e.velocity})),
        volume: automation === undefined ? null : automation.events.map(e => e.value),
    }
})}`

export type PieceInverse = {
    readonly regionLabel: string
    readonly from: number
    readonly tracks: readonly {
        readonly label: string
        readonly region: string
        readonly notes: number
        readonly restore: readonly SavedRegion[]
        readonly automation: { readonly region: string; readonly restore: SavedAutomation | null } | null
    }[]
    readonly created: readonly string[]
    readonly markers: readonly { readonly position: number; readonly label: string }[]
    readonly tempo: { readonly bpm: number; readonly meter: readonly [number, number] } | null
    readonly duration: number | null
    readonly loop: LoopState | null
}

export type RevertPieceResult = { readonly reverted: true } | { readonly reverted: false; readonly reason: "changed" | "missing"; readonly track: string }

/** Takes a section out again. Refuses when the user changed a region VibeMIDI wrote. */
export const revertPieceScript = (inverse: PieceInverse): StudioScript => script`
const INV = ${inverse}
const project = await openDAW.getProject()
const found = []
// a region restored by reverting a later version has a new uuid: find it by its label and position then
const byPlace = label => {
    const unit = project.audioUnits.find(u => u.label === label)
    const track = unit === undefined ? undefined : unit.noteTracks[0]
    return track === undefined ? null : track.regions.find(r => r.label === INV.regionLabel && r.position === INV.from) ?? null
}
for (const t of INV.tracks) {
    const region = project.findByUuid(t.region) ?? byPlace(t.label)
    if (region === null) {return {reverted: false, reason: "missing", track: t.label}}
    if (region.events.length !== t.notes || region.label !== INV.regionLabel) {return {reverted: false, reason: "changed", track: t.label}}
    found.push({t, region})
}
for (const {t, region} of found) {
    const unit = region.track.audioUnit
    region.remove()
    for (const saved of t.restore) {
        unit.noteTracks[0].addRegion({position: saved.position, duration: saved.duration, label: saved.label})
            .addEvents(saved.events.map(n => ({position: n.start - saved.position, duration: n.duration, pitch: n.pitch, velocity: n.velocity})))
    }
    if (t.automation !== null) {
        const lane = unit.valueTrack(unit, "volume")
        const lr = project.findByUuid(t.automation.region)
            ?? (lane === null ? null : lane.regions.find(r => r.label === INV.regionLabel && r.position === INV.from) ?? null)
        if (lr !== null) {lr.remove()}
        if (t.automation.restore !== null) {
            const lane = unit.valueTrack(unit, "volume")
            lane.addRegion({position: t.automation.restore.position, duration: t.automation.restore.duration, label: t.automation.restore.label})
                .addEvents(t.automation.restore.events)
        }
    }
}
for (const label of INV.created) {
    const unit = project.audioUnits.find(u => u.label === label)
    if (unit !== undefined && unit.noteTracks.every(track => track.regions.length === 0)) {unit.remove()}
}
for (const m of INV.markers) {
    for (const marker of project.markers) {if (marker.position === m.position && marker.label === m.label) {marker.remove()}}
}
if (INV.tempo !== null) {
    project.bpm = INV.tempo.bpm
    project.timeSignature = {numerator: INV.tempo.meter[0], denominator: INV.tempo.meter[1]}
}
if (INV.duration !== null) {project.duration = INV.duration}
if (INV.loop !== null) {
    project.loop.from = INV.loop.from
    project.loop.to = INV.loop.to
    project.loop.enabled = INV.loop.enabled
}
project.openInStudio()
return {reverted: true}`
