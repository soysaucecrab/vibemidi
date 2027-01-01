// A small model of the openDAW scripting API, enough to run studio-link's templates in tests.
// It mirrors openDAW as read from its source (SPEC 3.3): getProject hands out a copy, openInStudio applies it,
// and an edit made in the studio while a script runs makes openInStudio do nothing without an error.

import { parameterSpec } from "../parameters.ts"

let counter = 0
const uuid = (): string => `fake-${(++counter).toString(16).padStart(8, "0")}`


export type FakeAudioData = { sampleRate: number; numberOfFrames: number; numberOfChannels: number; frames: Float32Array[] }

const FAKE_AUDIO_DATA = {
    create: (sampleRate: number, numberOfFrames: number, numberOfChannels: number): FakeAudioData =>
        ({ sampleRate, numberOfFrames, numberOfChannels, frames: Array.from({ length: numberOfChannels }, () => new Float32Array(numberOfFrames)) }),
}

export type FakeEventData = { position: number; value: number }
export type FakeRegionData = {
    uuid: string
    position: number
    duration: number
    loopDuration: number
    loopOffset: number
    mute: boolean
    label: string
    hue: number
    events: FakeEventData[]
}
export type FakeTrackData = { uuid: string; targetUuid: string; parameter: string; regions: FakeRegionData[] }
export type FakeEntryData = { uuid: string; mute: boolean; effects: FakeEffectData[] }
export type FakeEffectData = { uuid: string; key: string; label: string; enabled: boolean; props: Record<string, unknown>; entries?: FakeEntryData[] }
export type FakeNoteData = { uuid: string; position: number; duration: number; pitch: number; velocity?: number; cents?: number; playCount?: number }
export type FakeNoteRegionData = {
    uuid: string
    position: number
    duration: number
    loopDuration: number
    loopOffset: number
    label: string
    notes: FakeNoteData[]
}
export type FakeUnitData = {
    uuid: string
    kind: string
    label: string
    effects: FakeEffectData[]
    valueTracks: FakeTrackData[]
    noteRegions: FakeNoteRegionData[]
    /** True for units made with addInstrumentUnit: they have a note track even without regions */
    hasNoteTrack?: boolean
    /** Instrument parameters set at creation, with the oscillators a template may change */
    instrument?: Record<string, unknown> & { oscillators: Record<string, unknown>[] }
    volume?: number
    panning?: number
    mute?: boolean
    /** Instrument key for instrument units, e.g. "Vaporisateur" */
    instrumentKey?: string
}
export type FakeProjectData = {
    name: string
    bpm: number
    timeSignature: { numerator: number; denominator: number }
    duration: number
    tempoEvents: number
    units: FakeUnitData[]
    markers?: { uuid?: string; position: number; label: string }[]
    loop?: { enabled: boolean; from: number; to: number }
}

/** Renders a project copy to audio. Gets the data so a test can make the sound depend on automation. */
export type Renderer = (data: FakeProjectData, sampleRate: number) => Float32Array[]

const silence: Renderer = (data, sampleRate) => {
    const seconds = (data.duration / 960) * (60 / data.bpm)
    return [new Float32Array(Math.ceil(seconds * sampleRate))]
}

const clone = <T>(value: T): T => structuredClone(value)


export class FakeProject {
    data: FakeProjectData
    renderer: Renderer
    /** Bumped by every applied change and by userEdit */
    revision = 0
    /** How many times openInStudio applied a copy */
    applied = 0
    /** Called inside mixdown, to simulate the user editing while a script runs */
    duringMixdown: (() => void) | null = null
    /** Called at the start of openInStudio, to simulate the user editing just before a change lands */
    beforeOpen: (() => void) | null = null

    constructor(data?: Partial<FakeProjectData>, renderer: Renderer = silence) {
        this.data = {
            name: "Fake",
            bpm: 120,
            timeSignature: { numerator: 4, denominator: 4 },
            duration: 3840 * 32,
            tempoEvents: 0,
            units: [],
            ...data,
        }
        this.renderer = renderer
    }

    addUnit(label: string, kind = "instrument"): FakeUnitData {
        const unit: FakeUnitData = { uuid: uuid(), kind, label, effects: [], valueTracks: [], noteRegions: [] }
        this.data.units.push(unit)
        return unit
    }

