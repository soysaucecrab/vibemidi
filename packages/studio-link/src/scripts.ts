// Scripts that run inside openDAW. Every script comes from a template in this file:
// code from an LLM or from user input is never run, and values only enter through JSON.stringify.

declare const scriptBrand: unique symbol

/** A script built by a template in this file. Nothing else can produce one. */
export type StudioScript = { readonly code: string; readonly [scriptBrand]: true }

const literal = (value: unknown): string => {
    if (typeof value === "number" && !Number.isFinite(value)) {
        throw new TypeError(`Cannot put ${value} into a script`)
    }
    const json = JSON.stringify(value)
    if (json === undefined) {throw new TypeError(`Cannot put a ${typeof value} into a script`)}
    return json
}

/** Tagged template: every interpolated value becomes a JSON literal, never code. */
export const script = (strings: TemplateStringsArray, ...values: readonly unknown[]): StudioScript => {
    let code = strings[0] ?? ""
    values.forEach((value, index) => {
        code += literal(value) + (strings[index + 1] ?? "")
    })
    return { code } as StudioScript
}

export type ProbeUnit = {
    readonly uuid: string
    readonly kind: string
    readonly label: string
    readonly noteTracks: number
    readonly audioTracks: number
}

export type ProbeResult = {
    readonly name: string
    readonly bpm: number
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly duration: number
    readonly units: readonly ProbeUnit[]
}

/** Read-only: project summary. Does not call openInStudio, so it changes nothing. */
export const probeScript = (): StudioScript => script`
const project = await openDAW.getProject()
return {
    name: project.name,
    bpm: project.bpm,
    timeSignature: {numerator: project.timeSignature.numerator, denominator: project.timeSignature.denominator},
    duration: project.duration,
    units: project.audioUnits.map(unit => ({
        uuid: unit.uuid,
        kind: unit.kind,
        label: unit.label,
        noteTracks: unit.noteTracks.length,
        audioTracks: unit.audioTracks.length
    }))
}`
