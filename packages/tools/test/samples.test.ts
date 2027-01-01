import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { encodeWav16 } from "@vibemidi/music-core"
import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio } from "@vibemidi/studio-link/testing"
import { addTrack, encodeWindow, importFamily, revertEdit } from "../src/index.ts"

const RATE = 8000
const note = (hz: number, seconds: number) => {
    const x = Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => 0.3 * Math.sin(2 * Math.PI * hz * i / RATE))
    return encodeWav16([x, x], RATE)
}

describe("downloaded recordings", () => {
    let server: StudioServer, fake: FakeStudio, studio: Studio, project: FakeProject, dir: string
    beforeEach(async () => {
        project = new FakeProject({ duration: 8 * 3840 })
        server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
        await server.start()
        const ready = server.waitForStudio({ timeoutMs: 2000 })
        fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
        await ready
        studio = new Studio(server)
        dir = mkdtempSync(join(tmpdir(), "vibemidi-samples-"))
    })
    afterEach(async () => {
        fake.socket.terminate()
        await server.stop()
    })

    const putViolin = () => {
        const folder = join(dir, "vsco2ce", "Strings/Solo Violin/Arco Vib")
        mkdirSync(folder, { recursive: true })
        for (const [name, hz] of [["LLVln_ArcoVib_A3_p", 220], ["LLVln_ArcoVib_A3_f", 220], ["LLVln_ArcoVib_E4_f", 329.63 * 2 ** (20 / 1200)]] as const) {
            writeFileSync(join(folder, `${name}.wav`), note(hz, 10))
        }
    }

    it("keeps at most the family's length, faded at the end", () => {
        const x = Float32Array.from({ length: RATE * 4 }, () => 0.5)
        const { frames, pcm16 } = encodeWindow({ sampleRate: RATE, channels: [x] }, { startWithinDb: null, maxSeconds: 2 })
        expect(frames).toBe(RATE * 2)
        expect(pcm16.readInt16LE(0)).toBe(Math.round(0.5 * 32767))
        expect(Math.abs(pcm16.readInt16LE((frames - 1) * 2))).toBeLessThan(500)
    })

    it("says how to download a library that is missing", async () => {
        await expect(importFamily(studio, "violin", dir)).rejects.toThrow("fetch-vsco-violin.sh")
    })

    it("uploads each recording once, then builds a looping violin from them", async () => {
        putViolin()
        // the loudest recording (0.3 peak, -10.5 dBFS) is raised to -1 dBFS
        expect(await importFamily(studio, "violin", dir)).toEqual({ added: 3, present: 0, gainDb: 9.5 })
        expect(project.samples.map(s => s.name)).toEqual(["VSCO2CE_v2_LLVln_ArcoVib_A3_f", "VSCO2CE_v2_LLVln_ArcoVib_A3_p", "VSCO2CE_v2_LLVln_ArcoVib_E4_f"])
        const uploaded = [...project.addedAudio.values()][0]
        expect(uploaded?.numberOfChannels).toBe(2)
        expect(uploaded?.numberOfFrames).toBe(8 * RATE)
        expect(Math.max(...(uploaded?.frames[0] ?? []))).toBeCloseTo(10 ** (-1 / 20), 2)
        expect(await importFamily(studio, "violin", dir)).toEqual({ added: 0, present: 3 })

        process.env.VIBEMIDI_SAMPLES = dir
        try {
            const result = await addTrack(studio, { name: "Violin", instrument: "violin" })
            const unit = project.data.units.find(u => u.label === "Violin")
            const zones = (unit?.instrument as unknown as { zones: Record<string, unknown>[] }).zones
            // the E4 recording is 20 cents sharp: its zone is tuned down
            expect(zones.map(z => [z.rootKey, z.velocityLow, z.velocityHigh, z.loopMode, z.loopStart, z.loopEnd, z.tune === undefined ? 0 : Math.round(Number(z.tune) / 5) * 5])).toEqual([
                [57, 1, 63, 1, 2 * RATE, 7.5 * RATE, 0],
                [57, 64, 127, 1, 2 * RATE, 7.5 * RATE, 0],
                [64, 64, 127, 1, 2 * RATE, 7.5 * RATE, -20],
            ])
            await revertEdit(studio, result.edit)
            expect(project.data.units.some(u => u.label === "Violin")).toBe(false)
        } finally {
            delete process.env.VIBEMIDI_SAMPLES
        }
    })
})
