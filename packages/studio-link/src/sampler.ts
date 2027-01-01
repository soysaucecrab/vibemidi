// Templates for Sampler instruments built from samples the studio knows (stock samples, or ones VibeMIDI added).

import { script, type StudioScript } from "./scripts.ts"

export type SamplePitch = { readonly uuid: string; readonly hz: number | null }

/**
 * Read-only: plays each sample at its native rate (one zone, root key 60, note 60) in a project that is never opened,
 * and estimates its fundamental with YIN over 50 ms from 0.15 s in (autocorrelation picked harmonics of organ pipes). To measure how a family numbers octaves.
 */
export const samplePitchScript = (uuids: readonly string[]): StudioScript => script`
const UUIDS = ${uuids}
const RATE = 48000
const all = await openDAW.listSamples()
const out = []
for (const uuid of UUIDS) {
    const sample = all.find(s => s.uuid === uuid)
    if (!sample) {out.push({uuid, hz: null}); continue}
    const project = openDAW.newProject("VibeMIDI pitch probe")
    project.bpm = 120
    const unit = project.addInstrumentUnit("Sampler", {label: "Probe"})
    unit.instrument.addZone(sample, {keyLow: 0, keyHigh: 127, rootKey: 60})
    unit.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar}).addEvent({position: 0, duration: PPQN.Bar, pitch: 60, velocity: 1})
    project.duration = PPQN.Bar
    const audio = await project.mixdown({sampleRate: RATE})
    const x = audio.frames[0]
    // YIN: cumulative mean normalised difference, first dip under 0.15, parabolic interpolation
    const start = Math.floor(0.15 * RATE), W = Math.floor(0.05 * RATE)
    const minLag = Math.floor(RATE / 2000), maxLag = Math.floor(RATE / 25)
    const d = new Float64Array(maxLag + 2)
    for (let lag = 1; lag <= maxLag + 1; lag++) {
        let sum = 0
        for (let i = start; i < start + W; i++) {const diff = (x[i] ?? 0) - (x[i + lag] ?? 0); sum += diff * diff}
        d[lag] = sum
    }
    const cmnd = new Float64Array(maxLag + 2)
    let running = 0
    cmnd[0] = 1
    for (let lag = 1; lag <= maxLag + 1; lag++) {running += d[lag]; cmnd[lag] = d[lag] * lag / (running || 1)}
    let lag = -1
    for (let t = minLag; t <= maxLag; t++) {
        if (cmnd[t] < 0.15) {
            while (t + 1 <= maxLag && cmnd[t + 1] < cmnd[t]) {t++}
            lag = t
            break
        }
    }
    if (lag < 0) {let best = minLag; for (let t = minLag; t <= maxLag; t++) {if (cmnd[t] < cmnd[best]) {best = t}} lag = best}
    const a = cmnd[lag - 1], b = cmnd[lag], c = cmnd[lag + 1]
    const shift = (a - 2 * b + c) !== 0 ? 0.5 * (a - c) / (a - 2 * b + c) : 0
    const bestLag = lag + shift
    out.push({uuid, hz: bestLag > 0 ? Math.round(RATE / bestLag * 10) / 10 : null})
}
return {pitches: out}`

export type SamplerZoneSpec = {
    readonly sampleUuid: string
    readonly keyLow: number
    readonly keyHigh: number
    readonly rootKey: number
    readonly velocityLow: number
    readonly velocityHigh: number
    readonly tune?: number
    /** Loop while the note is held, in frames, with a crossfade in seconds */
    readonly loop?: { readonly start: number; readonly end: number; readonly fade: number }
}

export type SamplerSpec = {
    readonly label: string
    /** Track volume in dB (-96 to 6) */
    readonly volume: number
    /** The Sampler's own volume in dB (at most 0; openDAW's default is -3) */
    readonly instrumentVolume?: number
    readonly zones: readonly SamplerZoneSpec[]
    readonly amp: { readonly attack: number; readonly release: number }
    readonly voices?: number
    /** Seconds; with legato on, one voice glides between tied notes (a solo string) */
    readonly glide?: number
    readonly legato?: boolean
    /** LFO 1 to pitch: rate Hz, delay and fade in seconds, depth in cents */
    readonly vibrato?: { readonly rate: number; readonly delay: number; readonly fade: number; readonly cents: number }
    readonly reverb?: { readonly decay: number; readonly wet: number }
}

export type AddSamplerResult = { readonly added: true; readonly uuid: string; readonly zones: number; readonly mismatched: number } | { readonly added: false; readonly reason: "exists" | "missing-sample"; readonly detail?: string }

