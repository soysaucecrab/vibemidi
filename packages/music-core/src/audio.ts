// Recorded audio, read without dependencies: WAV files (PCM 16/24-bit, float 32), pitch (YIN), onset, level.

export type Audio = { readonly sampleRate: number; readonly channels: Float32Array[] }

export class WavError extends Error {}

/** Reads a RIFF/WAVE file: PCM 16 or 24 bit, or IEEE float 32 bit, any channel count. */
export const parseWav = (bytes: Uint8Array): Audio => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const tag = (at: number) => String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0)
    if (bytes.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {throw new WavError("Not a WAV file.")}
    let format = 0, channelCount = 0, sampleRate = 0, bits = 0
    let data: { offset: number; length: number } | null = null
    for (let at = 12; at + 8 <= bytes.length;) {
        const id = tag(at), size = view.getUint32(at + 4, true)
        if (id === "fmt ") {
            format = view.getUint16(at + 8, true)
            channelCount = view.getUint16(at + 10, true)
            sampleRate = view.getUint32(at + 12, true)
            bits = view.getUint16(at + 22, true)
            // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID
            if (format === 0xfffe && size >= 26) {format = view.getUint16(at + 32, true)}
        } else if (id === "data") {
            data = { offset: at + 8, length: Math.min(size, bytes.length - at - 8) }
        }
        at += 8 + size + (size & 1)
    }
    if (data === null || channelCount === 0 || sampleRate === 0) {throw new WavError("The WAV file has no format or no data.")}
    const pcm = format === 1 && (bits === 16 || bits === 24), float = format === 3 && bits === 32
    if (!pcm && !float) {throw new WavError(`Unsupported WAV encoding (format ${format}, ${bits} bit).`)}
    const stride = (bits / 8) * channelCount
    const frames = Math.floor(data.length / stride)
    const channels = Array.from({ length: channelCount }, () => new Float32Array(frames))
    for (let i = 0; i < frames; i++) {
        for (let c = 0; c < channelCount; c++) {
            const at = data.offset + i * stride + c * (bits / 8)
            const value = float ? view.getFloat32(at, true)
                : bits === 16 ? view.getInt16(at, true) / 32768
                    : (((bytes[at + 2] ?? 0) << 24 | (bytes[at + 1] ?? 0) << 16 | (bytes[at] ?? 0) << 8) >> 8) / 8388608
            ;(channels[c] as Float32Array)[i] = value
        }
    }
    return { sampleRate, channels }
}

/** A WAV file of 16-bit PCM from channels of floats in -1..1 */
export const encodeWav16 = (channels: Float32Array[], sampleRate: number): Uint8Array => {
    const frames = channels[0]?.length ?? 0, n = channels.length
    const buffer = new ArrayBuffer(44 + frames * n * 2), view = new DataView(buffer)
    const put = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)))
    put(0, "RIFF"); view.setUint32(4, 36 + frames * n * 2, true); put(8, "WAVE")
    put(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, n, true)
    view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * n * 2, true); view.setUint16(32, n * 2, true); view.setUint16(34, 16, true)
    put(36, "data"); view.setUint32(40, frames * n * 2, true)
    for (let i = 0; i < frames; i++) {for (let c = 0; c < n; c++) {view.setInt16(44 + (i * n + c) * 2, Math.round(Math.max(-1, Math.min(1, channels[c]?.[i] ?? 0)) * 32767), true)}}
    return new Uint8Array(buffer)
}

export const frameCount = (audio: Audio): number => audio.channels[0]?.length ?? 0

export const mixToMono = (audio: Audio): Float32Array => {
    const n = frameCount(audio), out = new Float32Array(n)
    for (const channel of audio.channels) {for (let i = 0; i < n; i++) {out[i] = (out[i] as number) + (channel[i] as number) / audio.channels.length}}
    return out
}

const toDb = (x: number): number => x > 0 ? 20 * Math.log10(x) : Number.NEGATIVE_INFINITY

/** Peak of the signal in dBFS */
export const peakDb = (x: Float32Array): number => {
    let peak = 0
    for (const v of x) {peak = Math.max(peak, Math.abs(v))}
    return toDb(peak)
}

/** RMS in dBFS over [from, to) frames */
export const rmsDb = (x: Float32Array, from = 0, to = x.length): number => {
    let sum = 0
    const a = Math.max(0, Math.floor(from)), b = Math.min(x.length, Math.floor(to))
    for (let i = a; i < b; i++) {sum += (x[i] as number) ** 2}
    return b > a ? toDb(Math.sqrt(sum / (b - a))) : Number.NEGATIVE_INFINITY
}

/** First frame where a 5 ms window rises within `belowPeakDb` of the peak: where the note starts */
export const onsetFrame = (x: Float32Array, sampleRate: number, belowPeakDb = 40): number => {
    const threshold = 10 ** ((peakDb(x) - belowPeakDb) / 20)
    const window = Math.max(1, Math.round(0.005 * sampleRate))
    for (let i = 0; i + window <= x.length; i += window) {
        let peak = 0
        for (let j = i; j < i + window; j++) {peak = Math.max(peak, Math.abs(x[j] as number))}
        if (peak >= threshold) {return i}
    }
    return 0
}

/**
 * Fundamental frequency by YIN (de Cheveigné and Kawahara 2002) over `seconds` from frame `start`: the first dip of the
 * cumulative mean normalised difference under 0.15, refined by parabolic interpolation. Null when nothing is periodic.
 */
export const yinPitch = (x: Float32Array, sampleRate: number, start: number, seconds = 0.05, minHz = 50, maxHz = 2500): number | null => {
    const width = Math.round(seconds * sampleRate)
    const minLag = Math.max(2, Math.floor(sampleRate / maxHz)), maxLag = Math.ceil(sampleRate / minHz)
    if (start + width + maxLag + 2 > x.length) {return null}
    const cmnd = new Float64Array(maxLag + 2)
    let running = 0
    cmnd[0] = 1
    for (let lag = 1; lag <= maxLag + 1; lag++) {
        let sum = 0
        for (let i = start; i < start + width; i++) {const d = (x[i] as number) - (x[i + lag] as number); sum += d * d}
        running += sum
        cmnd[lag] = running > 0 ? (sum * lag) / running : 1
    }
    let lag = -1
    for (let t = minLag; t <= maxLag; t++) {
        if ((cmnd[t] as number) < 0.15) {
            while (t + 1 <= maxLag && (cmnd[t + 1] as number) < (cmnd[t] as number)) {t++}
            lag = t
            break
        }
    }
    if (lag < 0) {return null}
    const a = cmnd[lag - 1] as number, b = cmnd[lag] as number, c = cmnd[lag + 1] as number
    const bend = a - 2 * b + c
    return sampleRate / (lag + (bend === 0 ? 0 : (0.5 * (a - c)) / bend))
}

/** Median of several YIN estimates spread over [from, to) frames, for a steadier reading of a sung or bowed note */
export const medianPitch = (x: Float32Array, sampleRate: number, from: number, to: number, count = 9): number | null => {
    const found: number[] = []
    for (let k = 0; k < count; k++) {
        const hz = yinPitch(x, sampleRate, Math.round(from + ((to - from) * k) / count))
        if (hz !== null) {found.push(hz)}
    }
    found.sort((p, q) => p - q)
    return found.length === 0 ? null : (found[Math.floor(found.length / 2)] as number)
}

export const hzToMidi = (hz: number): number => 69 + 12 * Math.log2(hz / 440)
