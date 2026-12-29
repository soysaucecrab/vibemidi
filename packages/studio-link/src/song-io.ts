// Templates that build a project from notes and render audio. Used by evaluation now and by composition later.

import { script, type StudioScript } from "./scripts.ts"

/** Simple Vaporisateur patches, so evaluation songs sound like what they are. */
export const PATCHES = {
    lead: { waveform: 2, cutoff: 6000, resonance: 0.2, attack: 0.005, decay: 0.3, sustain: 0.7, release: 0.25, volume: -10 },
    keys: { waveform: 1, cutoff: 3500, resonance: 0.1, attack: 0.002, decay: 0.8, sustain: 0.25, release: 0.4, volume: -13 },
    soft: { waveform: 0, cutoff: 4000, resonance: 0.1, attack: 0.02, decay: 0.4, sustain: 0.6, release: 0.4, volume: -12 },
    bass: { waveform: 2, cutoff: 1200, resonance: 0.2, attack: 0.003, decay: 0.3, sustain: 0.7, release: 0.1, volume: -8 },
} as const

export type Patch = keyof typeof PATCHES

export type SongTrack = {
    readonly label: string
    readonly patch: Patch
    /** Song positions in PPQN, velocity 0..1 */
    readonly notes: readonly { readonly start: number; readonly duration: number; readonly pitch: number; readonly velocity: number }[]
}

export type SongSpec = {
    readonly name: string
    readonly bpm: number
    readonly meter: readonly [number, number]
    /** PPQN */
    readonly duration: number
    readonly tracks: readonly SongTrack[]
    /** Timeline markers, song positions in PPQN */
    readonly markers?: readonly { readonly position: number; readonly label: string }[]
}

/**
 * Rebuilds the project open in the studio from the spec: removes every unit but the output and every marker, then adds
 * the tracks. One edit of the same project, because openDAW.newProject().openInStudio() asks the user to confirm
 * closing a changed project and returns before they answer (findings, 2026-12-29).
 */
export const loadSongScript = (song: SongSpec, patches: typeof PATCHES = PATCHES): StudioScript => script`
const SONG = ${song}
const PATCHES = ${patches}
const project = await openDAW.getProject()
for (const unit of [...project.audioUnits]) {if (unit.kind !== "output") {unit.remove()}}
for (const marker of [...project.markers]) {marker.remove()}
project.bpm = SONG.bpm
project.timeSignature = {numerator: SONG.meter[0], denominator: SONG.meter[1]}
project.duration = SONG.duration
for (const track of SONG.tracks) {
    const patch = PATCHES[track.patch]
    const unit = project.addInstrumentUnit("Vaporisateur", {label: track.label, volume: patch.volume},
        {cutoff: patch.cutoff, resonance: patch.resonance, attack: patch.attack, decay: patch.decay, sustain: patch.sustain, release: patch.release})
    unit.instrument.oscillators[0].waveform = patch.waveform
    if (track.notes.length > 0) {
        unit.noteTracks[0].addRegion({position: 0, duration: SONG.duration, label: track.label})
            .addEvents(track.notes.map(n => ({position: n.start, duration: n.duration, pitch: n.pitch, velocity: n.velocity})))
    }
}
for (const marker of SONG.markers ?? []) {project.addMarker({position: marker.position, label: marker.label})}
project.openInStudio()
return {name: SONG.name, tracks: SONG.tracks.map(t => t.label)}`

export type RenderResult = {
    readonly sampleRate: number
    readonly channels: number
    readonly frames: number
    /** A 16-bit PCM WAV file, base64 */
    readonly wav: string
}

/**
 * Read-only for the studio: renders the open project and returns a 16-bit WAV as base64. Does not call openInStudio.
 * openDAW's mixdown stops where the last note ends (findings, 2026-12-28), so callers pad to a common length.
 */
export const renderWavScript = (sampleRate = 44100): StudioScript => script`
const RATE = ${sampleRate}
const project = await openDAW.getProject()
const audio = await project.mixdown({sampleRate: RATE})
const channels = Math.min(2, audio.frames.length)
const frames = audio.frames[0].length
const bytes = new Uint8Array(44 + frames * channels * 2)
const view = new DataView(bytes.buffer)
const text = (offset, s) => { for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i)) }
text(0, "RIFF"); view.setUint32(4, 36 + frames * channels * 2, true); text(8, "WAVE")
text(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true)
view.setUint32(24, RATE, true); view.setUint32(28, RATE * channels * 2, true); view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true)
text(36, "data"); view.setUint32(40, frames * channels * 2, true)
let offset = 44
for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) {
        const v = Math.max(-1, Math.min(1, audio.frames[c][i]))
        view.setInt16(offset, v < 0 ? v * 0x8000 : v * 0x7fff, true)
        offset += 2
    }
}
let binary = ""
for (let i = 0; i < bytes.length; i += 0x8000) {binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000))}
return {sampleRate: RATE, channels, frames, wav: btoa(binary)}`

/** Pads with silence or cuts a 16-bit PCM WAV (as renderWavScript makes) to exactly `seconds`. */
export const fitWav = (wav: Uint8Array, seconds: number): Uint8Array => {
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
    const channels = view.getUint16(22, true), rate = view.getUint32(24, true)
    const dataBytes = Math.round(seconds * rate) * channels * 2
    const out = new Uint8Array(44 + dataBytes)
    out.set(wav.subarray(0, 44))
    out.set(wav.subarray(44, 44 + Math.min(dataBytes, wav.length - 44)), 44)
    const outView = new DataView(out.buffer)
    outView.setUint32(4, 36 + dataBytes, true)
    outView.setUint32(40, dataBytes, true)
    return out
}

export type StudioSample = { readonly uuid: string; readonly name: string; readonly duration: number; readonly sampleRate: number; readonly origin: string | null }

/** Read-only: every sample the studio knows (stock and user samples). */
export const listSamplesScript = (): StudioScript => script`
const list = await openDAW.listSamples()
return {samples: list.map(s => ({uuid: s.uuid, name: s.name, duration: s.duration, sampleRate: s.sample_rate, origin: s.origin ?? null}))}`
