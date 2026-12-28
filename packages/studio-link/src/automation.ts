// Templates for automation lanes on devices VibeMIDI owns: read them, apply a planned change across several devices
// and lanes in one script (with optional before/after measurement), read regions back, and revert. Plans are made
// in TypeScript; these scripts only execute them and refuse when the project no longer matches what was read.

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

/**
 * A device by key and label on the unit; or inside a Composite (`within`: the Composite's label and entry index); or a
 * Composite entry itself (key "Entry", the Composite's label and `entry`), whose `mute` can be automated.
 */
export type DeviceRef = {
    readonly key: string
    readonly label: string
    readonly within?: { readonly label: string; readonly entry: number }
    readonly entry?: number
}
export type LaneRef = { readonly device: number; readonly parameter: string }

export type AutomationState = {
    readonly bpm: number
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly duration: number
    readonly tempoChanges: boolean
    /** How many units carry the requested label. Anything but 1 means the request is ambiguous or wrong */
    readonly unitCount: number
    readonly labels: readonly string[]
    readonly unit: { readonly uuid: string; readonly kind: string } | null
    /** Per requested device: how many effects match key and label, and the one if exactly one does */
    readonly devices: readonly { readonly count: number; readonly state: EffectState | null }[]
    /** Per requested lane: its track and regions, if the device and the lane exist */
    readonly lanes: readonly { readonly trackUuid: string | null; readonly regions: readonly RegionSnapshot[] }[]
}

