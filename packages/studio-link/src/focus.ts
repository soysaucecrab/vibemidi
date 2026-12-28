// Templates for what the user is looking at, and for switching a device on and off (before/after listening).

import { script, type StudioScript } from "./scripts.ts"
import type { StudioContext } from "./studio.ts"

export type FocusObject = {
    readonly kind: "region" | "note"
    readonly uuid: string
    /** Label of the unit (track) it belongs to */
    readonly unit: string | null
    /** Song positions in PPQN. Region positions are already song positions; note positions are made absolute */
    readonly from: number
    readonly to: number
}

export type FocusState = {
    readonly bpm: number
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly selection: readonly FocusObject[]
    /** Selected things that are neither regions nor notes (devices, tracks, ...) */
    readonly unresolved: number
    readonly editingRegion: FocusObject | null
    readonly loop: StudioContext["loop"]
}

/** Read-only. Turns get_context's uuids into tracks and song positions. */
export const focusScript = (context: StudioContext): StudioScript => script`
const C = ${{
    selection: context.selection.map(object => object.uuid),
    editingRegion: context.editingRegion?.uuid ?? null,
    loop: context.loop,
}}
const project = await openDAW.getProject()
const unitOf = region => region.track && region.track.audioUnit ? region.track.audioUnit.label : null
const asRegion = object => object && typeof object.position === "number" && typeof object.duration === "number" && object.track
    ? {kind: "region", uuid: object.uuid, unit: unitOf(object), from: object.position, to: object.position + object.duration}
    : null
let notes = null
const findNote = uuid => {
    if (notes === null) {
        notes = new Map()
        for (const unit of project.audioUnits) {
            for (const track of unit.noteTracks) {
                for (const region of track.regions) {
                    for (const event of region.events) {
                        const from = region.position + event.position
                        notes.set(event.uuid, {kind: "note", uuid: event.uuid, unit: unit.label, from, to: from + event.duration})
                    }
                }
            }
        }
    }
    return notes.get(uuid) ?? null
}
const resolve = uuid => asRegion(project.findByUuid(uuid)) ?? findNote(uuid)
const selection = C.selection.map(resolve)
return {
    bpm: project.bpm,
    timeSignature: {numerator: project.timeSignature.numerator, denominator: project.timeSignature.denominator},
    selection: selection.filter(object => object !== null),
    unresolved: selection.filter(object => object === null).length,
    editingRegion: C.editingRegion === null ? null : resolve(C.editingRegion),
    loop: C.loop
}`

export type DeviceState = { readonly uuid: string; readonly label: string; readonly enabled: boolean } | null

/** Switches a device on or off and opens the result in the studio. */
export const setDeviceEnabledScript = (uuid: string, enabled: boolean): StudioScript => script`
const project = await openDAW.getProject()
const device = project.findByUuid(${uuid})
if (!device || typeof device.enabled !== "boolean") {return {found: false}}
device.enabled = ${enabled}
project.openInStudio()
return {found: true}`

/** Read-only. A device's on/off state, or null when it does not exist. */
export const readDeviceScript = (uuid: string): StudioScript => script`
const project = await openDAW.getProject()
const device = project.findByUuid(${uuid})
return {device: device && typeof device.enabled === "boolean" ? {uuid: device.uuid, label: device.label, enabled: device.enabled} : null}`

export type SongUnit = {
    readonly label: string
    readonly kind: string
    readonly effects: readonly { readonly key: string; readonly label: string; readonly enabled: boolean }[]
    readonly noteRegions: number
}

export type SongSummary = {
    readonly name: string
    /** Timeline markers, e.g. "Verse 2", in song positions (PPQN) */
    readonly markers: readonly { readonly position: number; readonly label: string }[]
    readonly bpm: number
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly duration: number
    readonly tempoChanges: boolean
    readonly units: readonly SongUnit[]
}

/** Read-only. Song summary: tempo, meter, length, and every unit with its effects. */
export const songSummaryScript = (): StudioScript => script`
const project = await openDAW.getProject()
const tempo = project.tempoTrack
return {
    name: project.name,
    markers: (project.markers ?? []).map(marker => ({position: marker.position, label: marker.label})),
    bpm: project.bpm,
    timeSignature: {numerator: project.timeSignature.numerator, denominator: project.timeSignature.denominator},
    duration: project.duration,
    tempoChanges: Boolean(tempo && tempo.enabled && tempo.events.length > 0),
    units: project.audioUnits.map(unit => ({
        label: unit.label,
        kind: unit.kind,
        effects: unit.audioEffects.map(effect => ({key: effect.key, label: effect.label, enabled: effect.enabled})),
        noteRegions: unit.noteTracks.reduce((count, track) => count + track.regions.length, 0)
    }))
}`
