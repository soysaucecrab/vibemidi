// Piecewise linear curves over PPQN positions. Generic math: values are plain numbers.

export type Point = { readonly position: number; readonly value: number }

/** A curve is a sorted list of points. Before the first point it holds the first value, after the last the last. */
export type Curve = readonly Point[]

export const valueAt = (curve: Curve, position: number): number | null => {
    const first = curve[0]
    const last = curve.at(-1)
    if (first === undefined || last === undefined) {return null}
    if (position <= first.position) {return first.value}
    if (position >= last.position) {return last.value}
    for (let i = 1; i < curve.length; i++) {
        const a = curve[i - 1] as Point
        const b = curve[i] as Point
        if (position <= b.position) {
            if (b.position === a.position) {return b.value}
            return a.value + ((b.value - a.value) * (position - a.position)) / (b.position - a.position)
        }
    }
    return last.value
}

export type SpliceSpec = {
    /** Where the new curve starts taking over */
    readonly from: number
    readonly to: number
    readonly value: number
    /** Ramp length on each side. The ramp joins whatever the old curve is doing there. */
    readonly fade: number
    /** The value the curve rests at where nothing is happening */
    readonly rest: number
    /** Earliest allowed position (song start) */
    readonly min?: number
}

/**
 * Replaces [from - fade, to + fade] of `old` with a plateau at `value` and ramps that meet the old curve, or `rest`
 * where the old curve has nothing. Points of `old` outside that window are kept.
 */
export const splice = (old: Curve, spec: SpliceSpec): Curve => {
    const { from, to, value, fade, rest } = spec
    const min = spec.min ?? 0
    if (to <= from) {throw new RangeError("splice needs to > from")}
    const start = Math.max(min, from - fade)
    const end = to + fade
    const restOr = (position: number): number => valueAt(old, position) ?? rest
    const inner: Point[] = []
    if (start < from) {inner.push({ position: start, value: restOr(start) })}
    inner.push({ position: from, value }, { position: to, value }, { position: end, value: restOr(end) })
    const before = old.filter(p => p.position < start)
    const after = old.filter(p => p.position > end)
    return [...before, ...inner, ...after]
}

/** Drops points that lie on the straight line between their neighbours. */
export const simplify = (curve: Curve, epsilon = 1e-9): Curve => {
    if (curve.length <= 2) {return curve}
    const out: Point[] = [curve[0] as Point]
    for (let i = 1; i < curve.length - 1; i++) {
        const a = out.at(-1) as Point
        const p = curve[i] as Point
        const b = curve[i + 1] as Point
        const span = b.position - a.position
        const expected = span === 0 ? b.value : a.value + ((b.value - a.value) * (p.position - a.position)) / span
        if (Math.abs(expected - p.value) > epsilon || p.position === a.position || p.position === b.position) {
            out.push(p)
        }
    }
    out.push(curve.at(-1) as Point)
    return out
}

/**
 * Splits a curve into the stretches that leave `rest`. Each stretch starts and ends at `rest`
 * (except at the song start), so the curve holds `rest` between them.
 */
export const segments = (curve: Curve, rest: number, epsilon = 1e-9): Curve[] => {
    const out: Curve[] = []
    let current: Point[] = []
    const atRest = (p: Point) => Math.abs(p.value - rest) <= epsilon
    for (const p of curve) {
        current.push(p)
        if (current.length > 1 && atRest(p)) {
            if (current.some(q => !atRest(q))) {out.push(current)}
            current = [p]
        }
    }
    if (current.some(q => !atRest(q))) {out.push(current)}
    return out
}
