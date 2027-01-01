// Templates for the mixer and track tools (SPEC 6.1): measure a range, set a unit's volume, pan and mute, add a track.

import { MEASURE, type Levels } from "./automation.ts"
import { INSTRUMENT_PATCHES, type PatchName } from "./piece.ts"
import { script, type StudioScript } from "./scripts.ts"

export type MeasureRangeParams = {
    readonly fromSeconds: number
    readonly toSeconds: number
    /** Render up to here (PPQN) */
    readonly renderUntil: number
    /** Measure only this unit (the others muted for the render), or the whole mix */
    readonly soloUuid: string | null
}

/** Read-only: renders the open project (never opened) and measures one span. */
export const measureRangeScript = (params: MeasureRangeParams): StudioScript => script`
const P = ${params}
${MEASURE}
const project = await openDAW.getProject()
const length = project.duration
project.duration = P.renderUntil
const others = P.soloUuid === null ? [] : project.audioUnits.filter(u => u.uuid !== P.soloUuid && u.kind === "instrument" && !u.mute)
for (const other of others) {other.mute = true}
try {
    const audio = await project.mixdown({sampleRate: 48000})
    return {levels: measureAudio(audio, P.fromSeconds, P.toSeconds)}
} finally {
    for (const other of others) {other.mute = false}
    project.duration = length
}`

export type MeasureRangeResult = { readonly levels: Levels }

export type MixerState = { readonly volume: number; readonly panning: number; readonly mute: boolean }

export type MixerUnit = {
    readonly count: number
    readonly labels: readonly string[]
    readonly unit: (MixerState & { readonly uuid: string }) | null
}

/** Read-only: the mixer values of the unit with this label. */
export const readMixerScript = (label: string): StudioScript => script`
const LABEL = ${label}
const project = await openDAW.getProject()
const units = project.audioUnits.filter(u => u.label === LABEL)
const unit = units.length === 1 ? units[0] : null
return {
    count: units.length,
    labels: project.audioUnits.map(u => u.label),
    unit: unit === null ? null : {uuid: unit.uuid, volume: unit.volume, panning: unit.panning, mute: unit.mute},
}`

export type SetMixerParams = { readonly uuid: string; readonly expect: MixerState; readonly set: Partial<MixerState> }
export type SetMixerResult = { readonly applied: true } | { readonly applied: false; readonly reason: "missing" | "changed" }

/** Sets mixer values if the unit still has the values that were read. */
export const setMixerScript = (params: SetMixerParams): StudioScript => script`
const P = ${params}
const project = await openDAW.getProject()
const unit = project.findByUuid(P.uuid)
if (!unit) {return {applied: false, reason: "missing"}}
if (Math.abs(unit.volume - P.expect.volume) > 1e-3 || Math.abs(unit.panning - P.expect.panning) > 1e-3 || unit.mute !== P.expect.mute) {
    return {applied: false, reason: "changed"}
}
if (P.set.volume !== undefined) {unit.volume = P.set.volume}
if (P.set.panning !== undefined) {unit.panning = P.set.panning}
if (P.set.mute !== undefined) {unit.mute = P.set.mute}
project.openInStudio()
return {applied: true}`

export type AddTrackResult = { readonly added: true; readonly uuid: string } | { readonly added: false; readonly reason: "exists" }

/** Adds an instrument track made from a patch. Refuses a label that is already taken. */
export const addTrackScript = (params: { readonly label: string; readonly patch: PatchName }): StudioScript => script`
const P = ${params}
const PATCH = ${INSTRUMENT_PATCHES}[P.patch]
const project = await openDAW.getProject()
if (project.audioUnits.some(u => u.label === P.label)) {return {added: false, reason: "exists"}}
const unit = project.addInstrumentUnit(PATCH.instrument, {label: P.label, volume: PATCH.volume}, PATCH.props)
PATCH.oscillators.forEach((o, i) => {
    const osc = unit.instrument.oscillators[i]
    osc.waveform = o.waveform
    osc.volume = o.volume
    osc.octave = o.octave
})
for (const effect of PATCH.effects) {unit.addAudioEffect(effect.key, effect.props)}
project.openInStudio()
return {added: true, uuid: unit.uuid}`

export type RemoveTrackResult = { readonly removed: true } | { readonly removed: false; readonly reason: "missing" | "in-use" }

/** Removes a track VibeMIDI added, only while it has no regions (nobody put music on it since). */
export const removeTrackScript = (uuid: string): StudioScript => script`
const UUID = ${uuid}
const project = await openDAW.getProject()
const unit = project.findByUuid(UUID)
if (!unit) {return {removed: false, reason: "missing"}}
if (unit.noteTracks.some(t => t.regions.length > 0) || unit.valueTracks.some(t => t.regions.length > 0)) {return {removed: false, reason: "in-use"}}
unit.remove()
project.openInStudio()
return {removed: true}`

export type AutomationTargets = {
    readonly count: number
    readonly labels: readonly string[]
    readonly unit: { readonly uuid: string; readonly devices: readonly { readonly uuid: string; readonly key: string; readonly label: string }[] } | null
}

