import sound from "./vocab/sound.json" with { type: "json" }

export type RequestKind = "sound" | "performance" | "notes" | "structure"

export type LowpassSweep = {
    readonly type: "lowpass-sweep"
    /** Cutoff at the weakest and the strongest amount, interpolated on a log scale */
    readonly cutoffHz: { readonly atAmount0: number; readonly atAmount1: number }
    /** The cutoff that leaves the sound untouched (measured transparent in openDAW's Revamp) */
    readonly openHz: number
    /** Filter order in Revamp terms: k gives 12 * (k + 1) dB/oct */
    readonly order: number
    /** Ramp into and out of the range, in beats */
    readonly fadeBeats: number
}

export type Recipe = LowpassSweep

export type VocabEntry = {
    readonly id: string
    readonly kind: RequestKind
    readonly expressions: Readonly<Record<string, readonly string[]>>
    readonly recipe: Recipe
    readonly defaultAmount: number
    readonly amountRange: readonly [number, number]
}

const KINDS: readonly string[] = ["sound", "performance", "notes", "structure"]

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const isPositive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0

const parseRecipe = (value: unknown, where: string): Recipe => {
    if (!isRecord(value) || value.type !== "lowpass-sweep") {throw new TypeError(`${where}: unknown recipe type`)}
    const { cutoffHz, openHz, order, fadeBeats } = value
    if (!isRecord(cutoffHz) || !isPositive(cutoffHz.atAmount0) || !isPositive(cutoffHz.atAmount1)) {
        throw new TypeError(`${where}: cutoffHz needs atAmount0 and atAmount1 in Hz`)
    }
    if (!isPositive(openHz)) {throw new TypeError(`${where}: openHz must be a positive number`)}
    if (order !== 0 && order !== 1 && order !== 2 && order !== 3) {throw new TypeError(`${where}: order must be 0 to 3`)}
    if (typeof fadeBeats !== "number" || fadeBeats < 0) {throw new TypeError(`${where}: fadeBeats must be 0 or more`)}
    return {
        type: "lowpass-sweep",
        cutoffHz: { atAmount0: cutoffHz.atAmount0, atAmount1: cutoffHz.atAmount1 },
        openHz,
        order,
        fadeBeats,
    }
}

/** Validates vocabulary data, so a contributed entry with a typo fails loudly instead of misbehaving. */
export const parseVocab = (raw: unknown): VocabEntry[] => {
    if (!Array.isArray(raw)) {throw new TypeError("Vocabulary must be an array")}
    return raw.map((value, index): VocabEntry => {
        const where = `vocab[${index}]`
        if (!isRecord(value) || typeof value.id !== "string" || value.id.length === 0) {throw new TypeError(`${where}: missing id`)}
        const { id, kind, expressions, recipe, defaultAmount, amountRange } = value
        if (typeof kind !== "string" || !KINDS.includes(kind)) {throw new TypeError(`${where} (${id}): unknown kind`)}
        if (!isRecord(expressions) || !Object.values(expressions).every(list =>
            Array.isArray(list) && list.every(word => typeof word === "string"))) {
            throw new TypeError(`${where} (${id}): expressions must map languages to word lists`)
        }
        if (!Array.isArray(amountRange) || amountRange.length !== 2
            || typeof amountRange[0] !== "number" || typeof amountRange[1] !== "number"
            || amountRange[0] > amountRange[1]) {
            throw new TypeError(`${where} (${id}): amountRange must be [min, max]`)
        }
        if (typeof defaultAmount !== "number" || defaultAmount < amountRange[0] || defaultAmount > amountRange[1]) {
            throw new TypeError(`${where} (${id}): defaultAmount must lie in amountRange`)
        }
        return {
            id,
            kind: kind as RequestKind,
            expressions: expressions as Record<string, string[]>,
            recipe: parseRecipe(recipe, `${where} (${id})`),
            defaultAmount,
            amountRange: [amountRange[0], amountRange[1]],
        }
    })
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

/** Cutoff for an amount between 0 and 1, interpolated on a log scale. */
export const sweepCutoff = (recipe: LowpassSweep, amount: number): number => {
    const { atAmount0, atAmount1 } = recipe.cutoffHz
    return Math.exp(Math.log(atAmount0) + (Math.log(atAmount1) - Math.log(atAmount0)) * amount)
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
