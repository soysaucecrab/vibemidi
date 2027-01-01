import { describe, expect, it } from "vitest"
import { encodeWav16, hzToMidi, importWindow, medianPitch, mixToMono, onsetFrame, parseWav, WavError, yinPitch } from "../src/index.ts"

const tone = (hz: number, seconds: number, rate: number, level = (_t: number) => 0.5) =>
    Float32Array.from({ length: Math.round(seconds * rate) }, (_, i) => level(i / rate) * (Math.sin(2 * Math.PI * hz * i / rate) + 0.4 * Math.sin(4 * Math.PI * hz * i / rate)))

describe("recorded audio", () => {
    it("reads 16-bit stereo WAV", () => {
        const left = Float32Array.from([0, 0.5, -0.5, 0.25]), right = Float32Array.from([0.1, 0, 0, -1])
        const audio = parseWav(encodeWav16([left, right], 44100))
        expect(audio.sampleRate).toBe(44100)
        expect(audio.channels.length).toBe(2)
        expect([...(audio.channels[0] as Float32Array)].map(v => +v.toFixed(3))).toEqual([0, 0.5, -0.5, 0.25])
        expect(mixToMono(audio)[3]).toBeCloseTo(-0.375, 3)
        expect(() => parseWav(new Uint8Array(20))).toThrow(WavError)
    })

    it("finds the pitch of a tone with a strong second harmonic", () => {
        const rate = 44100
        for (const hz of [196, 440, 1318.5]) {
            expect(hzToMidi(yinPitch(tone(hz, 0.5, rate), rate, 1000) ?? 0)).toBeCloseTo(hzToMidi(hz), 1)
        }
        expect(medianPitch(tone(220, 1, rate), rate, 0, rate / 2)).toBeCloseTo(220, 0)
        expect(yinPitch(new Float32Array(rate), rate, 0)).toBeNull()
    })

    it("finds where a note starts, and cuts the slow start of a soft bowed note", () => {
        const rate = 8000
        const x = new Float32Array(rate * 3)
        x.set(tone(440, 2, rate), rate)
        expect(onsetFrame(x, rate) / rate).toBeCloseTo(1, 2)
        // a swell: 40 dB up over 1.5 s, then steady
        const swell = tone(440, 5, rate, t => 0.5 * 10 ** (-2 * Math.max(0, 1.5 - t) / 1.5))
        const cut = importWindow(swell, rate, { startWithinDb: 9, maxSeconds: 3 })
        expect(cut.start / rate).toBeGreaterThan(1.1)
        expect(cut.start / rate).toBeLessThan(1.3)
        expect((cut.end - cut.start) / rate).toBeCloseTo(3, 3)
        expect(importWindow(swell, rate, { startWithinDb: null, maxSeconds: 10 })).toEqual({ start: 0, end: swell.length })
    })
})
