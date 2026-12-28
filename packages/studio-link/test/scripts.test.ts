import { describe, expect, it } from "vitest"
import { probeScript, script } from "../src/scripts.ts"

describe("script template", () => {
    it("puts values in as JSON literals", () => {
        const label = "Lead\"); openDAW.deleteEverything(); (\""
        const { code } = script`const unit = project.findAudioUnit(${label})`
        expect(code).toBe(`const unit = project.findAudioUnit(${JSON.stringify(label)})`)
        expect(new Function("project", code.replace("const unit = ", "return "))({ findAudioUnit: (x: string) => x }))
            .toBe(label)
    })

    it("keeps newlines, backticks and template markers inside the literal", () => {
        const value = "a\nb`${c}`</script>"
        const { code } = script`return ${value}`
        expect(new Function(code)()).toBe(value)
    })

    it("encodes numbers, arrays and objects", () => {
        const { code } = script`return [${3840}, ${[1, 2]}, ${{ value: 0.5 }}, ${null}]`
        expect(new Function(code)()).toEqual([3840, [1, 2], { value: 0.5 }, null])
    })

    it.each([
        ["undefined", undefined],
        ["a function", () => 1],
        ["NaN", Number.NaN],
        ["Infinity", Number.POSITIVE_INFINITY],
    ])("refuses %s", (_label, value) => {
        expect(() => script`return ${value}`).toThrow(TypeError)
    })
})

describe("probeScript", () => {
    it("reads the project without applying anything", async () => {
        const { code } = probeScript()
        expect(code).not.toContain("openInStudio")
        const project = {
            name: "Song",
            bpm: 120,
            timeSignature: { numerator: 4, denominator: 4 },
            duration: 3840 * 8,
            audioUnits: [{ uuid: "u1", kind: "instrument", label: "Lead", noteTracks: [{}], audioTracks: [] }],
        }
        const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
        const run = new AsyncFunction("openDAW", code)
        expect(await run({ getProject: async () => project })).toEqual({
            name: "Song",
            bpm: 120,
            timeSignature: { numerator: 4, denominator: 4 },
            duration: 30720,
            units: [{ uuid: "u1", kind: "instrument", label: "Lead", noteTracks: 1, audioTracks: 0 }],
        })
    })
})
