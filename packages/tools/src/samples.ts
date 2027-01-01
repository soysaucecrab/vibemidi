// Bringing downloaded sample libraries into the studio: read the WAV files, keep the useful part, upload as 16-bit PCM.

import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { hzToMidi, IMPORT_PEAK_DB, importWindow, medianPitch, MULTISAMPLE_FAMILIES, mixToMono, parseFamily, parseWav, peakDb, SAMPLE_LIBRARIES, studioSampleName, type Audio, type FamilyId, type ImportSpec } from "@vibemidi/music-core"
import { addAudioSampleScript, listSamplesScript, type AddAudioSampleResult, type Studio, type StudioSample } from "@vibemidi/studio-link"
import { EditError } from "./shape-sound.ts"

/** VIBEMIDI_SAMPLES, else the repository's samples/ folder when it exists, else ~/.vibemidi/samples */
export const samplesDir = (env: NodeJS.ProcessEnv = process.env): string => {
    if (env.VIBEMIDI_SAMPLES !== undefined && env.VIBEMIDI_SAMPLES !== "") {return resolve(env.VIBEMIDI_SAMPLES)}
    const repo = fileURLToPath(new URL("../../../samples", import.meta.url))
    return existsSync(repo) ? repo : join(homedir(), ".vibemidi", "samples")
}

const FADE_SECONDS = 0.05

/** The kept part of a recording as interleaved 16-bit PCM, raised by `gainDb`, the end faded out over 50 ms */
export const encodeWindow = (audio: Audio, spec: Pick<ImportSpec, "startWithinDb" | "maxSeconds">, gainDb = 0): { frames: number; pcm16: Buffer } => {
    const lift = 10 ** (gainDb / 20)
    const { start, end } = importWindow(mixToMono(audio), audio.sampleRate, spec)
    const frames = end - start, channels = audio.channels.length
    const fade = Math.min(frames, Math.round(FADE_SECONDS * audio.sampleRate))
    const out = Buffer.alloc(frames * channels * 2)
    for (let i = 0; i < frames; i++) {
        const gain = lift * (i >= frames - fade ? (frames - i) / fade : 1)
        for (let c = 0; c < channels; c++) {
            const v = Math.max(-1, Math.min(1, ((audio.channels[c] as Float32Array)[start + i] as number) * gain))
            out.writeInt16LE(Math.round(v * 32767), (i * channels + c) * 2)
        }
    }
    return { frames, pcm16: out }
}

export type ImportResult = { readonly added: number; readonly present: number; readonly gainDb?: number }

/**
 * Uploads the family's recordings the studio does not have yet. Throws, saying how to download them, when the library
 * folder is missing.
 */
export const importFamily = async (studio: Studio, id: FamilyId, dir = samplesDir()): Promise<ImportResult> => {
    const family = MULTISAMPLE_FAMILIES[id]
    const source = "source" in family ? family.source : undefined
    if (source === undefined) {return { added: 0, present: 0 }}
    const library = SAMPLE_LIBRARIES[source.library]
    const folder = join(dir, library.dir, source.folder)
    if (!existsSync(folder)) {
        throw new EditError(`The recordings for "${id}" are not downloaded. Run ${library.fetch} in the VibeMIDI repository `
            + `(${library.en}, ${library.license}, ${library.url}), or set VIBEMIDI_SAMPLES to the folder that holds "${library.dir}".`)
    }
    const files = readdirSync(folder).filter(f => /\.wav$/i.test(f)).sort()
    const listed = await studio.runScript(listSamplesScript(), { timeoutMs: 60_000 }) as { samples: StudioSample[] }
    const have = new Set(listed.samples.map(s => s.name))
    const missing = files.filter(file => !have.has(studioSampleName(source.library, file)))
    if (missing.length === 0) {return { added: 0, present: files.length }}
    // one gain for the whole folder, from its loudest recording
    let loudest = Number.NEGATIVE_INFINITY
    for (const file of files) {loudest = Math.max(loudest, peakDb(mixToMono(parseWav(new Uint8Array(readFileSync(join(folder, file)))))))}
    const gainDb = Number.isFinite(loudest) ? Math.max(0, IMPORT_PEAK_DB - loudest) : 0
    let added = 0, present = files.length - missing.length
    for (const file of missing) {
        const name = studioSampleName(source.library, file)
        const audio = parseWav(new Uint8Array(readFileSync(join(folder, file))))
        const { frames, pcm16 } = encodeWindow(audio, source, gainDb)
        const result = await studio.runScript(addAudioSampleScript({
            name, sampleRate: audio.sampleRate, channels: audio.channels.length, frames, pcm16: pcm16.toString("base64"),
        }), { timeoutMs: 120_000 }) as AddAudioSampleResult
        if (result.added) {added++} else {present++}
    }
    await studio.endTask().catch(() => undefined)
    return { added, present, gainDb: Math.round(gainDb * 10) / 10 }
}

/**
 * How far each downloaded recording of the family is from its note, in cents, by studio sample name: the median of
 * pitch readings over the kept part, skipping the first 0.15 s. Empty when the files are not here.
 */
export const measureCents = (id: FamilyId, dir = samplesDir()): Map<string, number> => {
    const family = MULTISAMPLE_FAMILIES[id]
    const source = "source" in family ? family.source : undefined
    const cents = new Map<string, number>()
    if (source === undefined) {return cents}
    const folder = join(dir, SAMPLE_LIBRARIES[source.library].dir, source.folder)
    if (!existsSync(folder)) {return cents}
    const names = readdirSync(folder).filter(f => /\.wav$/i.test(f)).map(file => ({ file, name: studioSampleName(source.library, file) }))
    const keys = new Map(parseFamily(names.map(n => ({ uuid: n.name, name: n.name, duration: 0 })), family).map(p => [p.name, p.key]))
    for (const { file, name } of names) {
        const key = keys.get(name)
        if (key === undefined) {continue}
        const audio = parseWav(new Uint8Array(readFileSync(join(folder, file))))
        const mono = mixToMono(audio), rate = audio.sampleRate
        const { start, end } = importWindow(mono, rate, source)
        const hz = medianPitch(mono, rate, start + Math.round(0.15 * rate), Math.min(end, start + Math.round(3 * rate)) - Math.round(0.06 * rate), 15)
        if (hz !== null) {cents.set(name, Math.round(100 * (hzToMidi(hz) - key)))}
    }
    return cents
}
