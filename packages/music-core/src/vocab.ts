// The expression vocabulary (SPEC 6.3) as data. A recipe names devices and how their parameters move, in the
// parameters' own units (Hz, dB, 0..1). music-core does not interpret device keys or parameter paths; tools maps them.

import sound from "./vocab/sound.json" with { type: "json" }

export type RequestKind = "sound" | "performance" | "notes" | "structure"

export type DeviceSpec = {
    /** Device key in the host DAW, e.g. "Revamp" */
    readonly key: string
    /** Initial values when the device is created. Must leave the sound untouched while every move rests */
    readonly props: Readonly<Record<string, unknown>>
}

export type Move = {
    /** Index into the recipe's devices */
    readonly device: number
    /** Parameter path on that device, e.g. "lowPass.frequency" */
    readonly parameter: string
    /** Value outside the range: must be the parameter's neutral value */
    readonly rest: number
    /** Value inside the range at amount 0 and at amount 1 */
    readonly atAmount0: number
    readonly atAmount1: number
    /** How the value travels between atAmount0 and atAmount1 */
    readonly scale: "linear" | "log"
}

/**
 * What the measurement inside the range should show. band: 0 = 20-250, 1 = 250-1k, 2 = 1k-4k, 3 = 4k-20k Hz.
 * "difference": the after render differs from the before render by at least `atLeastDb` (relative energy), for
 * changes that add a quiet layer (reverb, echo) or move sound around (auto-pan) without shifting band levels.
 */
export type Expectation =
    | { readonly metric: "band"; readonly band: 0 | 1 | 2 | 3; readonly direction: "up" | "down" }
    | { readonly metric: "level" | "side"; readonly direction: "up" | "down" }
    | { readonly metric: "difference"; readonly atLeastDb: number }

export type AutomationRecipe = {
    readonly type: "automation"
    /** Ramp into and out of the range, in beats */
    readonly fadeBeats: number
    readonly devices: readonly DeviceSpec[]
    readonly moves: readonly Move[]
    readonly expect: readonly Expectation[]
    /**
     * The devices sit in the effect entry of a Composite next to a clean entry, and mute automation switches between
     * them at the range: outside it the sound is untouched, sample for sample. Devices may then have no move (a fixed
     * stage such as a waveshaper), since they are only heard inside the range.
     */
    readonly switch?: boolean
}

export type Recipe = AutomationRecipe

export type VocabEntry = {
    readonly id: string
    /** Short English name, used for device labels: "VibeMIDI <title>" */
    readonly title: string
    readonly kind: RequestKind
    readonly expressions: Readonly<Record<string, readonly string[]>>
    readonly recipe: Recipe
    readonly defaultAmount: number
    readonly amountRange: readonly [number, number]
}

const KINDS: readonly string[] = ["sound", "performance", "notes", "structure"]
const BANDS: readonly number[] = [0, 1, 2, 3]

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const isFiniteNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)

const parseDevice = (value: unknown, where: string): DeviceSpec => {
    if (!isRecord(value) || typeof value.key !== "string" || value.key.length === 0) {throw new TypeError(`${where}: device needs a key`)}
    if (value.props !== undefined && !isRecord(value.props)) {throw new TypeError(`${where}: device props must be an object`)}
    return { key: value.key, props: (value.props ?? {}) as Record<string, unknown> }
}

const parseMove = (value: unknown, where: string, devices: number): Move => {
    if (!isRecord(value)) {throw new TypeError(`${where}: move must be an object`)}
    const { device, parameter, rest, atAmount0, atAmount1, scale } = value
    if (typeof device !== "number" || !Number.isInteger(device) || device < 0 || device >= devices) {
        throw new TypeError(`${where}: move.device must index the recipe's devices`)
    }
    if (typeof parameter !== "string" || parameter.length === 0) {throw new TypeError(`${where}: move needs a parameter`)}
    if (!isFiniteNumber(rest) || !isFiniteNumber(atAmount0) || !isFiniteNumber(atAmount1)) {
        throw new TypeError(`${where}: rest, atAmount0 and atAmount1 must be numbers`)
    }
    if (scale !== "linear" && scale !== "log") {throw new TypeError(`${where}: scale must be linear or log`)}
    if (scale === "log" && (atAmount0 <= 0 || atAmount1 <= 0)) {throw new TypeError(`${where}: log scale needs positive values`)}
    return { device, parameter, rest, atAmount0, atAmount1, scale }
}

const parseExpectation = (value: unknown, where: string): Expectation => {
    if (isRecord(value) && value.metric === "difference") {
        if (!isFiniteNumber(value.atLeastDb) || value.atLeastDb >= 0) {throw new TypeError(`${where}: atLeastDb must be a negative number`)}
        return { metric: "difference", atLeastDb: value.atLeastDb }
    }
    if (!isRecord(value) || (value.direction !== "up" && value.direction !== "down")) {
        throw new TypeError(`${where}: expectation needs direction up or down`)
    }
    if (value.metric === "band") {
        if (typeof value.band !== "number" || !BANDS.includes(value.band)) {throw new TypeError(`${where}: band must be 0 to 3`)}
        return { metric: "band", band: value.band as 0 | 1 | 2 | 3, direction: value.direction }
    }
    if (value.metric === "level" || value.metric === "side") {return { metric: value.metric, direction: value.direction }}
    throw new TypeError(`${where}: metric must be band, level, side or difference`)
}

