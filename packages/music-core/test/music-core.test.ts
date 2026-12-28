import { describe, expect, it } from "vitest"
import {
    barLength,
    barSpan,
    barStart,
    beats,
    findEntry,
    parseVocab,
    ppqnToSeconds,
    resolveAmount,
    segments,
    simplify,
    splice,
    sweepCutoff,
    valueAt,
    VOCAB,
    type Curve,
} from "../src/index.ts"

describe("time", () => {
    it("knows bar lengths", () => {
        expect(barLength([4, 4])).toBe(3840)
        expect(barLength([3, 4])).toBe(2880)
        expect(barLength([6, 8])).toBe(2880)
    })

    it("maps 1-based bars to PPQN", () => {
        expect(barStart(1, [4, 4])).toBe(0)
        expect(barStart(5, [4, 4])).toBe(15360)
        expect(barSpan(5, 8, [4, 4])).toEqual({ from: 15360, to: 30720 })
        expect(barSpan(3, 3, [4, 4])).toEqual({ from: 7680, to: 11520 })
    })

    it("refuses bad bars", () => {
        expect(() => barStart(0, [4, 4])).toThrow(RangeError)
        expect(() => barStart(1.5, [4, 4])).toThrow(RangeError)
        expect(() => barSpan(8, 5, [4, 4])).toThrow(RangeError)
    })

    it("converts beats and seconds", () => {
        expect(beats(1, [4, 4])).toBe(960)
        expect(beats(1, [6, 8])).toBe(480)
        expect(ppqnToSeconds(3840, 120)).toBe(2)
    })
})

describe("curve", () => {
    const REST = 1
    const fade = 960

    it("holds the end values outside the points", () => {
        const curve: Curve = [{ position: 100, value: 0.2 }, { position: 200, value: 0.6 }]
        expect(valueAt(curve, 0)).toBe(0.2)
        expect(valueAt(curve, 150)).toBeCloseTo(0.4)
        expect(valueAt(curve, 999)).toBe(0.6)
        expect(valueAt([], 5)).toBeNull()
    })

    it("lays a plateau with ramps on an empty lane", () => {
        expect(splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST })).toEqual([
            { position: 14400, value: 1 },
            { position: 15360, value: 0.5 },
            { position: 30720, value: 0.5 },
            { position: 31680, value: 1 },
        ])
    })

    it("starts without a ramp at the song start", () => {
        expect(splice([], { from: 0, to: 3840, value: 0.5, fade, rest: REST })).toEqual([
            { position: 0, value: 0.5 },
            { position: 3840, value: 0.5 },
            { position: 4800, value: 1 },
        ])
    })

    it("shortens the ramp near the song start", () => {
        expect(splice([], { from: 480, to: 3840, value: 0.5, fade, rest: REST })[0]).toEqual({ position: 0, value: 1 })
    })

    it("replaces the same range when run twice", () => {
        const once = splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST })
        const twice = splice(once, { from: 15360, to: 30720, value: 0.3, fade, rest: REST })
        expect(twice).toEqual([
            { position: 14400, value: 1 },
            { position: 15360, value: 0.3 },
            { position: 30720, value: 0.3 },
            { position: 31680, value: 1 },
        ])
    })

    it("joins an overlapping earlier curve instead of cutting it", () => {
        const first = splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST }) // bars 5-8
        const second = splice(first, { from: 23040, to: 38400, value: 0.4, fade, rest: REST }) // bars 7-10
        expect(second).toEqual([
            { position: 14400, value: 1 },
            { position: 15360, value: 0.5 },
            { position: 22080, value: 0.5 },
            { position: 23040, value: 0.4 },
            { position: 38400, value: 0.4 },
            { position: 39360, value: 1 },
        ])
        expect(segments(second, REST)).toHaveLength(1)
    })

    it("keeps separate stretches separate", () => {
        const a = splice([], { from: 3840, to: 7680, value: 0.5, fade, rest: REST })
        const b = splice(a, { from: 38400, to: 42240, value: 0.5, fade, rest: REST })
        const parts = segments(b, REST)
        expect(parts).toHaveLength(2)
        expect(parts[0]?.at(0)).toEqual({ position: 2880, value: 1 })
        expect(parts[0]?.at(-1)).toEqual({ position: 8640, value: 1 })
        expect(parts[1]?.at(0)).toEqual({ position: 37440, value: 1 })
    })

    it("keeps a stretch that starts at the song start", () => {
        const parts = segments(splice([], { from: 0, to: 3840, value: 0.5, fade, rest: REST }), REST)
        expect(parts).toEqual([[
            { position: 0, value: 0.5 },
            { position: 3840, value: 0.5 },
            { position: 4800, value: 1 },
        ]])
    })

    it("drops collinear points", () => {
        expect(simplify([
            { position: 0, value: 1 },
            { position: 50, value: 0.75 },
            { position: 100, value: 0.5 },
            { position: 200, value: 0.5 },
            { position: 300, value: 0.5 },
        ])).toEqual([{ position: 0, value: 1 }, { position: 100, value: 0.5 }, { position: 300, value: 0.5 }])
    })
})

