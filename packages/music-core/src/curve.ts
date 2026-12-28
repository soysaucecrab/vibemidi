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
    /** Ramp length at each end, inside [from, to]; capped at a quarter of the range */
    readonly fade: number
    /** The value the curve rests at where nothing is happening */
    readonly rest: number
    /** Earliest allowed position (song start) */
    readonly min?: number
}

/**
 * Replaces [from, to] of `old` with a plateau at `value`. The ramps lie inside the range, so nothing before `from` or
 * after `to` changes (SPEC 4: never outside the request). Each ramp starts from what the old curve was doing next
 * to the range, so a request that follows an earlier one joins it instead of dipping to `rest` at the boundary.
 */
export const splice = (old: Curve, spec: SpliceSpec): Curve => {
    const { from, to, value, rest } = spec
    const min = spec.min ?? 0
    if (to <= from) {throw new RangeError("splice needs to > from")}
    const fade = Math.min(spec.fade, (to - from) / 4)
    // What the old curve does just outside the range, looking past a ramp it may have there
    // a step has two points at one position, so look just outside it
    const left = valueAt(old, from - Math.max(fade, 1)) ?? rest
    const right = valueAt(old, to + Math.max(fade, 1)) ?? rest
    const inner: Point[] = []
    // fade 0 is a step (for switches such as mute): two points at each edge, so the region still rests at both ends
    if (fade > 0) {
        if (from > min) {inner.push({ position: from, value: left }, { position: from + fade, value })} else {inner.push({ position: from, value })}
        inner.push({ position: to - fade, value }, { position: to, value: right })
    } else {
        if (from > min) {inner.push({ position: from, value: left })}
        inner.push({ position: from, value }, { position: to, value }, { position: to, value: right })
    }
    const before = old.filter(p => p.position < from)
    const after = old.filter(p => p.position > to)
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
