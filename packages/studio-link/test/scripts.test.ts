import { describe, expect, it } from "vitest"
import { automationExperimentScript, probeScript, revampOrderScript, script, type RevampOrderResult } from "../src/scripts.ts"

const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor

describe("revampOrderScript", () => {
    // Fake studio: renders a 55 Hz saw (harmonics up to 9 kHz) and applies an ideal slope of
    // 6 * (order + 1) dB per octave above the cutoff when the low-pass band is enabled.
    const fakeOpenDAW = () => {
        const created: Array<{ lowPass: Record<string, unknown>; opened: boolean }> = []
        const newProject = () => {
            let lowPass: Record<string, unknown> = {}
            const project = {
                bpm: 0,
                duration: 0,
                openInStudio: () => { created.at(-1)!.opened = true },
                addInstrumentUnit: () => ({
                    instrument: { oscillators: [{}, {}] },
                    noteTracks: [{ addRegion: () => ({ addEvent: () => ({}) }) }],
                    addAudioEffect: (_key: string, props: { lowPass: Record<string, unknown> }) => {
                        lowPass = { order: 1, q: 0.7, ...props.lowPass }
                        created.push({ lowPass, opened: false })
                        return { lowPass }
                    },
                }),
                mixdown: async ({ sampleRate }: { sampleRate: number }) => {
                    const frames = new Float32Array(sampleRate * 2)
                    const cutoff = lowPass.frequency as number
                    for (let n = 1; n * 55 < 9000; n++) {
                        const f = n * 55
                        let gain = 0.5 / n
                        if (lowPass.enabled && f > cutoff) {
                            gain *= 10 ** (-(6 * ((lowPass.order as number) + 1)) * Math.log2(f / cutoff) / 20)
                        }
                        const w = 2 * Math.PI * f / sampleRate
                        for (let i = 0; i < frames.length; i++) {frames[i]! += gain * Math.sin(w * i)}
                    }
                    return { sampleRate, numberOfFrames: frames.length, numberOfChannels: 1, frames: [frames] }
                },
            }
            return project
        }
        return { api: { newProject }, created }
    }

    it("recovers the slope for every order and never opens anything in the studio", async () => {
        const { api, created } = fakeOpenDAW()
        const run = new AsyncFunction("openDAW", "PPQN", "ClassicWaveform", revampOrderScript().code)
        const result: RevampOrderResult = await run(api, { Bar: 3840 }, { saw: 2 })
        expect(result.probes).toEqual([275, 495, 990, 1980, 4015, 7975])
        expect(result.runs.map(r => r.order)).toEqual([null, 0, 1, 2, 3])
        expect(result.runs[0]?.band.enabled).toBe(false)
        const reference = result.runs[0]!.levels
        for (const r of result.runs.slice(1)) {
            const slope = 6 * (r.order! + 1)
            // 1980 Hz -> 7975 Hz is log2(7975/1980) octaves above the 990 Hz probe region
            const measured = (r.levels[5]! - reference[5]!) - (r.levels[3]! - reference[3]!)
            expect(measured).toBeCloseTo(-slope * Math.log2(7975 / 1980), 0)
        }
        expect(created.every(c => !c.opened)).toBe(true)
    })
})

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

describe("automationExperimentScript", () => {
    it("runs every scenario on a throwaway project without opening it", async () => {
        const lanes: string[] = []
        let opened = false
        const unit = () => ({
            instrument: { oscillators: [{}, {}] },
            noteTracks: [{ addRegion: () => ({ addEvent: () => ({}) }) }],
            addAudioEffect: () => ({}),
            addValueTrack: (_eq: unknown, path: string) => {
                lanes.push(path)
                return { addRegion: () => ({ addEvents: () => [] }) }
            },
        })
        const api = {
            newProject: () => ({
                addInstrumentUnit: unit,
                openInStudio: () => { opened = true },
                mixdown: async ({ sampleRate }: { sampleRate: number }) =>
                    ({ frames: [new Float32Array(sampleRate * 8)], sampleRate }),
            }),
        }
        const run = new AsyncFunction("openDAW", "PPQN", "ClassicWaveform", automationExperimentScript().code)
        const result = await run(api, { Bar: 3840 }, { saw: 2 })
        expect(result.scenarios).toHaveLength(7)
        expect(result.scenarios[0].bars).toHaveLength(4)
        expect(lanes).toEqual(["lowPass.frequency", "lowPass.frequency", "lowPass.enabled", "enabled"])
        expect(opened).toBe(false)
    })
})

describe("script composition", () => {
    it("splices a template-built script as code", () => {
        const helper = script`const double = x => x * 2`
        expect(new Function(script`${helper}\nreturn double(${21})`.code)()).toBe(42)
    })

    it("treats a look-alike object as data", () => {
        const fake = { code: "throw new Error('pwned')" }
        expect(new Function(script`return ${fake}`.code)()).toEqual(fake)
    })
})