    /** Adds a note region with the given notes (positions relative to the region) to a unit. */
    addNoteRegion(
        unit: FakeUnitData, position: number, duration: number, notes: Omit<FakeNoteData, "uuid">[] = [],
        loop: { loopDuration?: number; loopOffset?: number; label?: string } = {},
    ): FakeNoteRegionData {
        const region: FakeNoteRegionData = {
            uuid: uuid(), position, duration, loopDuration: loop.loopDuration ?? duration, loopOffset: loop.loopOffset ?? 0,
            label: loop.label ?? "", notes: notes.map(n => ({ ...n, uuid: uuid() })),
        }
        unit.noteRegions.push(region)
        return region
    }

    /** The user changes something in the studio. */
    userEdit(change: (data: FakeProjectData) => void): void {
        change(this.data)
        this.revision++
    }

    /** The scripting API object a template sees as `openDAW`. */
    /** Samples the studio knows (openDAW.listSamples) */
    samples: { uuid: string; name: string; duration: number; sample_rate: number }[] = []

    api(): { getProject: () => Promise<unknown>; listSamples: () => Promise<unknown[]>; addSample: (audio: FakeAudioData, name: string) => Promise<unknown> } {
        return {
            getProject: async () => workingCopy(this),
            listSamples: async () => this.samples.map(s => ({ ...s })),
            addSample: async (audio, name) => {
                const sample = { uuid: `sample-${this.samples.length + 1}`, name, duration: audio.numberOfFrames / audio.sampleRate, sample_rate: audio.sampleRate }
                this.samples.push(sample)
                this.addedAudio.set(sample.uuid, audio)
                return { ...sample }
            },
        }
    }

    /** Audio passed to openDAW.addSample, by sample uuid */
    readonly addedAudio = new Map<string, FakeAudioData>()
}

