// How openDAW maps automation values (0..1) to parameter values, per device and parameter path.
// Read from openDAW a5a682c: packages/lib/std/src/value-mapping.ts and
// packages/studio/adapters/src/devices/audio-effects/*DeviceBoxAdapter.ts. Paths are the scripting API's names.

export type Mapping =
    | { readonly kind: "linear"; readonly min: number; readonly max: number }
    | { readonly kind: "exponential"; readonly min: number; readonly max: number }
    | { readonly kind: "decibel"; readonly min: number; readonly mid: number; readonly max: number }

export type ParameterSpec = {
    readonly mapping: Mapping
    /** The value at which this parameter leaves the sound untouched, if there is one */
    readonly neutral?: number
    readonly unit: string
}

const linear = (min: number, max: number): Mapping => ({ kind: "linear", min, max })
const exponential = (min: number, max: number): Mapping => ({ kind: "exponential", min, max })
const decibel = (min: number, mid: number, max: number): Mapping => ({ kind: "decibel", min, mid, max })
/** ValueMapping.DefaultDecibel */
const DEFAULT_DECIBEL = decibel(-72, -12, 0)

const FREQUENCY = exponential(20, 20_000)
const GAIN = linear(-24, 24)

export const PARAMETERS: Readonly<Record<string, Readonly<Record<string, ParameterSpec>>>> = {
    Revamp: {
        "highPass.frequency": { mapping: FREQUENCY, neutral: 20, unit: "Hz" },
        "lowPass.frequency": { mapping: FREQUENCY, neutral: 20_000, unit: "Hz" },
        "lowShelf.gain": { mapping: GAIN, neutral: 0, unit: "dB" },
        "lowBell.gain": { mapping: GAIN, neutral: 0, unit: "dB" },
        "midBell.gain": { mapping: GAIN, neutral: 0, unit: "dB" },
        "highBell.gain": { mapping: GAIN, neutral: 0, unit: "dB" },
        "highShelf.gain": { mapping: GAIN, neutral: 0, unit: "dB" },
    },
    Reverb: {
        decay: { mapping: linear(0, 1), unit: "" },
        damp: { mapping: linear(0, 1), unit: "" },
        filter: { mapping: linear(-1, 1), neutral: 0, unit: "" },
        dry: { mapping: DEFAULT_DECIBEL, neutral: 0, unit: "dB" },
        wet: { mapping: DEFAULT_DECIBEL, neutral: -72, unit: "dB" },
    },
    Delay: {
        feedback: { mapping: linear(0, 1), unit: "" },
        dry: { mapping: DEFAULT_DECIBEL, neutral: 0, unit: "dB" },
        wet: { mapping: DEFAULT_DECIBEL, neutral: -72, unit: "dB" },
    },
    // a Composite entry (AudioEffectCompositeEntry): 0 plays, 1 mutes
    CompositeEntry: {
        mute: { mapping: linear(0, 1), unit: "" },
    },
    // the unit itself (AudioUnitBoxAdapter.VolumeMapper)
    AudioUnit: {
        volume: { mapping: decibel(-96, -9, 6), unit: "dB" },
        // ValueMapping.bipolar()
        panning: { mapping: linear(-1, 1), unit: "" },
    },
    StereoTool: {
        volume: { mapping: decibel(-72, 0, 12), neutral: 0, unit: "dB" },
        panning: { mapping: linear(-1, 1), neutral: 0, unit: "" },
        stereo: { mapping: linear(-1, 1), neutral: 0, unit: "" },
    },
    Crusher: {
        crush: { mapping: linear(0, 1), unit: "" },
        boost: { mapping: linear(0, 24), unit: "dB" },
        mix: { mapping: linear(0, 1), neutral: 0, unit: "" },
    },
    Tidal: {
        depth: { mapping: linear(0, 1), neutral: 0, unit: "" },
        offset: { mapping: linear(-180, 180), unit: "°" },
        channelOffset: { mapping: linear(-180, 180), unit: "°" },
    },
}

