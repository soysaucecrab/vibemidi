// Templates for one automation lane on an effect VibeMIDI owns: read it, apply a planned change (with optional
// before/after measurement), read objects back, and revert. Plans are computed in TypeScript; these scripts only
// execute them and refuse when the project no longer matches what the plan was based on.

import { script, type StudioScript } from "./scripts.ts"

export type LaneEvent = { readonly position: number; readonly value: number }

export type RegionSpec = {
    readonly position: number
    readonly duration: number
    readonly label: string
    readonly events: readonly LaneEvent[]
}

export type RegionSnapshot = RegionSpec & {
    readonly uuid: string
    readonly loopDuration: number
    readonly loopOffset: number
    readonly mute: boolean
}

export type EffectState = {
    readonly uuid: string
    readonly key: string
    readonly label: string
    readonly enabled: boolean
}

export type LaneState = {
    readonly bpm: number
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly duration: number
    readonly tempoChanges: boolean
    /** How many units carry the requested label. Anything but 1 means the request is ambiguous or wrong */
    readonly unitCount: number
    readonly labels: readonly string[]
    readonly unit: { readonly uuid: string; readonly kind: string } | null
    /** How many effects of the requested key carry the requested label on that unit */
    readonly effectCount: number
    readonly effect: EffectState | null
    readonly track: { readonly uuid: string; readonly regions: readonly RegionSnapshot[] } | null
}

export type ReadLaneParams = {
    readonly unitLabel: string
    readonly effectKey: string
    readonly effectLabel: string
    readonly parameter: string
}

const SNAPSHOT = script`
const snapshotRegion = region => ({
    uuid: region.uuid,
    position: region.position,
    duration: region.duration,
    loopDuration: region.loopDuration,
    loopOffset: region.loopOffset,
    mute: region.mute,
    label: region.label,
    events: region.events.map(event => ({position: event.position, value: event.value}))
})
const sameRegion = (region, snapshot) =>
    region.position === snapshot.position && region.duration === snapshot.duration
    && region.events.length === snapshot.events.length
    && region.events.every((event, i) => event.position === snapshot.events[i].position
        && Math.abs(event.value - snapshot.events[i].value) < 1e-5)`

/** Read-only. Describes the song and the lane, if the effect and the lane exist yet. */
export const readLaneScript = (params: ReadLaneParams): StudioScript => script`
const P = ${params}
${SNAPSHOT}
const project = await openDAW.getProject()
const units = project.audioUnits.filter(unit => unit.label === P.unitLabel)
const tempo = project.tempoTrack
const base = {
    bpm: project.bpm,
    timeSignature: {numerator: project.timeSignature.numerator, denominator: project.timeSignature.denominator},
    duration: project.duration,
    tempoChanges: Boolean(tempo && tempo.enabled && tempo.events.length > 0),
    unitCount: units.length,
    labels: project.audioUnits.map(unit => unit.label),
    unit: null, effectCount: 0, effect: null, track: null
}
if (units.length !== 1) {return base}
const unit = units[0]
const effects = unit.audioEffects.filter(effect => effect.key === P.effectKey && effect.label === P.effectLabel)
const effect = effects.length === 1 ? effects[0] : null
const track = effect === null ? null : unit.valueTrack(effect, P.parameter)
return {
    ...base,
    unit: {uuid: unit.uuid, kind: unit.kind},
    effectCount: effects.length,
    effect: effect === null ? null : {uuid: effect.uuid, key: effect.key, label: effect.label, enabled: effect.enabled},
    track: track === null ? null : {uuid: track.uuid, regions: track.regions.map(snapshotRegion)}
}`

export type MeasureSegment = {
    readonly name: string
    /** Seconds */
    readonly from: number
    readonly to: number
    /** Outside the requested range: any change here beyond the tolerance stops the edit */
    readonly guard: boolean
}

export type MeasurePlan = {
    /** Render the song up to this position (PPQN), not its full length */
    readonly renderUntil: number
    readonly segments: readonly MeasureSegment[]
    readonly toleranceDb: number
    /** Bands quieter than this in both renders are not compared */
    readonly floorDb: number
}

export type Levels = {
    readonly seconds: number
    readonly rmsDb: number | null
    readonly peakDb: number | null
    /** Power in 20-250, 250-1k, 1k-4k, 4k-20k Hz, dB relative to a common reference */
    readonly bandsDb: readonly number[] | null
}

export type SegmentMeasurement = MeasureSegment & { readonly before: Levels; readonly after: Levels }

export type Violation = { readonly segment: string; readonly band: number; readonly before: number; readonly after: number }

export const BAND_EDGES_HZ: readonly (readonly [number, number])[] = [[20, 250], [250, 1000], [1000, 4000], [4000, 20000]]

