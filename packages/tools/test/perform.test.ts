import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio } from "@vibemidi/studio-link/testing"
import { afterEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { encodeWav16, performStrings } from "@vibemidi/music-core"
import { addTrack, perform, revertEdit, writeNotes } from "../src/index.ts"

let server: StudioServer, fake: FakeStudio, studio: Studio, project: FakeProject

const connect = async () => {
    project = new FakeProject({ duration: 8 * 3840 })
    project.addUnit("Violin").hasNoteTrack = true
    server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
    await server.start()
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
    await ready
    studio = new Studio(server)
}

afterEach(async () => {
    fake?.socket.terminate()
    await server?.stop()
})

const LINE: [number, number, number][] = [[0, 1, 62], [1, 1, 64], [2, 1, 65], [3, 1, 69], [4, 1, 67], [5, 1, 65], [6, 4, 64]]

describe("perform", () => {
    it("shapes the line, draws swells on the volume, and reverts both", async () => {
        await connect()
        const written = await writeNotes(studio, {
            track: "Violin", fromBar: 1, toBar: 3, mode: "add",
            notes: LINE.map(([beat, beats, pitch]) => ({ bar: Math.floor(beat / 4) + 1, beat: (beat % 4) + 1, pitch, beats, velocity: 0.6 })),
        })
        expect(written.written).toBe(7)
        const violin = () => project.data.units.find(u => u.label === "Violin")!
        const before = JSON.stringify(violin().noteRegions.map(r => r.notes.map(n => [n.position, n.duration, n.pitch, n.velocity])))
        const result = await perform(studio, { track: "Violin", fromBar: 1, toBar: 3 })
        expect(result.phrases).toBe(1)
        expect(result.swells).toBe(1)
        expect(result.joined).toBe(6)
        expect(result.swellsSkipped).toBeUndefined()
        expect(violin().noteRegions.flatMap(r => r.notes).some(n => n.velocity !== 0.6)).toBe(true)
        expect(violin().valueTracks.length).toBe(1)
        await revertEdit(studio, result.edit)
        expect(JSON.stringify(violin().noteRegions.map(r => r.notes.map(n => [n.position, n.duration, n.pitch, n.velocity])))).toBe(before)
        expect(violin().valueTracks.every(t => (t as unknown as { regions: unknown[] }).regions.length === 0)).toBe(true)
    })

    it("moves the short notes of a recorded violin to a spiccato track, and brings them back on revert", async () => {
        await connect()
        const dir = mkdtempSync(join(tmpdir(), "vibemidi-perform-"))
        const tone = encodeWav16([Float32Array.from({ length: 8000 * 9 }, (_, i) => 0.3 * Math.sin(i / 3))], 8000)
        for (const [folder, names] of [
            ["Strings/Solo Violin/Arco Vib", ["LLVln_ArcoVib_A4_p", "LLVln_ArcoVib_A4_f"]],
            ["Strings/Solo Violin/spic", ["LLVln_spic_A3_v1_rr1", "LLVln_spic_A3_v2_rr1"]],
        ] as const) {
            mkdirSync(join(dir, "vsco2ce", folder), { recursive: true })
            for (const name of names) {writeFileSync(join(dir, "vsco2ce", folder, `${name}.wav`), tone)}
        }
        process.env.VIBEMIDI_SAMPLES = dir
        try {
            await addTrack(studio, { name: "Solo", instrument: "violin" })
            // four sixteenths (0.125 s at 120 bpm), then two bowed half notes, in a bar where the timing variation
            // moves the downbeat earlier (the moved note must still start inside the bar)
            const line = [[1, 0.25, 69], [1.25, 0.25, 71], [1.5, 0.25, 72], [1.75, 0.25, 74], [2, 2, 76], [4, 1, 74]] as const
            const early = (b: number) => {
                const notes = line.map(([beat, beats, pitch], i) => ({ id: `${i}`, start: (b - 1) * 3840 + (beat - 1) * 960, duration: beats * 960, pitch, velocity: 0.6 }))
                return (performStrings(notes, { meter: [4, 4], bpm: 120, amount: 0.6 }).notes.find(x => x.id === "0")?.start ?? 0) < (b - 1) * 3840
            }
            const bar = [1, 2, 3, 4, 5, 6, 7, 8].find(early) ?? 1
            await writeNotes(studio, { track: "Solo", fromBar: bar, toBar: bar, mode: "add", notes: line.map(([beat, beats, pitch]) => ({ bar, beat, pitch, beats, velocity: 0.6 })) })
            const notesOf = (label: string) => project.data.units.find(u => u.label === label)?.noteRegions.flatMap(r => r.notes).map(x => x.pitch).sort() ?? null
            const result = await perform(studio, { track: "Solo", fromBar: bar, toBar: bar })
            expect(result.spiccato).toEqual({ track: "Solo 튕기기", notes: 4, created: true })
            expect(notesOf("Solo")).toEqual([74, 76])
            expect(notesOf("Solo 튕기기")).toEqual([69, 71, 72, 74])
            // a note nudged earlier by the timing variation still starts inside the bars (the first one is on the downbeat)
            const region = project.data.units.find(u => u.label === "Solo 튕기기")?.noteRegions[0]
            expect(bar).toBeGreaterThan(0)
            expect(region?.notes.every(x => region.position + x.position >= (bar - 1) * 3840 && region.position + x.position < bar * 3840)).toBe(true)
            // a second run in other bars would reuse the track; spiccato false keeps every note
            await revertEdit(studio, result.edit)
            expect(notesOf("Solo")).toEqual([69, 71, 72, 74, 74, 76])
            expect(notesOf("Solo 튕기기")).toBeNull()
            const kept = await perform(studio, { track: "Solo", fromBar: bar, toBar: bar, spiccato: false })
            expect(kept.spiccato).toBeUndefined()
            expect(notesOf("Solo")).toEqual([69, 71, 72, 74, 74, 76])
        } finally {
            delete process.env.VIBEMIDI_SAMPLES
        }
    })
})