describe("vocab", () => {
    it("has unique ids and sane entries", () => {
        expect(new Set(VOCAB.map(entry => entry.id)).size).toBe(VOCAB.length)
        for (const entry of VOCAB) {
            const [min, max] = entry.amountRange
            expect(min).toBeLessThanOrEqual(entry.defaultAmount)
            expect(entry.defaultAmount).toBeLessThanOrEqual(max)
            expect(entry.expressions.ko?.length).toBeGreaterThan(0)
        }
    })

    it("maps muffle amounts to cutoffs around 700 Hz", () => {
        const muffle = findEntry("muffle")
        expect(muffle).not.toBeNull()
        const recipe = muffle!.recipe
        expect(sweepCutoff(recipe, 0)).toBeCloseTo(3000)
        expect(sweepCutoff(recipe, 1)).toBeCloseTo(400)
        const atDefault = sweepCutoff(recipe, muffle!.defaultAmount)
        expect(atDefault).toBeGreaterThan(600)
        expect(atDefault).toBeLessThan(850)
    })

    it("clamps amounts", () => {
        const muffle = findEntry("muffle")!
        expect(resolveAmount(muffle)).toBe(0.7)
        expect(resolveAmount(muffle, 5)).toBe(1)
        expect(resolveAmount(muffle, 0)).toBe(0.2)
        expect(() => resolveAmount(muffle, Number.NaN)).toThrow(RangeError)
    })

    it("returns null for unknown ids", () => {
        expect(findEntry("nope")).toBeNull()
    })
})

describe("parseVocab", () => {
    const valid = {
        id: "x",
        kind: "sound",
        expressions: { ko: ["x"] },
        recipe: { type: "lowpass-sweep", cutoffHz: { atAmount0: 3000, atAmount1: 400 }, openHz: 20000, order: 1, fadeBeats: 1 },
        defaultAmount: 0.5,
        amountRange: [0, 1],
    }

    it("accepts a valid entry", () => {
        expect(parseVocab([valid])[0]?.id).toBe("x")
    })

    it.each([
        ["a non-array", null],
        ["a missing id", [{ ...valid, id: "" }]],
        ["an unknown kind", [{ ...valid, kind: "vibe" }]],
        ["a bad order", [{ ...valid, recipe: { ...valid.recipe, order: 4 } }]],
        ["an unknown recipe", [{ ...valid, recipe: { type: "magic" } }]],
        ["a default outside the range", [{ ...valid, defaultAmount: 2 }]],
        ["a reversed range", [{ ...valid, amountRange: [1, 0] }]],
        ["non-string words", [{ ...valid, expressions: { ko: [1] } }]],
    ])("rejects %s", (_label, raw) => {
        expect(() => parseVocab(raw)).toThrow(TypeError)
    })
})
