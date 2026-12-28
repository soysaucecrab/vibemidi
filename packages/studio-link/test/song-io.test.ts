import { describe, expect, it } from "vitest"
import { fitWav, loadSongScript, renderWavScript, type RenderResult, type SongSpec } from "../src/index.ts"

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor

describe("loadSongScript", () => {
    it("replaces the units and markers with one unit and region per track, then opens it", async () => {
        const added: { label: string; events: unknown[] }[] = []
        let opened = false
        const removed: string[] = []
        const project = {
            audioUnits: [{ kind: "instrument", remove: () => removed.push("old unit") }, { kind: "output", remove: () => removed.push("output") }],
            bpm: 0, timeSignature: null as unknown, duration: 0,
            addInstrumentUnit: (_key: string, props: { label: string }) => {
                const record = { label: props.label, events: [] as unknown[] }
                added.push(record)
                return {
                    instrument: { oscillators: [{ waveform: 0 }] },
                    noteTracks: [{ addRegion: () => ({ addEvents: (events: unknown[]) => {record.events = events} }) }],
                }
            },
            markers: [{ remove: () => removed.push("old marker") }] as unknown[],
            addMarker(props: unknown) {this.markers.push(props)},
            openInStudio: () => {opened = true},
        }
        const song: SongSpec = {
            name: "Test", bpm: 100, meter: [4, 4], duration: 3840, markers: [{ position: 0, label: "1절" }],
            tracks: [{ label: "Melody", patch: "lead", notes: [{ start: 0, duration: 960, pitch: 72, velocity: 0.8 }] }, { label: "Empty", patch: "keys", notes: [] }],
        }
        const run = new AsyncFunction("openDAW", loadSongScript(song).code)
        expect(await run({ getProject: async () => project })).toEqual({ name: "Test", tracks: ["Melody", "Empty"] })
        expect(project).toMatchObject({ bpm: 100, timeSignature: { numerator: 4, denominator: 4 }, duration: 3840 })
        expect(added).toEqual([{ label: "Melody", events: [{ position: 0, duration: 960, pitch: 72, velocity: 0.8 }] }, { label: "Empty", events: [] }])
        expect(removed).toEqual(["old unit", "old marker"])
        expect(project.markers.slice(1)).toEqual([{ position: 0, label: "1절" }])
        expect(opened).toBe(true)
    })
})

describe("renderWavScript", () => {
    it("returns a valid 16-bit stereo WAV without opening anything", async () => {
        const left = new Float32Array([0, 0.5, -0.5, 1.5]), right = new Float32Array([0, -1, 1, -2])
        const project = { mixdown: async () => ({ frames: [left, right] }), openInStudio: () => {throw new Error("must not open")} }
        const run = new AsyncFunction("openDAW", renderWavScript().code)
        const result = await run({ getProject: async () => project }) as RenderResult
        expect(result).toMatchObject({ sampleRate: 44100, channels: 2, frames: 4 })
        const bytes = Buffer.from(result.wav, "base64")
        expect(bytes.subarray(0, 4).toString()).toBe("RIFF")
        expect(bytes.subarray(8, 12).toString()).toBe("WAVE")
        expect(bytes.readUInt16LE(22)).toBe(2)
        expect(bytes.readUInt32LE(24)).toBe(44100)
        expect(bytes.readUInt16LE(34)).toBe(16)
        expect(bytes.length).toBe(44 + 4 * 2 * 2)
        // samples: clipped to -1..1
        const padded = Buffer.from(fitWav(bytes, 6 / 44100))
        expect(padded.length).toBe(44 + 6 * 4)
        expect(padded.readUInt32LE(40)).toBe(24)
        expect(padded.readUInt32LE(4)).toBe(36 + 24)
        expect(padded.readInt16LE(44 + 20)).toBe(0)
        expect(Buffer.from(fitWav(bytes, 2 / 44100)).length).toBe(44 + 8)
        expect([bytes.readInt16LE(44 + 4), bytes.readInt16LE(44 + 6), bytes.readInt16LE(44 + 12), bytes.readInt16LE(44 + 14)]).toEqual([16383, -32768, 32767, -32768])
    })
})
