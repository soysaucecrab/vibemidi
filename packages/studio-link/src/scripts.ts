// Scripts that run inside openDAW. Every script comes from a template in this file:
// code from an LLM or from user input is never run, and values only enter through JSON.stringify.

declare const scriptBrand: unique symbol

/** A script built by a template in this file. Nothing else can produce one. */
export type StudioScript = { readonly code: string; readonly [scriptBrand]: true }

/** Scripts built by `script`. Only these may be spliced into another script as code. */
const built = new WeakSet<object>()

const literal = (value: unknown): string => {
    if (typeof value === "object" && value !== null && built.has(value)) {return (value as StudioScript).code}
    if (typeof value === "number" && !Number.isFinite(value)) {
        throw new TypeError(`Cannot put ${value} into a script`)
    }
    const json = JSON.stringify(value)
    if (json === undefined) {throw new TypeError(`Cannot put a ${typeof value} into a script`)}
    return json
}

/**
 * Tagged template: every interpolated value becomes a JSON literal, never code. The one exception is another
 * script built by this tag, which is spliced in as code so templates can share helpers.
 */
export const script = (strings: TemplateStringsArray, ...values: readonly unknown[]): StudioScript => {
    let code = strings[0] ?? ""
    values.forEach((value, index) => {
        code += literal(value) + (strings[index + 1] ?? "")
    })
    const result = Object.freeze({ code }) as StudioScript
    built.add(result)
    return result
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

export type AutomationScenario = {
    readonly name: string
    /** Set when the scenario could not be built, e.g. a parameter that cannot be automated */
    readonly error?: string
    /** Level (dBFS) of the saw harmonic at each probe, one row per bar */
    readonly bars: readonly (readonly number[])[]
}

export type AutomationExperimentResult = {
    readonly probes: readonly number[]
    readonly scenarios: readonly AutomationScenario[]
}

/**
 * Experiment: how automation behaves outside its region, and what an idle low-pass costs. Four bars of a 55 Hz saw
 * in a throwaway project; automation regions cover bar 2 only. Never opened in the studio.
 */
export const automationExperimentScript = (): StudioScript => script`
const PROBES = [275, 990, 3960, 7975, 11990]
const RATE = 48000, BARS = 4
const norm = hz => Math.log(hz / 20) / Math.log(1000)
const level = (x, start, n, f) => {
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
const render = async (name, setup) => {
    try {
        return await renderUnsafe(name, setup)
    } catch (error) {
        return {name, error: String(error && error.message || error), bars: []}
    }
}
const renderUnsafe = async (name, setup) => {
    const project = openDAW.newProject("VibeMIDI automation test")
    project.bpm = 120
    const synth = project.addInstrumentUnit("Vaporisateur", {label: "Saw"},
        {cutoff: 20000, filterOrder: 1, attack: 0.001, sustain: 1, release: 0.001})
    const osc = synth.instrument.oscillators[0]
    osc.waveform = ClassicWaveform.saw
    osc.volume = -6
    synth.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar * BARS})
        .addEvent({position: 0, duration: PPQN.Bar * BARS, pitch: 33, velocity: 1})
    setup(synth)
    project.duration = PPQN.Bar * BARS
    const audio = await project.mixdown({sampleRate: RATE})
    const x = audio.frames[0], barSamples = RATE * 2
    const bars = []
    for (let b = 0; b < BARS; b++) {
        bars.push(PROBES.map(f => level(x, b * barSamples + RATE / 2, RATE, f)))
    }
    return {name, bars}
}
const lane = (synth, eq, path, events) => {
    const track = synth.addValueTrack(eq, path)
    track.addRegion({position: PPQN.Bar, duration: PPQN.Bar}).addEvents(events)
}
const scenarios = []
scenarios.push(await render("reference: Revamp, low-pass off", synth => {
    synth.addAudioEffect("Revamp", {lowPass: {enabled: false, frequency: 20000, order: 1}})
}))
scenarios.push(await render("idle: low-pass on at 20 kHz, order 1", synth => {
    synth.addAudioEffect("Revamp", {lowPass: {enabled: true, frequency: 20000, order: 1}})
}))
scenarios.push(await render("idle: low-pass on at 20 kHz, order 0", synth => {
    synth.addAudioEffect("Revamp", {lowPass: {enabled: true, frequency: 20000, order: 0}})
}))
scenarios.push(await render("frequency lane: static 20 kHz, bar 2 at 500 Hz", synth => {
    const eq = synth.addAudioEffect("Revamp", {lowPass: {enabled: true, frequency: 20000, order: 1}})
    lane(synth, eq, "lowPass.frequency", [{position: 0, value: norm(500)}, {position: PPQN.Bar, value: norm(500)}])
}))
scenarios.push(await render("frequency lane: static 2 kHz, bar 2 at 500 Hz", synth => {
    const eq = synth.addAudioEffect("Revamp", {lowPass: {enabled: true, frequency: 2000, order: 1}})
    lane(synth, eq, "lowPass.frequency", [{position: 0, value: norm(500)}, {position: PPQN.Bar, value: norm(500)}])
}))
scenarios.push(await render("enabled lane: static off at 500 Hz, bar 2 on", synth => {
    const eq = synth.addAudioEffect("Revamp", {lowPass: {enabled: false, frequency: 500, order: 1}})
    lane(synth, eq, "lowPass.enabled", [{position: 0, value: 1}, {position: PPQN.Bar, value: 1}])
}))
scenarios.push(await render("device lane: Revamp bypassed, bar 2 enabled, low-pass 500 Hz", synth => {
    const eq = synth.addAudioEffect("Revamp", {enabled: false, lowPass: {enabled: true, frequency: 500, order: 1}})
    lane(synth, eq, "enabled", [{position: 0, value: 1}, {position: PPQN.Bar, value: 1}])
}))
return {probes: PROBES, scenarios}`

/**
 * Experiment: can a Composite switch between a clean entry and an effect entry with mute automation, and is the
 * clean path transparent? Four bars of a 55 Hz saw in a throwaway project, never opened in the studio. Returns probe
 * levels per bar and the per-bar energy of (scenario - reference) in dB.
 */
export const compositeSwitchExperimentScript = (): StudioScript => script`
const PROBES = [275, 990, 3960, 7975]
const RATE = 48000, BARS = 4
const norm = hz => Math.log(hz / 20) / Math.log(1000)
const level = (x, start, n, f) => {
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
const build = setup => {
    const project = openDAW.newProject("VibeMIDI composite test")
    project.bpm = 120
    const synth = project.addInstrumentUnit("Vaporisateur", {label: "Saw"}, {cutoff: 20000, filterOrder: 1, attack: 0.001, sustain: 1, release: 0.001})
    const osc = synth.instrument.oscillators[0]
    osc.waveform = ClassicWaveform.saw
    osc.volume = -6
    synth.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar * BARS}).addEvent({position: 0, duration: PPQN.Bar * BARS, pitch: 33, velocity: 1})
    const note = setup(synth)
    project.duration = PPQN.Bar * BARS
    return {project, note}
}
const run = async (name, setup) => {
    try {
        const {project, note} = build(setup)
        const audio = await project.mixdown({sampleRate: RATE})
        return {name, note: note ?? null, x: audio.frames[0]}
    } catch (error) {
        return {name, error: String(error && error.message || error)}
    }
}
// a switch lane: rest outside, the other value from bar 2 to bar 3, region edges at rest (automation holds edge values)
const switchLane = (synth, target, path, rest, on) => {
    const lane = synth.addValueTrack(target, path)
    const q = PPQN.Bar / 4
    lane.addRegion({position: PPQN.Bar - q, duration: PPQN.Bar + 2 * q}).addEvents([
        {position: 0, value: rest}, {position: q, value: rest}, {position: q, value: on},
        {position: q + PPQN.Bar, value: on}, {position: q + PPQN.Bar, value: rest}, {position: PPQN.Bar + 2 * q, value: rest},
    ])
}
const NEUTRAL = {highPass: {enabled: false}, lowShelf: {enabled: false, gain: 0}, lowBell: {enabled: false, gain: 0}, midBell: {enabled: false, gain: 0}, highBell: {enabled: false, gain: 0}, highShelf: {enabled: false, gain: 0}}
const lp = entry => entry.addAudioEffect("Revamp", {...NEUTRAL, lowPass: {enabled: true, frequency: 500, order: 1}})
const results = []
results.push(await run("reference", () => null))
results.push(await run("A: clean muted, fx (LP) unmuted, static", synth => {
    const comp = synth.addAudioEffect("Composite", {dry: -Infinity, wet: 0})
    comp.addEntry({mute: true})
    lp(comp.addEntry({mute: false}))
}))
results.push(await run("B: fx only, static unmuted, lane mute outside / unmute bar 2", synth => {
    const comp = synth.addAudioEffect("Composite", {dry: -Infinity, wet: 0})
    const fx = comp.addEntry({mute: false})
    lp(fx)
    switchLane(synth, fx, "mute", 1, 0)
}))
results.push(await run("C: fx only, static muted, lane mute outside / unmute bar 2", synth => {
    const comp = synth.addAudioEffect("Composite", {dry: -Infinity, wet: 0})
    const fx = comp.addEntry({mute: true})
    lp(fx)
    switchLane(synth, fx, "mute", 1, 0)
}))
results.push(await run("D: clean only, lane unmuted outside / mute bar 2", synth => {
    const comp = synth.addAudioEffect("Composite", {dry: -Infinity, wet: 0})
    const clean = comp.addEntry({mute: false})
    switchLane(synth, clean, "mute", 0, 1)
}))
results.push(await run("E: fx entry with neutral Revamp at 20 kHz only (static)", synth => {
    const comp = synth.addAudioEffect("Composite", {dry: -Infinity, wet: 0})
    comp.addEntry({}).addAudioEffect("Revamp", {...NEUTRAL, lowPass: {enabled: false}})
}))
results.push(await run("F: entry lists after adding two", synth => {
    const comp = synth.addAudioEffect("Composite", {dry: -Infinity, wet: 0})
    const a = comp.addEntry({mute: false}); const b = comp.addEntry({mute: true})
    return {count: comp.entries.length, mutes: comp.entries.map(e => e.mute), same: a.uuid !== b.uuid}
}))
const reference = results[0].x
const barSamples = RATE * 2
return {probes: PROBES, scenarios: results.map(r => r.error ? r : {
    name: r.name, note: r.note,
    bars: Array.from({length: BARS}, (_, b) => PROBES.map(f => level(r.x, b * barSamples + RATE / 2, RATE, f))),
    differenceDb: Array.from({length: BARS}, (_, b) => {
        let diff = 0, ref = 0
        for (let i = b * barSamples; i < (b + 1) * barSamples; i++) {diff += (r.x[i] - reference[i]) ** 2; ref += reference[i] ** 2}
        return Math.round(100 * Math.log10(Math.max(diff, 1e-20) / Math.max(ref, 1e-20))) / 10
    }),
})}`

export type DemoSongResult =
    | { readonly created: readonly string[]; readonly units: readonly string[] }
    | { readonly created: false; readonly reason: "not-a-fixture"; readonly units: readonly string[] }

/**
 * Development fixture: makes sure the project has a mono "Lead" and a stereo (3-voice unison) "Stereo Lead"
 * arpeggio, a busy eighth-note "Bass", and section markers 1절 / 2절 / 후렴 at bars 1, 5 and 9. Refuses unless every instrument in the project is such a fixture,
 * so it never touches a real song.
 */
export const demoSongScript = (bars = 12): StudioScript => script`
const BARS = ${bars}
const FIXTURE = "VibeMIDI demo"
const project = await openDAW.getProject()
const units = project.audioUnits.map(unit => unit.label)
const fixtureOnly = project.instrumentUnits.every(unit =>
    unit.noteTracks.length > 0 && unit.noteTracks.every(track => track.regions.every(region => region.label === FIXTURE)))
if (!fixtureOnly) {return {created: false, reason: "not-a-fixture", units}}
const CHORDS = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]]
const EIGHTH = PPQN.Quarter / 2
const notes = []
for (let bar = 0; bar < BARS; bar++) {
    const chord = CHORDS[bar % CHORDS.length]
    const pattern = [chord[0], chord[1], chord[2], chord[1] + 12, chord[2] + 12, chord[1] + 12, chord[2], chord[1]]
    pattern.forEach((pitch, i) => notes.push({position: bar * PPQN.Bar + i * EIGHTH, duration: EIGHTH - 40, pitch, velocity: 0.8}))
}
const created = []
const add = (label, unison) => {
    if (project.findAudioUnit(label) !== null) {return}
    const unit = project.addInstrumentUnit("Vaporisateur", {label, volume: -9},
        {cutoff: 12000, resonance: 0.3, attack: 0.002, decay: 0.2, sustain: 0.6, release: 0.15, ...unison})
    unit.instrument.oscillators[0].waveform = ClassicWaveform.saw
    unit.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar * BARS, label: FIXTURE}).addEvents(notes)
    created.push(label)
}
add("Lead", {})
add("Stereo Lead", {unisonCount: 3, unisonDetune: 12, unisonStereo: 1})
if (project.findAudioUnit("Bass") === null) {
    const bass = project.addInstrumentUnit("Vaporisateur", {label: "Bass", volume: -6},
        {cutoff: 1800, resonance: 0.2, attack: 0.002, decay: 0.3, sustain: 0.7, release: 0.1})
    bass.instrument.oscillators[0].waveform = ClassicWaveform.saw
    const roots = [33, 29, 36, 31]
    const line = []
    for (let bar = 0; bar < BARS; bar++) {
        const root = roots[bar % roots.length]
        for (let i = 0; i < 8; i++) {line.push({position: bar * PPQN.Bar + i * EIGHTH, duration: EIGHTH - 40, pitch: i % 4 === 3 ? root + 7 : root, velocity: 0.85})}
    }
    bass.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar * BARS, label: FIXTURE}).addEvents(line)
    created.push("Bass")
}
const sections = [[0, "1절"], [4, "2절"], [8, "후렴"]]
for (const [bar, label] of sections) {
    if (!project.markers.some(marker => marker.label === label)) {
        project.addMarker({position: bar * PPQN.Bar, label})
        created.push("marker " + label)
    }
}
if (created.length > 0) {project.openInStudio()}
return {created, units: project.audioUnits.map(unit => unit.label)}`

/**
 * Experiment, part A: takes a copy, waits, changes the unit's volume, then calls openInStudio. Run part B while A
 * waits to see whether openDAW drops A silently (SPEC 3.3-3). Changes the open project: undo afterwards.
 */
export const dropTestDelayedScript = (unitLabel: string, volume: number, waitMs: number): StudioScript => script`
const project = await openDAW.getProject()
const unit = project.findAudioUnit(${unitLabel})
if (unit === null) {return {error: "unit not found"}}
const before = unit.volume
await new Promise(resolve => setTimeout(resolve, ${waitMs}))
unit.volume = ${volume}
project.openInStudio()
return {part: "A", volumeBefore: before, volumeSet: unit.volume}`

/** Experiment, part B: stands in for the user, toggling the unit's mute while part A waits. */
export const dropTestUserScript = (unitLabel: string): StudioScript => script`
const project = await openDAW.getProject()
const unit = project.findAudioUnit(${unitLabel})
if (unit === null) {return {error: "unit not found"}}
unit.mute = !unit.mute
project.openInStudio()
return {part: "B", mute: unit.mute}`

/** Experiment, read-back: the unit's volume and mute as the studio has them now. */
export const dropTestReadScript = (unitLabel: string): StudioScript => script`
const project = await openDAW.getProject()
const unit = project.findAudioUnit(${unitLabel})
return unit === null ? {error: "unit not found"} : {volume: unit.volume, mute: unit.mute}`

/** Read-only: every band of the Revamp devices on a unit, to see what a device does at rest. */
export const revampBandsScript = (unitLabel: string): StudioScript => script`
const project = await openDAW.getProject()
const unit = project.findAudioUnit(${unitLabel})
if (unit === null) {return {error: "unit not found"}}
const band = b => ({enabled: b.enabled, frequency: b.frequency, gain: b.gain, q: b.q, order: b.order})
return unit.audioEffects.filter(effect => effect.key === "Revamp").map(effect => ({
    label: effect.label,
    highPass: band(effect.highPass), lowShelf: band(effect.lowShelf), lowBell: band(effect.lowBell),
    midBell: band(effect.midBell), highBell: band(effect.highBell), highShelf: band(effect.highShelf), lowPass: band(effect.lowPass)
}))`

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