/** What openDAW.getProject() returns: a copy of the studio's project, applied only by openInStudio. */
const workingCopy = (studio: FakeProject): unknown => {
    const data = clone(studio.data)
    const revision = studio.revision
    const byUuid = (id: string): unknown => {
        for (const unit of data.units) {
            if (unit.uuid === id) {return unitApi(unit)}
            for (const effect of unit.effects) {
                if (effect.uuid === id) {return effectApi(unit, effect)}
                for (const entry of effect.entries ?? []) {
                    if (entry.uuid === id) {return entryApi(unit, effect, entry)}
                    for (const inner of entry.effects) {if (inner.uuid === id) {return effectApi(unit, inner, entry)}}
                }
            }
        for (const region of unit.noteRegions) {if (region.uuid === id) {return noteRegionApi(unit, region)}}
            for (const track of unit.valueTracks) {
                if (track.uuid === id) {return trackApi(unit, track)}
                for (const region of track.regions) {if (region.uuid === id) {return regionApi(unit, track, region)}}
            }
        }
        return null
    }
    const regionApi = (unit: FakeUnitData, track: FakeTrackData, region: FakeRegionData) => ({
        get uuid() {return region.uuid},
        get position() {return region.position},
        get duration() {return region.duration},
        get complete() {return region.position + region.duration},
        get loopDuration() {return region.loopDuration},
        get loopOffset() {return region.loopOffset},
        get mute() {return region.mute},
        get label() {return region.label},
        get track() {return trackApi(unit, track)},
        get events() {
            return [...region.events].sort((a, b) => a.position - b.position)
                .map(event => ({ position: event.position, value: event.value }))
        },
        addEvents(events: { position?: number; value?: number }[]) {
            for (const event of events) {
                const position = event.position ?? 0
                if (region.events.filter(e => e.position === position).length >= 2) {
                    throw new Error("At most two events share a position")
                }
                region.events.push({ position, value: Math.fround(event.value ?? 0) })
            }
            return events
        },
        remove() {track.regions = track.regions.filter(r => r !== region)},
    })
    const noteApi = (region: FakeNoteRegionData, note: FakeNoteData) => ({
        get uuid() {return note.uuid},
        get position() {return note.position},
        get duration() {return note.duration},
        get pitch() {return note.pitch},
        get velocity() {return note.velocity ?? 0.8},
        get cents() {return note.cents ?? 0},
        get playCount() {return note.playCount ?? 1},
        remove() {region.notes = region.notes.filter(n => n !== note)},
    })
    const noteTrackApi = (unit: FakeUnitData) => ({
        get audioUnit() {return unitApi(unit)},
        get regions() {return [...unit.noteRegions].sort((a, b) => a.position - b.position).map(region => noteRegionApi(unit, region))},
        addRegion(props: { position?: number; duration?: number; label?: string }) {
            const position = props.position ?? 0, duration = props.duration ?? 3840
            if (unit.noteRegions.some(r => position < r.position + r.duration && r.position < position + duration)) {
                throw new Error("Region overlaps an existing region")
            }
            const region: FakeNoteRegionData = { uuid: uuid(), position, duration, loopDuration: duration, loopOffset: 0, label: props.label ?? "", notes: [] }
            unit.noteRegions.push(region)
            return noteRegionApi(unit, region)
        },
    })
    const noteRegionApi = (unit: FakeUnitData, region: FakeNoteRegionData) => ({
        get uuid() {return region.uuid},
        get position() {return region.position},
        get duration() {return region.duration},
        get track() {return noteTrackApi(unit)},
        get loopDuration() {return region.loopDuration},
        get loopOffset() {return region.loopOffset},
        get label() {return region.label},
        get events() {
            return [...region.notes].sort((a, b) => a.position - b.position || a.pitch - b.pitch).map(note => noteApi(region, note))
        },
        addEvents(list: { position?: number; duration?: number; pitch?: number; velocity?: number; cents?: number; playCount?: number }[]) {
            return list.map(props => {
                const note: FakeNoteData = {
                    uuid: uuid(), position: props.position ?? 0, duration: props.duration ?? 240, pitch: props.pitch ?? 60,
                    velocity: Math.fround(props.velocity ?? 0.8), cents: props.cents ?? 0, playCount: props.playCount ?? 1,
                }
                region.notes.push(note)
                return noteApi(region, note)
            })
        },
        remove() {unit.noteRegions = unit.noteRegions.filter(r => r !== region)},
    })
    const trackApi = (unit: FakeUnitData, track: FakeTrackData) => ({
        get audioUnit() {return unitApi(unit)},
        get uuid() {return track.uuid},
        get parameter() {return track.parameter},
        get target() {
            if (track.targetUuid === unit.uuid) {return unitApi(unit)}
            return targetOf(unit, track.targetUuid)?.api ?? null
        },
        get regions() {
            return [...track.regions].sort((a, b) => a.position - b.position).map(r => regionApi(unit, track, r))
        },
        addRegion(props: { position?: number; duration?: number; loopDuration?: number; label?: string }) {
            const position = props.position ?? 0
            const duration = props.duration ?? 3840
            if (position < 0) {throw new RangeError("position must not be negative")}
            if (track.regions.some(r => position < r.position + r.duration && r.position < position + duration)) {
                throw new Error("Region overlaps an existing region")
            }
            const region: FakeRegionData = {
                uuid: uuid(), position, duration, loopDuration: props.loopDuration ?? duration, loopOffset: 0,
                mute: false, label: props.label ?? "", hue: 0, events: [],
            }
            track.regions.push(region)
            return regionApi(unit, track, region)
        },
        remove() {unit.valueTracks = unit.valueTracks.filter(t => t !== track)},
    })
    /** A Sampler instrument: its fields live on the (clonable) data; the methods come from a proxy */
    const samplerApi = (data: Record<string, unknown>) => {
        const methods: Record<string, unknown> = {
            addZone(sample: { uuid: string; name?: string }, props: Record<string, unknown> = {}) {
                const zone = { sampleUuid: sample.uuid, sample: { uuid: sample.uuid, name: sample.name ?? "" }, ...props };
                (data.zones as unknown[]).push(zone)
                return zone
            },
            addModulation(source: number, target: number, amount: number) {
                const modulation = { source, target, amount };
                (data.modulations as unknown[]).push(modulation)
                return modulation
            },
        }
        return new Proxy(data, {
            get: (target, key) => typeof key === "string" && key in methods ? methods[key] : target[key as string],
            set: (target, key, value) => {target[key as string] = value; return true},
        })
    }
    /** Every uuid inside an effect (itself, its entries, their effects) */
    const insideOf = (effect: FakeEffectData): string[] =>
        [effect.uuid, ...(effect.entries ?? []).flatMap(entry => [entry.uuid, ...entry.effects.flatMap(insideOf)])]
    const newEffect = (key: string, props: Record<string, unknown>): FakeEffectData => {
        const { label, enabled, ...rest } = props
        return { uuid: uuid(), key, label: typeof label === "string" ? label : key, enabled: enabled !== false, props: rest, ...(key === "Composite" ? { entries: [] } : {}) }
    }
    const entryApi = (unit: FakeUnitData, composite: FakeEffectData, entry: FakeEntryData): unknown => ({
        get uuid() {return entry.uuid},
        get mute() {return entry.mute},
        set mute(value: boolean) {entry.mute = value},
        get composite() {return effectApi(unit, composite)},
        get audioEffects() {return entry.effects.map(e => effectApi(unit, e, entry))},
        addAudioEffect(key: string, props: Record<string, unknown> = {}) {
            const effect = newEffect(key, props)
            entry.effects.push(effect)
            return effectApi(unit, effect, entry)
        },
    })
    const effectApi = (unit: FakeUnitData, effect: FakeEffectData, parent?: FakeEntryData): unknown => ({
        get uuid() {return effect.uuid},
        get key() {return effect.key},
        get label() {return effect.label},
        get enabled() {return effect.enabled},
        set enabled(value: boolean) {effect.enabled = value},
        get props() {return effect.props},
        get audioUnit() {return unitApi(unit)},
        get entries() {return (effect.entries ?? []).map(entry => entryApi(unit, effect, entry))},
        addEntry(props: { mute?: boolean } = {}) {
            if (effect.entries === undefined) {throw new Error("Not a Composite")}
            const entry: FakeEntryData = { uuid: uuid(), mute: props.mute ?? false, effects: [] }
            effect.entries.push(entry)
            return entryApi(unit, effect, entry)
        },
        remove() {
            const ids = insideOf(effect)
            if (parent === undefined) {unit.effects = unit.effects.filter(e => e !== effect)} else {parent.effects = parent.effects.filter(e => e !== effect)}
            unit.valueTracks = unit.valueTracks.filter(t => !ids.includes(t.targetUuid))
        },
    })
    /** What a value track may target on a unit: an effect, a Composite entry, or an effect inside one */
    const targetOf = (unit: FakeUnitData, id: string): { key: string; api: unknown } | null => {
        for (const effect of unit.effects) {
            if (effect.uuid === id) {return { key: effect.key, api: effectApi(unit, effect) }}
            for (const entry of effect.entries ?? []) {
                if (entry.uuid === id) {return { key: "CompositeEntry", api: entryApi(unit, effect, entry) }}
                for (const inner of entry.effects) {if (inner.uuid === id) {return { key: inner.key, api: effectApi(unit, inner, entry) }}}
            }
        }
        return null
    }
    const unitApi = (unit: FakeUnitData) => ({
        get uuid() {return unit.uuid},
        get kind() {return unit.kind},
        get label() {return unit.label},
        get mute() {return unit.mute === true},
        set mute(value: boolean) {unit.mute = value},
        get volume() {return unit.volume ?? 0},
        set volume(value: number) {unit.volume = value},
        get panning() {return unit.panning ?? 0},
        set panning(value: number) {unit.panning = value},
        get audioEffects() {return unit.effects.map(e => effectApi(unit, e))},
        get valueTracks() {return unit.valueTracks.map(t => trackApi(unit, t))},
        get noteTracks() {return unit.noteRegions.length > 0 || unit.hasNoteTrack === true ? [noteTrackApi(unit)] : []},
        get instrument() {
            if (unit.instrument !== undefined && unit.instrument.key === "Sampler") {return samplerApi(unit.instrument)}
            if (unit.instrument !== undefined) {return unit.instrument}
            return unit.instrumentKey === undefined ? undefined : { key: unit.instrumentKey }
        },
        remove() {data.units = data.units.filter(u => u !== unit)},
        audioTracks: [],
        addAudioEffect(key: string, props: Record<string, unknown> = {}) {
            const effect = newEffect(key, props)
            unit.effects.push(effect)
            return effectApi(unit, effect)
        },
        valueTrack(target: { uuid: string }, parameter: string) {
            const track = unit.valueTracks.find(t => t.targetUuid === target.uuid && t.parameter === parameter)
            return track ? trackApi(unit, track) : null
        },
        addValueTrack(target: { uuid: string }, parameter: string) {
            const key = target.uuid === unit.uuid ? "AudioUnit" : targetOf(unit, target.uuid)?.key
            if (key === undefined || parameterSpec(key, parameter) === null) {
                throw new RangeError(`'${parameter}' cannot be automated`)
            }
            if (unit.valueTracks.some(t => t.targetUuid === target.uuid && t.parameter === parameter)) {
                throw new Error("The parameter is already automated")
            }
            const track: FakeTrackData = { uuid: uuid(), targetUuid: target.uuid, parameter, regions: [] }
            unit.valueTracks.push(track)
            return trackApi(unit, track)
        },
    })
    return {
        get name() {return data.name},
        get bpm() {return data.bpm},
        set bpm(value: number) {data.bpm = value},
        get timeSignature() {return data.timeSignature},
        set timeSignature(value: { numerator: number; denominator: number }) {data.timeSignature = { ...value }},
        addInstrumentUnit(key: string, props: { label?: string; volume?: number } = {}, instrumentProps: Record<string, unknown> = {}) {
            const instrument = key === "Sampler"
                ? { key, ...instrumentProps, oscillators: [], voices: 16, glide: 0, legato: false, ampEnvelope: { attack: 0.001, release: 0.25 },
                    lfos: [{ rate: 5, delay: 0, fade: 0 }, { rate: 0.5, delay: 0, fade: 0 }], zones: [], modulations: [] }
                : { key, ...instrumentProps, oscillators: [{ waveform: 2, volume: -6, octave: 0 }, { waveform: 2, volume: Number.NEGATIVE_INFINITY, octave: 0 }] }
            const unit: FakeUnitData = {
                uuid: uuid(), kind: "instrument", label: props.label ?? key, effects: [], valueTracks: [], noteRegions: [],
                hasNoteTrack: true, instrumentKey: key, volume: props.volume ?? 0, instrument,
            }
            data.units.push(unit)
            return unitApi(unit)
        },
        addMarker(props: { position?: number; label?: string } = {}) {
            const marker = { uuid: uuid(), position: props.position ?? 0, label: props.label ?? "" }
            data.markers = [...(data.markers ?? []), marker]
            return marker
        },
        get duration() {return data.duration},
        set duration(value: number) {data.duration = value},
        get loop() {
            data.loop ??= { enabled: false, from: 0, to: 3840 * 4 }
            return data.loop
        },
        get tempoTrack() {return { enabled: data.tempoEvents > 0, events: new Array(data.tempoEvents).fill({}) }},
        get audioUnits() {return data.units.map(unitApi)},
        get markers() {
            return (data.markers ?? []).map(m => ({ ...m, remove() {data.markers = (data.markers ?? []).filter(x => x !== m)} }))
        },
        findAudioUnit(label: string) {
            const unit = data.units.find(u => u.label === label)
            return unit ? unitApi(unit) : null
        },
        findByUuid: byUuid,
        async mixdown(options: { sampleRate?: number } = {}) {
            const sampleRate = options.sampleRate ?? 48000
            studio.duringMixdown?.()
            const frames = studio.renderer(clone(data), sampleRate)
            return { sampleRate, numberOfFrames: frames[0]?.length ?? 0, numberOfChannels: frames.length, frames }
        },
        openInStudio() {
            studio.beforeOpen?.()
            if (studio.revision !== revision) {return} // the studio changed meanwhile: silently not applied
            studio.data = clone(data)
            studio.revision++
            studio.applied++
        },
    }
}

/** Runs a template against a fake project the way openDAW's run_script would. */
export const runFakeScript = async (project: FakeProject, code: string): Promise<{ text: string; isError: boolean }> => {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
    try {
        const run = new AsyncFunction("openDAW", "PPQN", "ClassicWaveform", "AudioData", code)
        const value = await run(project.api(), { Quarter: 960, Bar: 3840 }, { sine: 0, triangle: 1, saw: 2, square: 3 }, FAKE_AUDIO_DATA)
        return { text: value === undefined ? "ok" : JSON.stringify(value), isError: false }
    } catch (error) {
        return { text: error instanceof Error ? `${error.name}: ${error.message}` : String(error), isError: true }
    }
}
