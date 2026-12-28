// Musical time. Positions are PPQN: a quarter note is 960.

export const QUARTER = 960

export type Meter = readonly [numerator: number, denominator: number]

/** Length of one bar in PPQN. 4/4 = 3840, 3/4 = 2880, 6/8 = 2880. */
export const barLength = ([numerator, denominator]: Meter): number => (QUARTER * 4 * numerator) / denominator

/** Start of a 1-based bar number, assuming the meter does not change. Bar 1 starts at 0. */
export const barStart = (bar: number, meter: Meter): number => {
    if (!Number.isInteger(bar) || bar < 1) {throw new RangeError(`Bar must be a whole number from 1, got ${bar}`)}
    return (bar - 1) * barLength(meter)
}

export type Span = { readonly from: number; readonly to: number }

/** Bars `fromBar` through `toBar`, both included: bars 5 to 8 run from the start of 5 to the start of 9. */
export const barSpan = (fromBar: number, toBar: number, meter: Meter): Span => {
    if (toBar < fromBar) {throw new RangeError(`toBar ${toBar} is before fromBar ${fromBar}`)}
    return { from: barStart(fromBar, meter), to: barStart(toBar + 1, meter) }
}

export const beats = (count: number, meter: Meter): number => (count * QUARTER * 4) / meter[1]

export const ppqnToSeconds = (ppqn: number, bpm: number): number => (ppqn / QUARTER) * (60 / bpm)
