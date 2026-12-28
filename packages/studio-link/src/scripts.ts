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

export type RevampOrderRun = {
    /** null = Revamp present with the low-pass band disabled (the reference) */
    readonly order: number | null
    /** What Revamp reports back after creation */
    readonly band: { readonly enabled: boolean; readonly order: number; readonly frequency: number; readonly q: number }
    /** Level of the saw harmonic nearest each probe, dBFS */
    readonly levels: readonly number[]
}

export type RevampOrderResult = {
    readonly cutoff: number
    /** Exact harmonic frequencies measured (multiples of 55 Hz) */
    readonly probes: readonly number[]
    readonly sampleRate: number
    readonly runs: readonly RevampOrderRun[]
}

/**
 * Measures the Revamp low-pass slope for order 0..3. Builds a throwaway project in memory (never opened in the
 * studio), renders a band-limited 55 Hz saw through Revamp, and returns harmonic levels.
 */
export const revampOrderScript = (cutoff = 1000, probes: readonly number[] = [250, 500, 1000, 2000, 4000, 8000]): StudioScript => script`
const CUTOFF = ${cutoff}
const PROBES = ${probes}.map(f => Math.max(1, Math.round(f / 55)) * 55)
const RATE = 48000
const level = (x, f) => {
    const start = Math.floor(RATE * 0.5), n = Math.floor(RATE * 1.0)
    if (x.length < start + n) {throw new Error("render too short: " + x.length)}
    const c = 2 * Math.cos(2 * Math.PI * f / RATE)
    let s1 = 0, s2 = 0
    for (let i = 0; i < n; i++) {
        const s0 = x[start + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1))) + c * s1 - s2
        s2 = s1
        s1 = s0
    }
    const amplitude = 2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2)) / (n * 0.5)
    return Math.round(200 * Math.log10(amplitude + 1e-12)) / 10
}
const render = async order => {
    const project = openDAW.newProject("VibeMIDI Revamp order test")
    project.bpm = 120
    const synth = project.addInstrumentUnit("Vaporisateur", {label: "Saw"},
        {cutoff: 20000, filterOrder: 1, attack: 0.001, sustain: 1, release: 0.001})
    const osc = synth.instrument.oscillators[0]
    osc.waveform = ClassicWaveform.saw
    osc.volume = -6
    const eq = synth.addAudioEffect("Revamp", {lowPass: order === null
        ? {enabled: false, frequency: CUTOFF}
        : {enabled: true, frequency: CUTOFF, order}})
    synth.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar})
        .addEvent({position: 0, duration: PPQN.Bar, pitch: 33, velocity: 1})
    project.duration = PPQN.Bar
    const audio = await project.mixdown({sampleRate: RATE})
    const band = eq.lowPass
    return {
        order,
        band: {enabled: band.enabled, order: band.order, frequency: band.frequency, q: band.q},
        levels: PROBES.map(f => level(audio.frames[0], f))
    }
}
const runs = []
for (const order of [null, 0, 1, 2, 3]) {runs.push(await render(order))}
return {cutoff: CUTOFF, probes: PROBES, sampleRate: RATE, runs}`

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
