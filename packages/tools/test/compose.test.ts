import type { Blueprint } from "@vibemidi/music-core"
import { Studio, StudioServer } from "@vibemidi/studio-link"
import { FakeProject, FakeStudio } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { checkBlueprint, composeSection, revertEdit } from "../src/index.ts"

const BAR = 3840
let server: StudioServer
let fake: FakeStudio
let studio: Studio
let project: FakeProject

const ORGAN: Blueprint = {
    title: "Test Organ", key: "C minor", meter: [4, 4], bpm: 72, ensemble: "organ",
    sections: [
        { name: "Hymn", bars: 4, texture: "chorale", dynamic: 0.5, chords: ["Cm", "Fm", "G7", "Cm"] },
        { name: "Toccata", bars: 2, texture: "toccata", dynamic: 1, chords: ["Ab", "G7"] },
        { name: "End", bars: 2, texture: "chorale", dynamic: 1, chords: ["Fm", "G7", "Cm", "Cm"] },
    ],
}

beforeEach(async () => {
    server = new StudioServer({ port: 0, callTimeoutMs: 5000 })
    await server.start()
    project = new FakeProject({ bpm: 120, duration: 4 * BAR })
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, { project })
    await ready
    studio = new Studio(server)
})

afterEach(async () => {
    fake.socket.terminate()
    await server.stop()
})

const organUnits = () => project.data.units.filter(u => u.label.startsWith("Organ"))

describe("composeSection", () => {
    it("writes a section into an empty project with instruments, tempo, a marker and dynamics", async () => {
        const result = await composeSection(studio, { blueprint: ORGAN, section: 1 })
        expect(result.written).toBe(true)
        expect(result.section).toMatchObject({ name: "Hymn", fromBar: 1, toBar: 4, passed: true, errors: 0 })
        expect(result.created).toEqual(["Organ Manual I", "Organ Manual II", "Organ Pedal"])
        expect(result.notes).toEqual({ "Organ Manual I": 8, "Organ Manual II": 4, "Organ Pedal": 4 })
        expect(project.data).toMatchObject({ bpm: 72, timeSignature: { numerator: 4, denominator: 4 } })
        expect(project.data.markers).toMatchObject([{ position: 0, label: "Hymn" }])
        const manual = organUnits()[0]!
        expect(manual.instrument).toMatchObject({ key: "Vaporisateur", oscillators: [{ waveform: 1, octave: 0 }, { waveform: 3, octave: 1 }] })
        expect(manual.effects.map(e => e.label)).toEqual(["VibeMIDI Hall"])
        expect(manual.noteRegions).toMatchObject([{ position: 0, duration: 4 * BAR, label: "VibeMIDI: Test Organ – Hymn" }])
        expect(manual.valueTracks[0]!.regions[0]!.events).toHaveLength(2)
        expect(project.applied).toBe(1)
        expect(fake.finishedTasks.at(-1)).toBe("VibeMIDI: compose Hymn")
    })

    it("continues section by section, replaces a section composed again, and reverts in any order", async () => {
        const first = await composeSection(studio, { blueprint: ORGAN, section: 1 })
        const second = await composeSection(studio, { blueprint: ORGAN, section: 2 })
        expect(second.section).toMatchObject({ fromBar: 5, toBar: 6 })
        expect(second.created).toEqual([])
        expect(organUnits()[0]!.noteRegions.map(r => r.position)).toEqual([0, 4 * BAR])
        // composing section 2 again replaces its regions instead of refusing
        const again = await composeSection(studio, { blueprint: { ...ORGAN, sections: ORGAN.sections.map((s, i) => i === 1 ? { ...s, dynamic: 0.3 } : s) }, section: 2 })
        expect(organUnits()[0]!.noteRegions).toHaveLength(2)
        await revertEdit(studio, again.edit!)
        expect(organUnits()[0]!.noteRegions).toHaveLength(2)
        await revertEdit(studio, second.edit!)
        expect(organUnits()[0]!.noteRegions).toHaveLength(1)
        await revertEdit(studio, first.edit!)
        expect(organUnits()).toEqual([])
        expect(project.data.bpm).toBe(120)
        expect(project.data.markers).toEqual([])
    })

    it("refuses to write over someone else's notes and keeps the project's tempo", async () => {
        const unit = project.addUnit("Organ Pedal")
        project.addNoteRegion(unit, 0, BAR, [{ position: 0, duration: 960, pitch: 36 }])
        await expect(composeSection(studio, { blueprint: ORGAN, section: 1 })).rejects.toThrow('Bars 1-4 of "Organ Pedal" already have notes')
        expect(project.applied).toBe(0)
        const later = await composeSection(studio, { blueprint: ORGAN, section: 1, startBar: 3 })
        expect(later.section).toMatchObject({ fromBar: 3, toBar: 6 })
        expect(later.remarks).toEqual(["The project keeps its own tempo of 120 BPM (the blueprint asked for 72)."])
    })

    it("does not write a section that fails its checks, and checks whole blueprints", async () => {
        const clash: Blueprint = { ...ORGAN, key: "C major", sections: [{ name: "A", bars: 1, texture: "melody", dynamic: 0.5, chords: ["C"], theme: [{ pitch: "F5", beats: 4 }] }] }
        const result = await composeSection(studio, { blueprint: clash, section: 1 })
        expect(result.written).toBe(false)
        expect(result.section.errors).toBeGreaterThan(0)
        expect(project.applied).toBe(0)
        const all = checkBlueprint(ORGAN)
        expect(all.sections.map(s => [s.name, s.fromBar, s.passed])).toEqual([["Hymn", 1, true], ["Toccata", 5, true], ["End", 7, true]])
        await expect(composeSection(studio, { blueprint: { ...ORGAN, key: "X" }, section: 1 })).rejects.toThrow("Cannot read key")
    })

    it("loops a looping piece in openDAW and gives the loop back on revert", async () => {
        const loop: Blueprint = { ...ORGAN, key: "A minor", ensemble: "piano", loop: true,
            sections: [{ name: "Loop", bars: 4, texture: "arpeggio", dynamic: 0.5, chords: ["Am", "F", "C", "E7"] }] }
        const result = await composeSection(studio, { blueprint: loop, section: 1 })
        expect(result.remarks).toContain("openDAW now loops bars 1-4.")
        expect(project.data.loop).toEqual({ enabled: true, from: 0, to: 4 * BAR })
        await revertEdit(studio, result.edit!)
        expect(project.data.loop).toEqual({ enabled: false, from: 0, to: 4 * BAR })
    })

    it("notices when openDAW silently drops the section", async () => {
        project.beforeOpen = () => project.userEdit(data => {data.name = "changed"})
        await expect(composeSection(studio, { blueprint: ORGAN, section: 1 })).rejects.toThrow("did not take the notes")
    })
})