export type ReadAutomationParams = {
    readonly unitLabel: string
    readonly devices: readonly DeviceRef[]
    readonly lanes: readonly LaneRef[]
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

/** Read-only. Describes the song, the unit, the requested devices and their lanes. */
export const readAutomationScript = (params: ReadAutomationParams): StudioScript => script`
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
    unit: null,
    devices: P.devices.map(() => ({count: 0, state: null})),
    lanes: P.lanes.map(() => ({trackUuid: null, regions: []}))
}
if (units.length !== 1) {return base}
const unit = units[0]
const composites = label => unit.audioEffects.filter(effect => effect.key === "Composite" && effect.label === label)
const find = ref => {
    if (ref.key === "Entry") {
        const list = composites(ref.label)
        return list.length === 1 && list[0].entries[ref.entry] ? [list[0].entries[ref.entry]] : []
    }
    if (ref.within) {
        const list = composites(ref.within.label)
        const entry = list.length === 1 ? list[0].entries[ref.within.entry] : undefined
        return entry ? entry.audioEffects.filter(effect => effect.key === ref.key && effect.label === ref.label) : []
    }
    return unit.audioEffects.filter(effect => effect.key === ref.key && effect.label === ref.label)
}
const found = P.devices.map(find)
return {
    ...base,
    unit: {uuid: unit.uuid, kind: unit.kind},
    devices: found.map((list, i) => ({
        count: list.length,
        state: list.length === 1 ? {uuid: list[0].uuid, key: P.devices[i].key, label: P.devices[i].label, enabled: list[0].enabled ?? true} : null
    })),
    lanes: P.lanes.map(lane => {
        const list = found[lane.device]
        const track = list.length === 1 ? unit.valueTrack(list[0], lane.parameter) : null
        return track === null ? {trackUuid: null, regions: []} : {trackUuid: track.uuid, regions: track.regions.map(snapshotRegion)}
    })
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
    /** Render only the edited unit (other instruments muted for the render), so other tracks do not hide the change */
    readonly solo?: boolean
}

export type Levels = {
    readonly seconds: number
    readonly rmsDb: number | null
    readonly peakDb: number | null
    /** Power in 20-250, 250-1k, 1k-4k, 4k-20k Hz of the mono sum, dB relative to a common reference */
    readonly bandsDb: readonly number[] | null
    /** Power of the side signal (L-R)/2, dB on the same scale as rmsDb. Null for mono renders */
    readonly sideDb: number | null
    /**
     * How spiky the sound is: the loudest 2.7 ms window of the sample-to-sample difference (which stresses the highest
     * frequencies) over the median window, in dB. Clicks and ticks raise it (SPEC 9: an attack added for clarity was
     * heard as ticking). Null when the span is too short.
     */
    readonly clickDb?: number | null
}

export type SegmentMeasurement = MeasureSegment & {
    readonly before: Levels
    readonly after: Levels
    /** Energy of (after - before), sample by sample, relative to the before energy, dB. Null when silent */
    readonly differenceDb: number | null
}

/** metric: a band index 0..3, or "side" for the stereo side signal */
export type Violation = {
    readonly segment: string
    readonly metric: number | "side"
    readonly before: number
    readonly after: number
}

export const BAND_EDGES_HZ: readonly (readonly [number, number])[] = [[20, 250], [250, 1000], [1000, 4000], [4000, 20000]]

export const MEASURE = script`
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
    const stereo = channels.length >= 2
    const mono = i => {
        let sum = 0
        for (const channel of channels) {sum += channel[i]}
        return sum / channels.length
    }
    let energy = 0, side = 0, peak = 0
    for (let i = start; i < end; i++) {
        const v = mono(i)
        energy += v * v
        peak = Math.max(peak, Math.abs(v))
        if (stereo) {
            const s = (channels[0][i] - channels[1][i]) / 2
            side += s * s
        }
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
    const WINDOW = 128
    const windows = []
    for (let w = start + 1; w + WINDOW <= end; w += WINDOW) {
        let e = 0
        for (let i = w; i < w + WINDOW; i++) {const d = mono(i) - mono(i - 1); e += d * d}
        windows.push(e)
    }
    let clickDb = null
    if (windows.length >= 16) {
        const sorted = [...windows].sort((a, b) => a - b)
        const median = sorted[Math.floor(sorted.length / 2)]
        clickDb = median > 0 ? Math.round(1000 * Math.log10(sorted[sorted.length - 1] / median)) / 100 : null
    }
    return {
        seconds: count / rate,
        rmsDb: count > 0 ? toDb(energy / count) : null,
        peakDb: count > 0 ? toDb(peak * peak) : null,
        bandsDb: blocks > 0 ? bands.map(power => toDb(power / norm)) : null,
        sideDb: stereo && count > 0 ? toDb(side / count) : null,
        clickDb
    }
}
const differenceDb = (a, b, fromSeconds, toSeconds) => {
    const rate = a.sampleRate, count = Math.min(a.frames[0].length, b.frames[0].length)
    const start = Math.max(0, Math.floor(fromSeconds * rate)), end = Math.min(count, Math.floor(toSeconds * rate))
    let base = 0, diff = 0
    for (let c = 0; c < Math.min(a.frames.length, b.frames.length); c++) {
        const x = a.frames[c], y = b.frames[c]
        for (let i = start; i < end; i++) {
            base += x[i] * x[i]
            const d = y[i] - x[i]
            diff += d * d
        }
    }
    return base > 0 ? toDb(diff / base) : null
}
const findViolations = (plan, before, after) => {
    const out = []
    const check = (segment, metric, a, b) => {
        if (Math.max(a, b) < plan.floorDb) {return}
        if (Math.abs(b - a) > plan.toleranceDb) {out.push({segment: segment.name, metric, before: a, after: b})}
    }
    plan.segments.forEach((segment, s) => {
        if (!segment.guard) {return}
        const a = before[s], b = after[s]
        if (a.bandsDb !== null && b.bandsDb !== null) {a.bandsDb.forEach((level, band) => check(segment, band, level, b.bandsDb[band]))}
        if (a.sideDb !== null && b.sideDb !== null) {check(segment, "side", a.sideDb, b.sideDb)}
    })
    return out
}`

export type ApplyDevice = {
    /** null creates the device */
    readonly uuid: string | null
    readonly key: string
    /** Initial values when created (label included) */
    readonly props: Readonly<Record<string, unknown>>
    /** A Composite is created with this many entries, all unmuted (an entry created muted never comes back) */
    readonly entries?: number
    /** Created inside entry `entry` of the Composite at index `device` in this list */
    readonly within?: { readonly device: number; readonly entry: number }
    /** Not a device: entry `index` of the Composite at index `device` */
    readonly entryOf?: { readonly device: number; readonly index: number }
}

export type ApplyLane = {
    readonly device: number
    readonly parameter: string
    /** null finds or creates the lane on the device */
    readonly trackUuid: string | null
    /** Regions to remove. Each must still match its snapshot, or nothing is applied */
    readonly remove: readonly RegionSnapshot[]
    readonly add: readonly RegionSpec[]
}

export type ApplyAutomationParams = {
    readonly unitUuid: string
    readonly devices: readonly ApplyDevice[]
    readonly lanes: readonly ApplyLane[]
    readonly measure: MeasurePlan | null
}

export type ApplyAutomationResult =
    | {
        readonly applied: true
        readonly devices: readonly { readonly uuid: string; readonly created: boolean }[]
        readonly lanes: readonly { readonly trackUuid: string; readonly created: boolean; readonly added: readonly string[] }[]
        readonly measurement: readonly SegmentMeasurement[] | null
    }
    | {
        readonly applied: false
        readonly reason: "unit-missing" | "device-missing" | "track-missing" | "changed" | "outside-changed"
        readonly uuid?: string
        readonly measurement?: readonly SegmentMeasurement[]
        readonly violations?: readonly Violation[]
    }

/** Applies a planned change in one script and opens it in the studio, unless a guard fails. */
export const applyAutomationScript = (params: ApplyAutomationParams): StudioScript => script`
const P = ${params}
${SNAPSHOT}
${MEASURE}
const project = await openDAW.getProject()
const unit = project.findByUuid(P.unitUuid)
if (!unit) {return {applied: false, reason: "unit-missing"}}
const doomed = []
for (const lane of P.lanes) {
    for (const snapshot of lane.remove) {
        const region = project.findByUuid(snapshot.uuid)
        if (!region || !sameRegion(region, snapshot)) {return {applied: false, reason: "changed", uuid: snapshot.uuid}}
        doomed.push(region)
    }
}
const existing = []
for (const device of P.devices) {
    if (device.uuid === null) {existing.push(null); continue}
    const found = project.findByUuid(device.uuid)
    if (!found) {return {applied: false, reason: "device-missing", uuid: device.uuid}}
    existing.push(found)
}
const tracks = []
for (const lane of P.lanes) {
    if (lane.trackUuid === null) {tracks.push(null); continue}
    const found = project.findByUuid(lane.trackUuid)
    if (!found) {return {applied: false, reason: "track-missing", uuid: lane.trackUuid}}
    tracks.push(found)
}
const songDuration = project.duration
const render = async () => {
    project.duration = P.measure.renderUntil
    // solo by muting the other instruments, and put every mute back before anything is opened in the studio
    const others = P.measure.solo ? project.audioUnits.filter(u => u.uuid !== unit.uuid && u.kind === "instrument" && !u.mute) : []
    for (const other of others) {other.mute = true}
    try {
        return await project.mixdown({sampleRate: 48000})
    } finally {
        for (const other of others) {other.mute = false}
        project.duration = songDuration
    }
}
let before = null, beforeAudio = null
if (P.measure) {
    beforeAudio = await render()
    before = P.measure.segments.map(s => measureAudio(beforeAudio, s.from, s.to))
}
const devices = []
P.devices.forEach((device, i) => {
    if (existing[i] !== null) {devices.push({effect: existing[i], created: false}); return}
    if (device.entryOf) {devices.push({effect: devices[device.entryOf.device].effect.entries[device.entryOf.index], created: false}); return}
    const host = device.within ? devices[device.within.device].effect.entries[device.within.entry] : unit
    const effect = host.addAudioEffect(device.key, device.props)
    for (let e = 0; e < (device.entries ?? 0); e++) {effect.addEntry({mute: false})}
    devices.push({effect, created: true})
})
for (const region of doomed) {region.remove()}
const lanes = P.lanes.map((lane, i) => {
    const effect = devices[lane.device].effect
    let track = tracks[i] ?? unit.valueTrack(effect, lane.parameter)
    const created = track === null
    if (created) {track = unit.addValueTrack(effect, lane.parameter)}
    const added = lane.add.map(spec => {
        const region = track.addRegion({position: spec.position, duration: spec.duration, loopDuration: spec.duration, label: spec.label})
        region.addEvents(spec.events)
        return region.uuid
    })
    return {trackUuid: track.uuid, created, added}
})
let measurement = null
if (P.measure) {
    const audio = await render()
    const after = P.measure.segments.map(s => measureAudio(audio, s.from, s.to))
    measurement = P.measure.segments.map((segment, i) => ({
        ...segment, before: before[i], after: after[i], differenceDb: differenceDb(beforeAudio, audio, segment.from, segment.to)
    }))
    const violations = findViolations(P.measure, before, after)
    if (violations.length > 0) {return {applied: false, reason: "outside-changed", measurement, violations}}
}
project.openInStudio()
return {
    applied: true,
    devices: devices.map(d => ({uuid: d.effect.uuid, created: d.created})),
    lanes,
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

export type RevertLane = {
    readonly trackUuid: string
    /** Regions VibeMIDI added. Each must still match, or nothing is reverted */
    readonly remove: readonly RegionSnapshot[]
    /** Regions VibeMIDI removed, put back on the track */
    readonly restore: readonly RegionSpec[]
    readonly removeTrackIfEmpty: boolean
}

export type RevertAutomationParams = {
    readonly lanes: readonly RevertLane[]
    /** Devices VibeMIDI created: each is removed when no automation lane targets it any more */
    readonly removeDevices: readonly string[]
}

export type RevertAutomationResult =
    | {
        readonly reverted: true
        /** Per lane: uuids actually removed (a region may have come back under a new uuid), and restored */
        readonly lanes: readonly { readonly removed: readonly string[]; readonly restored: readonly string[]; readonly removedTrack: boolean }[]
        readonly removedDevices: readonly string[]
    }
    | { readonly reverted: false; readonly reason: "track-missing" | "changed"; readonly uuid?: string }

/** Undoes a change if nobody touched its result since. Checks everything before changing anything. */
export const revertAutomationScript = (params: RevertAutomationParams): StudioScript => script`
const P = ${params}
${SNAPSHOT}
const project = await openDAW.getProject()
const unit0 = effect => project.audioUnits.find(u => u.audioEffects.some(e => e.key === "Composite" && e.entries.some(entry => entry.audioEffects.some(x => x.uuid === effect.uuid))))
const plans = []
for (const lane of P.lanes) {
    const track = project.findByUuid(lane.trackUuid)
    if (!track) {return {reverted: false, reason: "track-missing", uuid: lane.trackUuid}}
    const doomed = []
    for (const snapshot of lane.remove) {
        // A later revert may have put the region back under a new uuid: same content counts as untouched
        const region = project.findByUuid(snapshot.uuid) ?? track.regions.find(r => sameRegion(r, snapshot))
        if (!region || !sameRegion(region, snapshot)) {return {reverted: false, reason: "changed", uuid: snapshot.uuid}}
        doomed.push(region)
    }
    plans.push({lane, track, doomed})
}
const lanes = plans.map(({lane, track, doomed}) => {
    const removed = doomed.map(region => region.uuid)
    for (const region of doomed) {region.remove()}
    const restored = lane.restore.map(spec => {
        const region = track.addRegion({position: spec.position, duration: spec.duration, loopDuration: spec.duration, label: spec.label})
        region.addEvents(spec.events)
        return region.uuid
    })
    let removedTrack = false
    if (lane.removeTrackIfEmpty && track.regions.length === 0) {
        track.remove()
        removedTrack = true
    }
    return {removed, restored, removedTrack}
})
const removedDevices = []
// a Composite counts as used while any lane targets it, one of its entries, or a device inside them
const inside = effect => effect.key === "Composite"
    ? [effect.uuid, ...effect.entries.flatMap(entry => [entry.uuid, ...entry.audioEffects.map(e => e.uuid)])]
    : [effect.uuid]
for (const uuid of P.removeDevices) {
    const effect = project.findByUuid(uuid)
    if (!effect || typeof effect.remove !== "function") {continue}
    const owner = effect.audioUnit ?? unit0(effect)
    const ids = inside(effect)
    if (owner && !owner.valueTracks.some(lane => lane.target && ids.includes(lane.target.uuid))) {
        effect.remove()
        removedDevices.push(uuid)
    }
}
project.openInStudio()
return {reverted: true, lanes, removedDevices}`
