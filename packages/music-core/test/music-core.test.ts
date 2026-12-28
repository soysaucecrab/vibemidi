import { describe, expect, it } from "vitest"
import {
    barLength,
    barSpan,
    barStart,
    beats,
    findEntry,
    moveValue,
    parseVocab,
    ppqnToSeconds,
    resolveAmount,
    segments,
    simplify,
    splice,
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

    it("lays a plateau with its ramps inside the range on an empty lane", () => {
        expect(splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST })).toEqual([
            { position: 15360, value: 1 },
            { position: 16320, value: 0.5 },
            { position: 29760, value: 0.5 },
            { position: 30720, value: 1 },
        ])
    })

    it("starts without a ramp at the song start", () => {
        expect(splice([], { from: 0, to: 3840, value: 0.5, fade, rest: REST })).toEqual([
            { position: 0, value: 0.5 },
            { position: 2880, value: 0.5 },
            { position: 3840, value: 1 },
        ])
    })

    it("never ramps outside a short range", () => {
        expect(splice([], { from: 480, to: 3840, value: 0.5, fade, rest: REST })).toEqual([
            { position: 480, value: 1 },
            { position: 1320, value: 0.5 },
            { position: 3000, value: 0.5 },
            { position: 3840, value: 1 },
        ])
    })

    it("replaces the same range when run twice", () => {
        const once = splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST })
        const twice = splice(once, { from: 15360, to: 30720, value: 0.3, fade, rest: REST })
        expect(twice).toEqual([
            { position: 15360, value: 1 },
            { position: 16320, value: 0.3 },
            { position: 29760, value: 0.3 },
            { position: 30720, value: 1 },
        ])
    })

    it("joins an overlapping earlier curve instead of cutting it", () => {
        const first = splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST }) // bars 5-8
        const second = splice(first, { from: 23040, to: 38400, value: 0.4, fade, rest: REST }) // bars 7-10
        expect(second).toEqual([
            { position: 15360, value: 1 },
            { position: 16320, value: 0.5 },
            { position: 23040, value: 0.5 },
            { position: 24000, value: 0.4 },
            { position: 37440, value: 0.4 },
            { position: 38400, value: 1 },
        ])
        expect(segments(second, REST)).toHaveLength(1)
    })

    it("joins an adjacent earlier or later curve without dipping to rest", () => {
        const first = splice([], { from: 15360, to: 30720, value: 0.5, fade, rest: REST }) // bars 5-8
        const after = splice(first, { from: 30720, to: 46080, value: 0.5, fade, rest: REST }) // then bars 9-12
        const before = splice(after, { from: 7680, to: 15360, value: 0.5, fade, rest: REST }) // then bars 3-4
        for (const curve of [after, before]) {
            const inside = curve.filter(p => p.position > (curve === after ? 16320 : 8640) && p.position < 45120)
            expect(inside.every(p => p.value === 0.5)).toBe(true)
            expect(segments(curve, REST)).toHaveLength(1)
        }
    })

    it("makes a step with fade 0, resting at both region ends", () => {
        const step = splice([], { from: 3840, to: 7680, value: 1, fade: 0, rest: 0 })
        expect(step).toEqual([
            { position: 3840, value: 0 }, { position: 3840, value: 1 },
            { position: 7680, value: 1 }, { position: 7680, value: 0 },
        ])
        expect(segments(simplify(step), 0)).toEqual([step])
        // adjacent steps join without dropping to rest between them
        const joined = simplify(splice(step, { from: 7680, to: 11520, value: 1, fade: 0, rest: 0 }))
        expect(joined.filter(p => p.position > 3840 && p.position < 11520).every(p => p.value === 1)).toBe(true)
    })

    it("keeps separate stretches separate", () => {
        const a = splice([], { from: 3840, to: 7680, value: 0.5, fade, rest: REST })
        const b = splice(a, { from: 38400, to: 42240, value: 0.5, fade, rest: REST })
        const parts = segments(b, REST)
        expect(parts).toHaveLength(2)
        expect(parts[0]?.at(0)).toEqual({ position: 3840, value: 1 })
        expect(parts[0]?.at(-1)).toEqual({ position: 7680, value: 1 })
        expect(parts[1]?.at(0)).toEqual({ position: 38400, value: 1 })
    })

    it("keeps a stretch that starts at the song start", () => {
        const parts = segments(splice([], { from: 0, to: 3840, value: 0.5, fade, rest: REST }), REST)
        expect(parts).toEqual([[
            { position: 0, value: 0.5 },
            { position: 2880, value: 0.5 },
            { position: 3840, value: 1 },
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
    it("has unique ids, titles and sane entries", () => {
        expect(VOCAB.length).toBeGreaterThanOrEqual(10)
        expect(new Set(VOCAB.map(entry => entry.id)).size).toBe(VOCAB.length)
        expect(new Set(VOCAB.map(entry => entry.title)).size).toBe(VOCAB.length)
        for (const entry of VOCAB) {
            const [min, max] = entry.amountRange
            expect(min).toBeLessThanOrEqual(entry.defaultAmount)
            expect(entry.defaultAmount).toBeLessThanOrEqual(max)
            expect(entry.expressions.ko?.length, entry.id).toBeGreaterThan(0)
            expect(entry.expressions.en?.length, entry.id).toBeGreaterThan(0)
        }
    })

    it("gives every Korean expression to one entry only", () => {
        const owners = new Map<string, string>()
        for (const entry of VOCAB) {
            for (const word of entry.expressions.ko ?? []) {
                expect(owners.get(word), `${word} in ${entry.id} and ${owners.get(word)}`).toBeUndefined()
                owners.set(word, entry.id)
            }
        }
    })

    it("moves away from rest at every amount, in one direction", () => {
        // a switch recipe's lanes are only heard inside the range, so they have no rest to move away from
        for (const entry of VOCAB.filter(e => e.recipe.switch !== true)) {
            for (const move of entry.recipe.moves) {
                const a = moveValue(move, 0) - move.rest
                const b = moveValue(move, 1) - move.rest
                expect(Math.sign(a), `${entry.id} ${move.parameter}`).toBe(Math.sign(b))
                expect(Math.abs(b), `${entry.id} ${move.parameter}`).toBeGreaterThan(Math.abs(a))
            }
        }
    })

    it("changes switch recipes with the amount", () => {
        for (const entry of VOCAB.filter(e => e.recipe.switch === true)) {
            for (const move of entry.recipe.moves) {expect(move.atAmount0, `${entry.id} ${move.parameter}`).not.toBe(move.atAmount1)}
        }
    })

    it("maps muffle amounts to cutoffs around 700 Hz", () => {
        const muffle = findEntry("muffle")!
        const [move] = muffle.recipe.moves
        expect(moveValue(move!, 0)).toBeCloseTo(3000)
        expect(moveValue(move!, 1)).toBeCloseTo(400)
        const atDefault = moveValue(move!, muffle.defaultAmount)
        expect(atDefault).toBeGreaterThan(600)
        expect(atDefault).toBeLessThan(850)
    })

    it("interpolates linear moves linearly and clamps the amount", () => {
        const move = { device: 0, parameter: "x", rest: 0, atAmount0: -3, atAmount1: -12, scale: "linear" as const }
        expect(moveValue(move, 0.5)).toBe(-7.5)
        expect(moveValue(move, 2)).toBe(-12)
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
        title: "X",
        kind: "sound",
        expressions: { ko: ["x"] },
        recipe: {
            type: "automation",
            fadeBeats: 1,
            devices: [{ key: "Revamp", props: {} }],
            moves: [{ device: 0, parameter: "lowPass.frequency", rest: 20000, atAmount0: 3000, atAmount1: 400, scale: "log" }],
            expect: [{ metric: "band", band: 3, direction: "down" }],
        },
        defaultAmount: 0.5,
        amountRange: [0, 1],
    }
    const withRecipe = (recipe: Record<string, unknown>) => [{ ...valid, recipe: { ...valid.recipe, ...recipe } }]
    const move = valid.recipe.moves[0]!

    it("accepts a valid entry", () => {
        expect(parseVocab([valid])[0]?.recipe.moves[0]?.scale).toBe("log")
    })

    it.each([
        ["a non-array", null],
        ["a bad id", [{ ...valid, id: "Bad Id" }]],
        ["a missing title", [{ ...valid, title: "" }]],
        ["an unknown kind", [{ ...valid, kind: "vibe" }]],
        ["an unknown recipe", withRecipe({ type: "magic" })],
        ["no devices", withRecipe({ devices: [] })],
        ["a move on a missing device", withRecipe({ moves: [{ ...move, device: 3 }] })],
        ["a device without moves", withRecipe({ devices: [{ key: "Revamp" }, { key: "Reverb" }] })],
        ["two moves on one parameter", withRecipe({ moves: [move, move] })],
        ["a log move through zero", withRecipe({ moves: [{ ...move, atAmount1: 0 }] })],
        ["a bad scale", withRecipe({ moves: [{ ...move, scale: "cubic" }] })],
        ["a bad expectation", withRecipe({ expect: [{ metric: "band", band: 7, direction: "up" }] })],
        ["a positive difference threshold", withRecipe({ expect: [{ metric: "difference", atLeastDb: 3 }] })],
        ["a default outside the range", [{ ...valid, defaultAmount: 2 }]],
        ["a range past 1", [{ ...valid, amountRange: [0, 2] }]],
        ["empty word lists", [{ ...valid, expressions: { ko: [] } }]],
        ["duplicate ids", [valid, valid]],
    ])("rejects %s", (_label, raw) => {
        expect(() => parseVocab(raw)).toThrow(TypeError)
    })
})
