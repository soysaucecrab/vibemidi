// measure, set_mixer and add_track (SPEC 6.1).

import { barLength, MULTISAMPLE_FAMILIES, parseFamily, planZones, ppqnToSeconds, type FamilyId, type MultisampleFamily } from "@vibemidi/music-core"
import {
    addSamplerScript, addTrackScript, INSTRUMENT_PATCHES, listSamplesScript, type AddSamplerResult, type StudioSample, measureRangeScript, measureTracksScript, type TrackLevels, readMixerScript, readNotesScript, removeTrackScript, setMixerScript,
    type AddTrackResult, type Levels, type MeasureRangeResult, type MixerState, type MixerUnit, type PatchName, type ReadNotesResult,
    type RemoveTrackResult, type SetMixerResult, type Studio,
} from "@vibemidi/studio-link"
import { importFamily, measureCents } from "./samples.ts"
import { EditError, newEditId, SilentFailureError, type Edit } from "./shape-sound.ts"

const withTask = async <T>(studio: Studio, title: string, work: () => Promise<T>): Promise<T> => {
    await studio.endTask()
    await studio.beginTask(title)
    try {
        return await work()
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

const readUnit = async (studio: Studio, track: string): Promise<MixerState & { uuid: string }> => {
    const state = await studio.runScript(readMixerScript(track)) as MixerUnit
    await studio.endTask().catch(() => undefined)
    if (state.count === 0) {throw new EditError(`No track named "${track}". Tracks: ${state.labels.join(", ")}`)}
    if (state.count > 1 || state.unit === null) {throw new EditError(`${state.count} tracks are named "${track}". Rename one so the request is clear.`)}
    return state.unit
}

export type MeasureRequest = { readonly fromBar: number; readonly toBar: number; readonly track?: string }
export type MeasureResult = { readonly fromBar: number; readonly toBar: number; readonly track: string | null; readonly levels: Levels }

/** Renders the bars (one track alone, or the mix) and measures them. Changes nothing. */
export const measureRange = async (studio: Studio, request: MeasureRequest): Promise<MeasureResult> => {
    if (request.toBar < request.fromBar) {throw new EditError("to_bar must not be before from_bar")}
    const song = await studio.runScript(readNotesScript({ units: [], from: 0, to: 0, limit: 0 })) as ReadNotesResult
    await studio.endTask().catch(() => undefined)
    const bar = barLength([song.timeSignature.numerator, song.timeSignature.denominator])
    const from = (request.fromBar - 1) * bar, to = request.toBar * bar
    const solo = request.track === undefined ? null : (await readUnit(studio, request.track)).uuid
    const result = await studio.runScript(measureRangeScript({
        fromSeconds: ppqnToSeconds(from, song.bpm), toSeconds: ppqnToSeconds(to, song.bpm), renderUntil: to, soloUuid: solo,
    }), { timeoutMs: 180_000 }) as MeasureRangeResult
    await studio.endTask().catch(() => undefined)
    return { fromBar: request.fromBar, toBar: request.toBar, track: request.track ?? null, levels: result.levels }
}

/** A track this much louder than the next loudest one may bury the others (SPEC 9 regression 4: a bell drowned the organ). */
export const BURY_DB = 12

/** Each instrument track's level alone over bars, loudest first. */
export const trackBalance = async (studio: Studio, fromBar: number, toBar?: number): Promise<{ label: string; rmsDb: number | null }[]> => {
    const song = await studio.runScript(readNotesScript({ units: [], from: 0, to: 0, limit: 0 })) as ReadNotesResult
    await studio.endTask().catch(() => undefined)
    const bar = barLength([song.timeSignature.numerator, song.timeSignature.denominator])
    const from = (fromBar - 1) * bar, to = toBar === undefined ? song.duration : toBar * bar
    const result = await studio.runScript(measureTracksScript({ fromSeconds: ppqnToSeconds(from, song.bpm), toSeconds: ppqnToSeconds(to, song.bpm), renderUntil: to }), { timeoutMs: 300_000 }) as { tracks: TrackLevels[] }
    await studio.endTask().catch(() => undefined)
    return result.tracks.map(t => ({ label: t.label, rmsDb: t.levels.rmsDb })).sort((a, b) => (b.rmsDb ?? -Infinity) - (a.rmsDb ?? -Infinity))
}

/** Says so when the edited track stands far above every other track. */
export const balanceNotes = (tracks: readonly { label: string; rmsDb: number | null }[], edited: string): string[] => {
    const mine = tracks.find(t => t.label === edited)?.rmsDb
    const others = tracks.filter(t => t.label !== edited && t.rmsDb !== null)
    const next = others[0]
    if (mine === undefined || mine === null || next === undefined || next.rmsDb === null) {return []}
    const gap = mine - next.rmsDb
    return gap >= BURY_DB ? [`${edited} is now ${gap.toFixed(1)} dB louder than the next loudest track (${next.label}): the other tracks may be buried.`] : []
}

export type MixerRequest = { readonly track: string; readonly volume?: number; readonly panning?: number; readonly mute?: boolean }

/** Sets a track's volume (dB), pan (-1..1) or mute, as one undo step, read back. */
export const setMixer = async (studio: Studio, request: MixerRequest): Promise<{ edit: Edit; before: MixerState; after: MixerState; notes: string[] }> => {
    if (request.volume === undefined && request.panning === undefined && request.mute === undefined) {throw new EditError("Give volume, panning or mute")}
    if (request.volume !== undefined && !(request.volume >= -96 && request.volume <= 6)) {throw new EditError("volume must be between -96 and 6 dB")}
    if (request.panning !== undefined && !(request.panning >= -1 && request.panning <= 1)) {throw new EditError("panning must be between -1 and 1")}
    const unit = await readUnit(studio, request.track)
    const before: MixerState = { volume: unit.volume, panning: unit.panning, mute: unit.mute }
    const set: Partial<MixerState> = {
        ...(request.volume === undefined ? {} : { volume: request.volume }),
        ...(request.panning === undefined ? {} : { panning: request.panning }),
        ...(request.mute === undefined ? {} : { mute: request.mute }),
    }
    const after: MixerState = { ...before, ...set }
    const title = `mixer ${request.track}`
    await applyMixer(studio, `VibeMIDI: ${title}`, unit.uuid, before, set, request.track)
    // louder, or unmuted: check that it does not bury the rest
    const notes = (set.volume !== undefined && set.volume > before.volume) || (set.mute === false && before.mute)
        ? balanceNotes(await trackBalance(studio, 1), request.track) : []
    const edit: Edit = {
        id: newEditId(), title, kind: "sound", range: { from: 0, to: 0, track: request.track },
        ops: [{ op: "mixer.set", params: { uuid: unit.uuid, track: request.track, expect: before, set } }],
        inverse: [{ op: "mixer.set", params: { uuid: unit.uuid, track: request.track, expect: after, set: before } }],
    }
    return { edit, before, after, notes }
}

export const applyMixer = async (studio: Studio, title: string, uuid: string, expect: MixerState, set: Partial<MixerState>, track: string): Promise<void> => {
    await withTask(studio, title, async () => {
        const result = await studio.runScript(setMixerScript({ uuid, expect, set })) as SetMixerResult
        if (!result.applied) {
            throw new EditError(result.reason === "changed" ? `"${track}" was changed in the meantime. Nothing was changed; try again.` : `"${track}" is gone.`)
        }
    })
    const back = await readUnit(studio, track)
    const want = { ...expect, ...set }
    if (Math.abs(back.volume - want.volume) > 1e-3 || Math.abs(back.panning - want.panning) > 1e-3 || back.mute !== want.mute) {
        throw new SilentFailureError("openDAW did not apply the mixer change. Check the project and try again.", back)
    }
}

export type AddTrackRequest = { readonly name: string; readonly instrument: PatchName | FamilyId }

/** Instruments add_track knows: synth patches, and recorded multi-sample families from the studio's stock samples */
export const TRACK_INSTRUMENTS = [...Object.keys(INSTRUMENT_PATCHES), ...Object.keys(MULTISAMPLE_FAMILIES)] as (PatchName | FamilyId)[]

/** A Sampler track playing one recorded family, importing the family's downloaded recordings first when needed. */
const addSampled = async (studio: Studio, title: string, name: string, id: FamilyId): Promise<{ uuid: string; zones: number; imported: number }> => {
    const family: MultisampleFamily = MULTISAMPLE_FAMILIES[id]
    const imported = family.source === undefined ? 0 : (await importFamily(studio, id)).added
    const list = await studio.runScript(listSamplesScript(), { timeoutMs: 60_000 }) as { samples: StudioSample[] }
    await studio.endTask().catch(() => undefined)
    const zones = planZones(parseFamily(list.samples, family), family.stretch, {
        ...(family.loop === undefined ? {} : { loop: family.loop }),
        ...(family.source === undefined ? {} : { cents: measureCents(id) }),
    })
    if (zones.length === 0) {throw new EditError(`The studio has no samples for "${id}" (${family.en}).`)}
    const result = await withTask(studio, `VibeMIDI: ${title}`, async () => studio.runScript(addSamplerScript({
        label: name, volume: family.volume, ...(family.source === undefined ? {} : { instrumentVolume: 0 }), amp: family.amp, reverb: { decay: 0.7, wet: family.source === undefined ? -14 : -20 },
        ...(family.voices === undefined ? {} : { voices: family.voices }),
        zones: zones.map(({ sampleName: _name, ...zone }) => zone),
    }), { timeoutMs: 60_000 }) as Promise<AddSamplerResult>)
    if (!result.added) {throw new EditError(result.reason === "exists" ? `A track named "${name}" already exists.` : `A sample went missing (${result.detail}).`)}
    if (result.zones !== zones.length) {throw new SilentFailureError(`openDAW took ${result.zones} of ${zones.length} sample zones.`)}
    if (result.mismatched > 0) {throw new SilentFailureError(`openDAW changed the settings of ${result.mismatched} sample zones. Undo the new track in openDAW.`)}
    return { ...result, imported }
}

/** Adds an empty instrument track. Its inverse removes it again, only while nothing was put on it. */
export const addTrack = async (studio: Studio, request: AddTrackRequest): Promise<{ edit: Edit; uuid: string; zones?: number; imported?: number }> => {
    if (!TRACK_INSTRUMENTS.includes(request.instrument)) {throw new EditError(`Unknown instrument "${request.instrument}". Known: ${TRACK_INSTRUMENTS.join(", ")}`)}
    const title = `add track ${request.name}`
    if (request.instrument in MULTISAMPLE_FAMILIES) {
        const sampled = await addSampled(studio, title, request.name, request.instrument as FamilyId)
        const back = await readUnit(studio, request.name)
        if (back.uuid !== sampled.uuid) {throw new SilentFailureError("openDAW did not add the track. Check the project and try again.")}
        const edit: Edit = {
            id: newEditId(), title, kind: "structure", range: { from: 0, to: 0, track: request.name },
            ops: [{ op: "track.add", params: { label: request.name, patch: request.instrument } }],
            inverse: [{ op: "track.remove", params: { uuid: sampled.uuid, label: request.name } }],
        }
        return { edit, uuid: sampled.uuid, zones: sampled.zones, imported: sampled.imported }
    }
    const result = await withTask(studio, `VibeMIDI: ${title}`, async () => studio.runScript(addTrackScript({ label: request.name, patch: request.instrument as PatchName })) as Promise<AddTrackResult>)
    if (!result.added) {throw new EditError(`A track named "${request.name}" already exists.`)}
    const back = await readUnit(studio, request.name)
    if (back.uuid !== result.uuid) {throw new SilentFailureError("openDAW did not add the track. Check the project and try again.")}
    const edit: Edit = {
        id: newEditId(), title, kind: "structure", range: { from: 0, to: 0, track: request.name },
        ops: [{ op: "track.add", params: { label: request.name, patch: request.instrument } }],
        inverse: [{ op: "track.remove", params: { uuid: result.uuid, label: request.name } }],
    }
    return { edit, uuid: result.uuid }
}

export const removeTrack = async (studio: Studio, title: string, uuid: string, label: string): Promise<void> => {
    const result = await withTask(studio, `VibeMIDI: revert ${title}`, async () => studio.runScript(removeTrackScript(uuid)) as Promise<RemoveTrackResult>)
    if (!result.removed) {
        throw new EditError(result.reason === "in-use" ? `Not reverted: "${label}" has music on it now. Delete it in openDAW if you mean to.` : `"${label}" is gone already.`)
    }
}