const parseRecipe = (value: unknown, where: string): Recipe => {
    if (!isRecord(value) || value.type !== "automation") {throw new TypeError(`${where}: unknown recipe type`)}
    const { fadeBeats, devices, moves, expect } = value
    if (value.switch !== undefined && typeof value.switch !== "boolean") {throw new TypeError(`${where}: switch must be true or false`)}
    const switched = value.switch === true
    if (typeof fadeBeats !== "number" || fadeBeats < 0) {throw new TypeError(`${where}: fadeBeats must be 0 or more`)}
    if (!Array.isArray(devices) || devices.length === 0) {throw new TypeError(`${where}: recipe needs devices`)}
    if (!Array.isArray(moves) || moves.length === 0) {throw new TypeError(`${where}: recipe needs moves`)}
    const parsedDevices = devices.map((device, i) => parseDevice(device, `${where} device ${i}`))
    const parsedMoves = moves.map((move, i) => parseMove(move, `${where} move ${i}`, parsedDevices.length))
    const lanes = new Set(parsedMoves.map(move => `${move.device}:${move.parameter}`))
    if (lanes.size !== parsedMoves.length) {throw new TypeError(`${where}: two moves on the same parameter`)}
    parsedDevices.forEach((_, i) => {
        if (!switched && !parsedMoves.some(move => move.device === i)) {throw new TypeError(`${where}: device ${i} has no move`)}
    })
    return {
        type: "automation",
        fadeBeats,
        devices: parsedDevices,
        moves: parsedMoves,
        expect: Array.isArray(expect) ? expect.map((e, i) => parseExpectation(e, `${where} expect ${i}`)) : [],
        ...(switched ? { switch: true } : {}),
    }
}

/** Validates vocabulary data, so a contributed entry with a typo fails loudly instead of misbehaving. */
export const parseVocab = (raw: unknown): VocabEntry[] => {
    if (!Array.isArray(raw)) {throw new TypeError("Vocabulary must be an array")}
    const entries = raw.map((value, index): VocabEntry => {
        const where = `vocab[${index}]`
        if (!isRecord(value) || typeof value.id !== "string" || !/^[a-z][a-z-]*$/.test(value.id)) {
            throw new TypeError(`${where}: id must be lowercase letters and dashes`)
        }
        const { id, title, kind, expressions, recipe, defaultAmount, amountRange } = value
        if (typeof title !== "string" || title.length === 0) {throw new TypeError(`${where} (${id}): missing title`)}
        if (typeof kind !== "string" || !KINDS.includes(kind)) {throw new TypeError(`${where} (${id}): unknown kind`)}
        if (!isRecord(expressions) || !Object.values(expressions).every(list =>
            Array.isArray(list) && list.length > 0 && list.every(word => typeof word === "string" && word.length > 0))) {
            throw new TypeError(`${where} (${id}): expressions must map languages to word lists`)
        }
        if (!Array.isArray(amountRange) || amountRange.length !== 2
            || typeof amountRange[0] !== "number" || typeof amountRange[1] !== "number"
            || amountRange[0] > amountRange[1] || amountRange[0] < 0 || amountRange[1] > 1) {
            throw new TypeError(`${where} (${id}): amountRange must be [min, max] within 0..1`)
        }
        if (typeof defaultAmount !== "number" || defaultAmount < amountRange[0] || defaultAmount > amountRange[1]) {
            throw new TypeError(`${where} (${id}): defaultAmount must lie in amountRange`)
        }
        return {
            id,
            title,
            kind: kind as RequestKind,
            expressions: expressions as Record<string, string[]>,
            recipe: parseRecipe(recipe, `${where} (${id})`),
            defaultAmount,
            amountRange: [amountRange[0], amountRange[1]],
        }
    })
    const ids = new Set(entries.map(entry => entry.id))
    if (ids.size !== entries.length) {throw new TypeError("Vocabulary ids must be unique")}
    return entries
}

export const VOCAB: readonly VocabEntry[] = parseVocab(sound)

export const findEntry = (id: string): VocabEntry | null => VOCAB.find(entry => entry.id === id) ?? null

/** Clamps an amount into the entry's range. Undefined means the default. */
export const resolveAmount = (entry: VocabEntry, amount?: number): number => {
    const [min, max] = entry.amountRange
    const value = amount ?? entry.defaultAmount
    if (!Number.isFinite(value)) {throw new RangeError(`Amount must be a number, got ${value}`)}
    return Math.min(max, Math.max(min, value))
}

/** A move's value at an amount between 0 and 1. */
export const moveValue = (move: Move, amount: number): number => {
    const t = Math.min(1, Math.max(0, amount))
    if (move.scale === "log") {
        return Math.exp(Math.log(move.atAmount0) + (Math.log(move.atAmount1) - Math.log(move.atAmount0)) * t)
    }
    return move.atAmount0 + (move.atAmount1 - move.atAmount0) * t
}

/** Words that set or change the amount: "조금" 0.3, "더" +0.25, "완전" 1.0 (SPEC 6.3). */
export const INTENSITY_WORDS: Readonly<Record<string, { readonly set?: number; readonly add?: number }>> = {
    "조금": { set: 0.3 },
    "살짝": { set: 0.3 },
    "a little": { set: 0.3 },
    "더": { add: 0.25 },
    "more": { add: 0.25 },
    "완전": { set: 1 },
    "fully": { set: 1 },
}