const MEASURE = script`
const BAND_EDGES = ${BAND_EDGES_HZ}
const FFT_SIZE = 4096
const fftInPlace = (re, im) => {
    const n = re.length
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1
        for (; j & bit; bit >>= 1) {j ^= bit}
        j ^= bit
        if (i < j) {
            let t = re[i]; re[i] = re[j]; re[j] = t
            t = im[i]; im[i] = im[j]; im[j] = t
        }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const angle = -2 * Math.PI / len, wr = Math.cos(angle), wi = Math.sin(angle), half = len >> 1
        for (let i = 0; i < n; i += len) {
            let cr = 1, ci = 0
            for (let k = 0; k < half; k++) {
                const a = i + k, b = a + half
                const br = re[b] * cr - im[b] * ci, bi = re[b] * ci + im[b] * cr
                re[b] = re[a] - br; im[b] = im[a] - bi
                re[a] += br; im[a] += bi
                const t = cr * wr - ci * wi
                ci = cr * wi + ci * wr
                cr = t
            }
        }
    }
}
const toDb = power => Math.round(1000 * Math.log10(power + 1e-20)) / 100
const measureAudio = (audio, fromSeconds, toSeconds) => {
    const rate = audio.sampleRate, channels = audio.frames, length = channels[0].length
    const start = Math.max(0, Math.floor(fromSeconds * rate)), end = Math.min(length, Math.floor(toSeconds * rate))
    const mono = i => {
        let sum = 0
        for (const channel of channels) {sum += channel[i]}
        return sum / channels.length
    }
    let energy = 0, peak = 0
    for (let i = start; i < end; i++) {
        const v = mono(i)
        energy += v * v
        peak = Math.max(peak, Math.abs(v))
    }
    const count = Math.max(0, end - start)
    const bands = BAND_EDGES.map(() => 0)
    const re = new Float64Array(FFT_SIZE), im = new Float64Array(FFT_SIZE)
    let blocks = 0
    for (let s = start; s + FFT_SIZE <= end; s += FFT_SIZE) {
        for (let i = 0; i < FFT_SIZE; i++) {
            re[i] = mono(s + i) * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT_SIZE - 1)))
            im[i] = 0
        }
        fftInPlace(re, im)
        for (let k = 1; k < FFT_SIZE / 2; k++) {
            const hz = k * rate / FFT_SIZE, power = re[k] * re[k] + im[k] * im[k]
            for (let b = 0; b < BAND_EDGES.length; b++) {
                if (hz >= BAND_EDGES[b][0] && hz < BAND_EDGES[b][1]) {bands[b] += power}
            }
        }
        blocks++
    }
    const norm = blocks * FFT_SIZE * FFT_SIZE / 16
    return {
        seconds: count / rate,
        rmsDb: count > 0 ? toDb(energy / count) : null,
        peakDb: count > 0 ? toDb(peak * peak) : null,
        bandsDb: blocks > 0 ? bands.map(power => toDb(power / norm)) : null
    }
}
const findViolations = (plan, before, after) => {
    const out = []
    plan.segments.forEach((segment, s) => {
        if (!segment.guard) {return}
        const a = before[s].bandsDb, b = after[s].bandsDb
        if (a === null || b === null) {return}
        a.forEach((level, band) => {
            if (Math.max(level, b[band]) < plan.floorDb) {return}
            if (Math.abs(b[band] - level) > plan.toleranceDb) {
                out.push({segment: segment.name, band, before: level, after: b[band]})
            }
        })
    })
    return out
}`

export type ApplyLaneParams = {
    readonly unitUuid: string
    readonly effect: {
        /** null creates the effect */
        readonly uuid: string | null
        readonly key: string
        readonly props: Readonly<Record<string, unknown>>
    }
    readonly parameter: string
    /** null finds or creates the lane on the effect */
    readonly trackUuid: string | null
    /** Regions to remove. Each must still match its snapshot, or nothing is applied */
    readonly remove: readonly RegionSnapshot[]
    readonly add: readonly RegionSpec[]
    readonly measure: MeasurePlan | null
}

export type ApplyLaneResult =
    | {
        readonly applied: true
        readonly effect: { readonly uuid: string; readonly created: boolean }
        readonly track: { readonly uuid: string; readonly created: boolean }
        readonly added: readonly string[]
        readonly measurement: readonly SegmentMeasurement[] | null
    }
    | {
        readonly applied: false
        readonly reason: "unit-missing" | "effect-missing" | "track-missing" | "changed" | "outside-changed"
        readonly uuid?: string
        readonly measurement?: readonly SegmentMeasurement[]
        readonly violations?: readonly Violation[]
    }

