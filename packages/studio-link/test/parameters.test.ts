import { describe, expect, it } from "vitest"
import { creationProps, fromAutomation, mergeProps, NEUTRAL_PROPS, parameterSpec, PARAMETERS, toAutomation } from "../src/index.ts"

describe("parameter mappings", () => {
    it("matches the Revamp frequency mapping measured in M0", () => {
        const spec = parameterSpec("Revamp", "lowPass.frequency")!
        expect(toAutomation(spec.mapping, 700)).toBeCloseTo(Math.log(700 / 20) / Math.log(1000), 9)
        expect(toAutomation(spec.mapping, 20_000)).toBe(1)
        expect(fromAutomation(spec.mapping, toAutomation(spec.mapping, 733))).toBeCloseTo(733, 6)
    })

    it("maps openDAW's default decibel curve: -72 off, -12 centre, 0 top", () => {
        const { mapping } = parameterSpec("Reverb", "wet")!
        expect(toAutomation(mapping, -72)).toBe(0)
        expect(fromAutomation(mapping, 0)).toBe(Number.NEGATIVE_INFINITY)
        expect(toAutomation(mapping, -12)).toBeCloseTo(0.5, 9)
        expect(toAutomation(mapping, 0)).toBe(1)
        expect(fromAutomation(mapping, toAutomation(mapping, -20))).toBeCloseTo(-20, 6)
    })

    it("centres StereoTool volume on 0 dB", () => {
        const { mapping } = parameterSpec("StereoTool", "volume")!
        expect(toAutomation(mapping, 0)).toBeCloseTo(0.5, 9)
        expect(toAutomation(mapping, 12)).toBe(1)
        expect(fromAutomation(mapping, toAutomation(mapping, 6))).toBeCloseTo(6, 6)
    })

    it("round-trips every parameter inside its range and keeps neutrals inside the range", () => {
        for (const [device, parameters] of Object.entries(PARAMETERS)) {
            for (const [path, spec] of Object.entries(parameters)) {
                for (const x of [0.1, 0.37, 0.5, 0.9]) {
                    expect(toAutomation(spec.mapping, fromAutomation(spec.mapping, x)), `${device}.${path}`).toBeCloseTo(x, 9)
                }
                if (spec.neutral !== undefined) {
                    const x = toAutomation(spec.mapping, spec.neutral)
                    expect(x, `${device}.${path} neutral`).toBeGreaterThanOrEqual(0)
                    expect(x, `${device}.${path} neutral`).toBeLessThanOrEqual(1)
                }
            }
        }
    })

    it("is monotonic", () => {
        for (const parameters of Object.values(PARAMETERS)) {
            for (const spec of Object.values(parameters)) {
                let last = -Infinity
                for (let x = 0.01; x < 1; x += 0.05) {
                    const y = fromAutomation(spec.mapping, x)
                    expect(y).toBeGreaterThan(last)
                    last = y
                }
            }
        }
    })
})

describe("neutral creation props", () => {
    it("turns every Revamp band off unless a recipe turns it on", () => {
        const props = creationProps("Revamp", { label: "VibeMIDI Muffle", lowPass: { enabled: true, order: 1 } })
        expect(props).toMatchObject({
            label: "VibeMIDI Muffle",
            highPass: { enabled: false },
            lowShelf: { enabled: false, gain: 0 },
            lowPass: { enabled: true, frequency: 20_000, order: 1 },
        })
    })

    it("rests every neutral parameter at its neutral value", () => {
        for (const [device, parameters] of Object.entries(PARAMETERS)) {
            for (const [path, spec] of Object.entries(parameters)) {
                if (spec.neutral === undefined) {continue}
                const value = path.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown> | undefined)?.[key], NEUTRAL_PROPS[device])
                expect(value, `${device}.${path}`).toBe(spec.neutral)
            }
        }
    })

    it("merges nested objects and keeps arrays whole", () => {
        expect(mergeProps({ a: { b: 1, c: 2 }, d: [1, 2] }, { a: { c: 3 }, d: [9] })).toEqual({ a: { b: 1, c: 3 }, d: [9] })
    })

    it("leaves unknown devices to the recipe", () => {
        expect(creationProps("Mystery", { x: 1 })).toEqual({ x: 1 })
    })
})