/** Read-only: a unit and its effect devices, for choosing what to automate. */
export const readAutomationTargetsScript = (label: string): StudioScript => script`
const LABEL = ${label}
const project = await openDAW.getProject()
const units = project.audioUnits.filter(u => u.label === LABEL)
const unit = units.length === 1 ? units[0] : null
return {
    count: units.length,
    labels: project.audioUnits.map(u => u.label),
    unit: unit === null ? null : {uuid: unit.uuid, devices: unit.audioEffects.map(e => ({uuid: e.uuid, key: e.key, label: e.label}))},
}`

export type PointsParams = {
    readonly unitUuid: string
    /** The unit itself (volume, panning) or one of its devices */
    readonly deviceUuid: string | null
    readonly parameter: string
    readonly from: number
    readonly to: number
    readonly label: string
    /** Positions relative to `from`, values as automation values 0..1 */
    readonly events: readonly { readonly position: number; readonly value: number }[]
}

export type PointsResult =
    | { readonly written: true; readonly trackUuid: string; readonly created: boolean; readonly region: string; readonly replaced: readonly { readonly position: number; readonly duration: number; readonly label: string; readonly events: readonly { readonly position: number; readonly value: number }[] }[] }
    | { readonly written: false; readonly reason: "missing" | "occupied" }

/** Draws one automation region over the bars. Replaces only VibeMIDI's own region for exactly these bars. */
export const writePointsScript = (params: PointsParams): StudioScript => script`
const P = ${params}
const project = await openDAW.getProject()
const unit = project.findByUuid(P.unitUuid)
const target = P.deviceUuid === null ? unit : project.findByUuid(P.deviceUuid)
if (!unit || !target) {return {written: false, reason: "missing"}}
let lane = unit.valueTrack(target, P.parameter)
const created = lane === null
if (created) {lane = unit.addValueTrack(target, P.parameter)}
const length = P.to - P.from
const mine = r => r.label === P.label && r.position === P.from && r.duration === length
const overlapping = lane.regions.filter(r => r.position < P.to && P.from < r.position + r.duration)
if (overlapping.some(r => !mine(r))) {return {written: false, reason: "occupied"}}
const replaced = overlapping.map(r => ({position: r.position, duration: r.duration, label: r.label, events: r.events.map(e => ({position: e.position, value: e.value}))}))
for (const r of overlapping) {r.remove()}
const region = lane.addRegion({position: P.from, duration: length, loopDuration: length, label: P.label})
region.addEvents(P.events)
project.openInStudio()
return {written: true, trackUuid: lane.uuid, created, region: region.uuid, replaced}`

export type TrackLevels = { readonly label: string; readonly levels: Levels }

/** Read-only: each instrument track rendered alone over one span (the others muted for each render). */
export const measureTracksScript = (params: { readonly fromSeconds: number; readonly toSeconds: number; readonly renderUntil: number }): StudioScript => script`
const P = ${params}
${MEASURE}
const project = await openDAW.getProject()
const length = project.duration
const instruments = project.audioUnits.filter(u => u.kind === "instrument")
const wasMuted = instruments.map(u => u.mute)
project.duration = P.renderUntil
const tracks = []
try {
    for (const [index, solo] of instruments.entries()) {
        // a track the user muted stays out; the others are muted only by the previous solo render
        if (wasMuted[index]) {continue}
        instruments.forEach(u => {u.mute = u !== solo})
        const audio = await project.mixdown({sampleRate: 48000})
        tracks.push({label: solo.label, levels: measureAudio(audio, P.fromSeconds, P.toSeconds)})
    }
} finally {
    instruments.forEach((u, i) => {u.mute = wasMuted[i]})
    project.duration = length
}
return {tracks}`

export type RenderRangeParams = { readonly soloUuid: string | null; readonly fromSeconds: number; readonly toSeconds: number; readonly renderUntil: number; readonly sampleRate: number }
export type RenderRangeResult = { readonly sampleRate: number; readonly channels: number; readonly frames: number; readonly pcm16: string }

/** Read-only: the rendered range (one instrument soloed, or the mix) as interleaved 16-bit PCM in base64, to listen to or analyse. */
export const renderRangeScript = (params: RenderRangeParams): StudioScript => script`
const P = ${params}
const project = await openDAW.getProject()
project.duration = P.renderUntil
for (const other of (P.soloUuid === null ? [] : project.audioUnits.filter(u => u.uuid !== P.soloUuid && u.kind === "instrument"))) {other.mute = true}
const audio = await project.mixdown({sampleRate: P.sampleRate})
const from = Math.floor(P.fromSeconds * P.sampleRate), to = Math.min(audio.frames[0].length, Math.ceil(P.toSeconds * P.sampleRate))
const channels = audio.frames.length, frames = Math.max(0, to - from)
const bytes = new Uint8Array(frames * channels * 2)
const view = new DataView(bytes.buffer)
for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
        const v = Math.max(-1, Math.min(1, audio.frames[c][from + i]))
        view.setInt16((i * channels + c) * 2, Math.round(v * 32767), true)
    }
}
let text = ""
for (let i = 0; i < bytes.length; i += 0x8000) {text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))}
return {sampleRate: P.sampleRate, channels, frames, pcm16: btoa(text)}`