/** Applies a planned lane change in one script and opens it in the studio, unless a guard fails. */
export const applyLaneScript = (params: ApplyLaneParams): StudioScript => script`
const P = ${params}
${SNAPSHOT}
${MEASURE}
const project = await openDAW.getProject()
const unit = project.findByUuid(P.unitUuid)
if (!unit) {return {applied: false, reason: "unit-missing"}}
const doomed = []
for (const snapshot of P.remove) {
    const region = project.findByUuid(snapshot.uuid)
    if (!region || !sameRegion(region, snapshot)) {return {applied: false, reason: "changed", uuid: snapshot.uuid}}
    doomed.push(region)
}
const songDuration = project.duration
const render = async () => {
    project.duration = P.measure.renderUntil
    try {
        return await project.mixdown({sampleRate: 48000})
    } finally {
        project.duration = songDuration
    }
}
let before = null
if (P.measure) {
    const audio = await render()
    before = P.measure.segments.map(s => measureAudio(audio, s.from, s.to))
}
let effect = null
if (P.effect.uuid !== null) {
    effect = project.findByUuid(P.effect.uuid)
    if (!effect) {return {applied: false, reason: "effect-missing"}}
}
const createdEffect = effect === null
if (effect === null) {effect = unit.addAudioEffect(P.effect.key, P.effect.props)}
let track = null
if (P.trackUuid !== null) {
    track = project.findByUuid(P.trackUuid)
    if (!track) {return {applied: false, reason: "track-missing"}}
} else {
    track = unit.valueTrack(effect, P.parameter)
}
const createdTrack = track === null
if (track === null) {track = unit.addValueTrack(effect, P.parameter)}
for (const region of doomed) {region.remove()}
const added = P.add.map(spec => {
    const region = track.addRegion({position: spec.position, duration: spec.duration, loopDuration: spec.duration, label: spec.label})
    region.addEvents(spec.events)
    return region.uuid
})
let measurement = null
if (P.measure) {
    const audio = await render()
    const after = P.measure.segments.map(s => measureAudio(audio, s.from, s.to))
    measurement = P.measure.segments.map((segment, i) => ({...segment, before: before[i], after: after[i]}))
    const violations = findViolations(P.measure, before, after)
    if (violations.length > 0) {return {applied: false, reason: "outside-changed", measurement, violations}}
}
project.openInStudio()
return {
    applied: true,
    effect: {uuid: effect.uuid, created: createdEffect},
    track: {uuid: track.uuid, created: createdTrack},
    added,
    measurement
}`

export type ReadRegionsResult = { readonly regions: readonly (RegionSnapshot | null)[] }

/** Read-only. Snapshots regions by uuid, null for any that does not exist. */
export const readRegionsScript = (uuids: readonly string[]): StudioScript => script`
const UUIDS = ${uuids}
${SNAPSHOT}
const project = await openDAW.getProject()
return {regions: UUIDS.map(uuid => {
    const region = project.findByUuid(uuid)
    return region ? snapshotRegion(region) : null
})}`

export type RevertLaneParams = {
    readonly trackUuid: string
    /** Regions VibeMIDI added. Each must still match, or nothing is reverted */
    readonly remove: readonly RegionSnapshot[]
    /** Regions VibeMIDI removed, put back on the track */
    readonly restore: readonly RegionSpec[]
    readonly removeTrackIfEmpty: boolean
    /** Effect VibeMIDI created: removed when no automation lane targets it any more */
    readonly removeEffectUuid: string | null
}

export type RevertLaneResult =
    | {
        readonly reverted: true
        /** Uuids of the regions actually removed (a region may have come back under a new uuid) */
        readonly removed: readonly string[]
        readonly restored: readonly string[]
        readonly removedTrack: boolean
        readonly removedEffect: boolean
    }
    | { readonly reverted: false; readonly reason: "track-missing" | "changed"; readonly uuid?: string }

/** Undoes a lane change if nobody touched the result since. */
export const revertLaneScript = (params: RevertLaneParams): StudioScript => script`
const P = ${params}
${SNAPSHOT}
const project = await openDAW.getProject()
const track = project.findByUuid(P.trackUuid)
if (!track) {return {reverted: false, reason: "track-missing"}}
const doomed = []
for (const snapshot of P.remove) {
    // A later revert may have put the region back under a new uuid: same content counts as untouched
    const region = project.findByUuid(snapshot.uuid) ?? track.regions.find(r => sameRegion(r, snapshot))
    if (!region || !sameRegion(region, snapshot)) {return {reverted: false, reason: "changed", uuid: snapshot.uuid}}
    doomed.push(region)
}
const removed = doomed.map(region => region.uuid)
for (const region of doomed) {region.remove()}
const restored = P.restore.map(spec => {
    const region = track.addRegion({position: spec.position, duration: spec.duration, loopDuration: spec.duration, label: spec.label})
    region.addEvents(spec.events)
    return region.uuid
})
let removedTrack = false
if (P.removeTrackIfEmpty && track.regions.length === 0) {
    track.remove()
    removedTrack = true
}
let removedEffect = false
if (P.removeEffectUuid !== null) {
    const effect = project.findByUuid(P.removeEffectUuid)
    if (effect && !effect.audioUnit.valueTracks.some(lane => lane.target && lane.target.uuid === effect.uuid)) {
        effect.remove()
        removedEffect = true
    }
}
project.openInStudio()
return {reverted: true, removed, restored, removedTrack, removedEffect}`