export const parameterSpec = (device: string, parameter: string): ParameterSpec | null =>
    PARAMETERS[device]?.[parameter] ?? null

const decibelCoefficients = (min: number, mid: number, max: number) => {
    const min2 = min * min, max2 = max * max, mid2 = mid * mid
    const tmp0 = min + max - 2 * mid
    const tmp1 = max - mid
    return {
        a: ((2 * max - mid) * min - mid * max) / tmp0,
        b: (tmp1 * min2 + (mid2 - max2) * min + mid * max2 - mid2 * max)
            / (min2 + (2 * max - 4 * mid) * min + max2 - 4 * mid * max + 4 * mid2),
        c: -tmp1 / tmp0,
    }
}

/** Parameter value -> automation value (0..1), as openDAW's ValueMapping.x does. */
export const toAutomation = (mapping: Mapping, value: number): number => {
    switch (mapping.kind) {
        case "linear":
            return value <= mapping.min ? 0 : value >= mapping.max ? 1 : (value - mapping.min) / (mapping.max - mapping.min)
        case "exponential":
            return value <= mapping.min ? 0 : value >= mapping.max ? 1 : Math.log(value / mapping.min) / Math.log(mapping.max / mapping.min)
        case "decibel": {
            if (value <= mapping.min) {return 0}
            if (value >= mapping.max) {return 1}
            const { a, b, c } = decibelCoefficients(mapping.min, mapping.mid, mapping.max)
            return -b / (value - a) - c
        }
    }
}

/** Automation value (0..1) -> parameter value, as openDAW's ValueMapping.y does. */
export const fromAutomation = (mapping: Mapping, x: number): number => {
    switch (mapping.kind) {
        case "linear":
            return x <= 0 ? mapping.min : x >= 1 ? mapping.max : mapping.min + x * (mapping.max - mapping.min)
        case "exponential":
            return x <= 0 ? mapping.min : x >= 1 ? mapping.max : Math.exp(x * Math.log(mapping.max / mapping.min)) * mapping.min
        case "decibel": {
            if (x <= 0) {return Number.NEGATIVE_INFINITY}
            if (x >= 1) {return mapping.max}
            const { a, b, c } = decibelCoefficients(mapping.min, mapping.mid, mapping.max)
            return a - b / (x + c)
        }
    }
}

/**
 * Settings that make a freshly created device leave the sound untouched. openDAW's defaults do not: a new Revamp has
 * its high-pass on at 40 Hz, and its other bands carry +6 dB once enabled (measured, docs/findings.md).
 * VibeMIDI lays these down first and puts a recipe's own settings on top.
 */
export const NEUTRAL_PROPS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
    Revamp: {
        highPass: { enabled: false, frequency: 20 },
        lowShelf: { enabled: false, gain: 0 },
        lowBell: { enabled: false, gain: 0 },
        midBell: { enabled: false, gain: 0 },
        highBell: { enabled: false, gain: 0 },
        highShelf: { enabled: false, gain: 0 },
        lowPass: { enabled: false, frequency: 20_000 },
    },
    Reverb: { wet: -72, dry: 0, filter: 0 },
    Delay: { wet: -72, dry: 0, filter: 0 },
    StereoTool: { volume: 0, panning: 0, stereo: 0, invertL: false, invertR: false, swap: false },
    Crusher: { mix: 0 },
    Tidal: { depth: 0 },
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

/** Deep merge: values in `over` win, nested objects merge. */
export const mergeProps = (base: Readonly<Record<string, unknown>>, over: Readonly<Record<string, unknown>>): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...base }
    for (const [key, value] of Object.entries(over)) {
        const current = out[key]
        out[key] = isPlainObject(current) && isPlainObject(value) ? mergeProps(current, value) : value
    }
    return out
}

/** A device's creation props: the neutral baseline with the recipe's settings on top. */
export const creationProps = (key: string, props: Readonly<Record<string, unknown>>): Record<string, unknown> =>
    mergeProps(NEUTRAL_PROPS[key] ?? {}, props)