/** Adds a Sampler track with the zones. Refuses a taken label or a sample the studio does not have. */
export const addSamplerScript = (spec: SamplerSpec): StudioScript => script`
const S = ${spec}
const project = await openDAW.getProject()
if (project.audioUnits.some(u => u.label === S.label)) {return {added: false, reason: "exists"}}
const all = await openDAW.listSamples()
const byUuid = new Map(all.map(s => [s.uuid, s]))
const missing = S.zones.find(z => !byUuid.has(z.sampleUuid))
if (missing) {return {added: false, reason: "missing-sample", detail: missing.sampleUuid}}
const unit = project.addInstrumentUnit("Sampler", {label: S.label, volume: S.volume})
const sampler = unit.instrument
if (S.voices !== undefined) {sampler.voices = S.voices}
if (S.instrumentVolume !== undefined) {sampler.volume = S.instrumentVolume}
if (S.glide !== undefined) {sampler.glide = S.glide}
if (S.legato !== undefined) {sampler.legato = S.legato}
sampler.ampEnvelope.attack = S.amp.attack
sampler.ampEnvelope.release = S.amp.release
let mismatched = 0
for (const z of S.zones) {
    const loop = z.loop ? {loopMode: 1, loopStart: z.loop.start, loopEnd: z.loop.end, loopFade: z.loop.fade} : {}
    const tune = z.tune === undefined ? {} : {tune: z.tune}
    const zone = sampler.addZone(byUuid.get(z.sampleUuid), {keyLow: z.keyLow, keyHigh: z.keyHigh, rootKey: z.rootKey, velocityLow: z.velocityLow, velocityHigh: z.velocityHigh, ...loop, ...tune})
    // openDAW clamps some values silently (zone gain above 0 dB): count zones that did not take what was asked
    const wanted = {keyLow: z.keyLow, keyHigh: z.keyHigh, rootKey: z.rootKey, velocityLow: z.velocityLow, velocityHigh: z.velocityHigh, ...loop, ...tune}
    if (Object.entries(wanted).some(([key, value]) => Math.abs(zone[key] - value) > 1e-3)) {mismatched++}
}
if (S.vibrato !== undefined) {
    const lfo = sampler.lfos[0]
    lfo.rate = S.vibrato.rate
    lfo.delay = S.vibrato.delay
    lfo.fade = S.vibrato.fade
    // a full amount is 48 semitones
    sampler.addModulation(2, 0, S.vibrato.cents / 4800)
}
if (S.reverb !== undefined) {unit.addAudioEffect("Reverb", {label: "VibeMIDI Hall", decay: S.reverb.decay, preDelay: 0.03, damp: 0.5, filter: 0, dry: 0, wet: S.reverb.wet})}
project.openInStudio()
return {added: true, uuid: unit.uuid, zones: sampler.zones.length, mismatched}`

export type AudioUpload = {
    readonly name: string
    readonly sampleRate: number
    readonly channels: number
    readonly frames: number
    /** Interleaved 16-bit little-endian PCM, base64 */
    readonly pcm16: string
}

export type AddAudioSampleResult = { readonly uuid: string; readonly added: boolean; readonly duration: number }

/** Adds a sample to the studio from PCM, unless one with the name exists (then returns that one). */
export const addAudioSampleScript = (upload: AudioUpload): StudioScript => script`
const U = ${upload}
const existing = (await openDAW.listSamples()).find(s => s.name === U.name)
if (existing) {return {uuid: existing.uuid, added: false, duration: existing.duration}}
const text = atob(U.pcm16)
const bytes = new Uint8Array(text.length)
for (let i = 0; i < text.length; i++) {bytes[i] = text.charCodeAt(i)}
const ints = new Int16Array(bytes.buffer, 0, U.frames * U.channels)
const audio = AudioData.create(U.sampleRate, U.frames, U.channels)
for (let c = 0; c < U.channels; c++) {
    const out = audio.frames[c]
    for (let i = 0; i < U.frames; i++) {out[i] = ints[i * U.channels + c] / 32768}
}
const sample = await openDAW.addSample(audio, U.name)
return {uuid: sample.uuid, added: true, duration: sample.duration}`

export type SamplerSamples = { readonly count: number; readonly instrument: string | null; readonly samples: readonly string[] }

/** Read-only: the instrument of the track with this label and, for a Sampler, the names of its zones' samples. */
export const samplerSamplesScript = (label: string): StudioScript => script`
const LABEL = ${label}
const project = await openDAW.getProject()
const units = project.audioUnits.filter(u => u.label === LABEL)
if (units.length !== 1) {return {count: units.length, instrument: null, samples: []}}
const instrument = units[0].instrument
const key = instrument ? instrument.key : null
return {count: 1, instrument: key, samples: key === "Sampler" ? instrument.zones.map(z => z.sample ? z.sample.name : null).filter(n => n !== null) : []}`
