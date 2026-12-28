// Standard MIDI File reader (format 0 and 1). Just what analysis and evaluation need: notes, markers, track names,
// key, time signature and tempo events. Positions stay in the file's ticks; `ppq` converts them.

export type MidiNote = {
    readonly track: number
    readonly channel: number
    readonly pitch: number
    readonly velocity: number
    readonly start: number
    readonly duration: number
}

export type MidiMeta<T> = { readonly track: number; readonly tick: number } & T

export type MidiFile = {
    readonly format: number
    /** Ticks per quarter note */
    readonly ppq: number
    readonly trackNames: readonly string[]
    readonly notes: readonly MidiNote[]
    readonly markers: readonly MidiMeta<{ readonly text: string }>[]
    /** sharps: -7..7 (negative = flats), minor: true for a minor key */
    readonly keySignatures: readonly MidiMeta<{ readonly sharps: number; readonly minor: boolean }>[]
    readonly timeSignatures: readonly MidiMeta<{ readonly numerator: number; readonly denominator: number }>[]
    readonly tempos: readonly MidiMeta<{ readonly microsecondsPerQuarter: number }>[]
}

export class MidiError extends Error {
    override name = "MidiError"
}

class Reader {
    readonly #bytes: Uint8Array
    position: number

    constructor(bytes: Uint8Array, position = 0) {
        this.#bytes = bytes
        this.position = position
    }

    get length(): number {
        return this.#bytes.length
    }

    byte(): number {
        if (this.position >= this.#bytes.length) {throw new MidiError("Unexpected end of file")}
        return this.#bytes[this.position++] as number
    }

    uint(count: number): number {
        let value = 0
        for (let i = 0; i < count; i++) {value = value * 256 + this.byte()}
        return value
    }

    /** Variable-length quantity */
    vlq(): number {
        let value = 0
        for (let i = 0; i < 4; i++) {
            const b = this.byte()
            value = value * 128 + (b & 0x7f)
            if ((b & 0x80) === 0) {return value}
        }
        throw new MidiError("Variable-length number longer than 4 bytes")
    }

    ascii(count: number): string {
        return new TextDecoder("latin1").decode(this.slice(count))
    }

    text(count: number): string {
        return new TextDecoder("utf-8").decode(this.slice(count))
    }

    slice(count: number): Uint8Array {
        if (this.position + count > this.#bytes.length) {throw new MidiError("Unexpected end of file")}
        const out = this.#bytes.subarray(this.position, this.position + count)
        this.position += count
        return out
    }
}

export const parseMidi = (bytes: Uint8Array): MidiFile => {
    const reader = new Reader(bytes)
    if (reader.ascii(4) !== "MThd") {throw new MidiError("Not a MIDI file (no MThd header)")}
    const headerLength = reader.uint(4)
    const format = reader.uint(2)
    const trackCount = reader.uint(2)
    const division = reader.uint(2)
    reader.position += headerLength - 6
    if ((division & 0x8000) !== 0) {throw new MidiError("SMPTE time division is not supported")}
    const ppq = division
    const trackNames: string[] = []
    const notes: MidiNote[] = []
    const markers: MidiMeta<{ text: string }>[] = []
    const keySignatures: MidiMeta<{ sharps: number; minor: boolean }>[] = []
    const timeSignatures: MidiMeta<{ numerator: number; denominator: number }>[] = []
    const tempos: MidiMeta<{ microsecondsPerQuarter: number }>[] = []

    for (let track = 0; track < trackCount && reader.position < reader.length; track++) {
        if (reader.ascii(4) !== "MTrk") {throw new MidiError(`Track ${track} has no MTrk header`)}
        const length = reader.uint(4)
        const end = reader.position + length
        let tick = 0
        let status = 0
        const open = new Map<number, { start: number; velocity: number }[]>()
        trackNames[track] = ""
        const noteOff = (channel: number, pitch: number) => {
            const key = channel * 128 + pitch
            const started = open.get(key)?.shift()
            if (started !== undefined) {
                notes.push({ track, channel, pitch, velocity: started.velocity, start: started.start, duration: Math.max(0, tick - started.start) })
            }
        }
        while (reader.position < end) {
            tick += reader.vlq()
            let first = reader.byte()
            if (first < 0x80) {
                if (status === 0) {throw new MidiError("Running status without a previous status byte")}
                reader.position--
                first = status
            }
            if (first === 0xff) {
                const type = reader.byte()
                const length = reader.vlq()
                const data = new Reader(reader.slice(length))
                if (type === 0x03 && trackNames[track] === "") {trackNames[track] = data.text(length)}
                else if (type === 0x06) {markers.push({ track, tick, text: data.text(length) })}
                else if (type === 0x51 && length === 3) {tempos.push({ track, tick, microsecondsPerQuarter: data.uint(3) })}
                else if (type === 0x58 && length >= 2) {timeSignatures.push({ track, tick, numerator: data.byte(), denominator: 2 ** data.byte() })}
                else if (type === 0x59 && length === 2) {
                    const raw = data.byte()
                    keySignatures.push({ track, tick, sharps: raw > 127 ? raw - 256 : raw, minor: data.byte() === 1 })
                }
                status = 0
                continue
            }
            if (first === 0xf0 || first === 0xf7) {
                reader.position += reader.vlq()
                status = 0
                continue
            }
            status = first
            const kind = first & 0xf0
            const channel = first & 0x0f
            if (kind === 0x90 || kind === 0x80) {
                const pitch = reader.byte()
                const velocity = reader.byte()
                if (kind === 0x90 && velocity > 0) {
                    const key = channel * 128 + pitch
                    const list = open.get(key) ?? []
                    list.push({ start: tick, velocity })
                    open.set(key, list)
                } else {
                    noteOff(channel, pitch)
                }
            } else if (kind === 0xc0 || kind === 0xd0) {
                reader.position += 1
            } else {
                reader.position += 2
            }
        }
        reader.position = end
    }
    notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch)
    return { format, ppq, trackNames, notes, markers, keySignatures, timeSignatures, tempos }
}

const SHARP_KEYS_MAJOR = ["C", "G", "D", "A", "E", "B", "F#", "C#"]
const FLAT_KEYS_MAJOR = ["C", "F", "Bb", "Eb", "Ab", "Db", "Gb", "Cb"]

/** Tonic pitch class (0 = C) of a key signature. */
export const keySignatureTonic = (sharps: number, minor: boolean): number => {
    const major = ((sharps * 7) % 12 + 12) % 12
    return minor ? (major + 9) % 12 : major
}

export const keySignatureName = (sharps: number, minor: boolean): string => {
    const major = sharps >= 0 ? SHARP_KEYS_MAJOR[sharps] : FLAT_KEYS_MAJOR[-sharps]
    if (major === undefined) {throw new MidiError(`Key signature out of range: ${sharps}`)}
    if (!minor) {return major}
    return PITCH_NAMES_SHARP[keySignatureTonic(sharps, true)] + "m"
}

export const PITCH_NAMES_SHARP: readonly string[] = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
