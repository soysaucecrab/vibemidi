// Templates for editing notes in place. Plans are made in TypeScript; these scripts delete the planned notes only
// when they still match what was read, add the new ones, and report the new uuids. Reverting uses the same script.

import { script, type StudioScript } from "./scripts.ts"

/** A note as stored in its region: position relative to the region */
export type EventSnapshot = {
    readonly uuid: string
    readonly position: number
    readonly duration: number
    readonly pitch: number
    readonly velocity: number
    readonly cents: number
    readonly playCount: number
}

export type EventSpec = Omit<EventSnapshot, "uuid">

export type RegionEvents = {
    readonly uuid: string
    readonly position: number
    readonly duration: number
    readonly loopDuration: number
    readonly loopOffset: number
    readonly label: string
    readonly events: readonly EventSnapshot[]
}

export type TrackEvents = {
    readonly timeSignature: { readonly numerator: number; readonly denominator: number }
    readonly bpm: number
    readonly duration: number
    readonly labels: readonly string[]
    readonly unitCount: number
    readonly unit: { readonly uuid: string; readonly instrument: string | null } | null
    readonly regions: readonly RegionEvents[]
}

const EVENT = script`
const snapshotEvent = event => ({
    uuid: event.uuid, position: event.position, duration: event.duration, pitch: event.pitch,
    velocity: event.velocity, cents: event.cents ?? 0, playCount: event.playCount ?? 1
})
const sameEvent = (event, snapshot) =>
    event.position === snapshot.position && event.duration === snapshot.duration && event.pitch === snapshot.pitch
    && Math.abs(event.velocity - snapshot.velocity) < 1e-4 && (event.cents ?? 0) === snapshot.cents`

/** Read-only. Every note region of one unit with its notes, in region positions. */
export const readTrackEventsScript = (unitLabel: string): StudioScript => script`
const LABEL = ${unitLabel}
${EVENT}
const project = await openDAW.getProject()
const units = project.audioUnits.filter(unit => unit.label === LABEL)
const base = {
    timeSignature: {numerator: project.timeSignature.numerator, denominator: project.timeSignature.denominator},
    bpm: project.bpm,
    duration: project.duration,
    labels: project.audioUnits.map(unit => unit.label),
    unitCount: units.length, unit: null, regions: []
}
if (units.length !== 1) {return base}
const unit = units[0]
const regions = []
for (const track of unit.noteTracks) {
    for (const region of track.regions) {
        regions.push({uuid: region.uuid, position: region.position, duration: region.duration,
            loopDuration: region.loopDuration, loopOffset: region.loopOffset, label: region.label ?? "", events: region.events.map(snapshotEvent)})
    }
}
const instrument = unit.instrument && typeof unit.instrument.key === "string" ? unit.instrument.key : null
return {...base, unit: {uuid: unit.uuid, instrument}, regions}`

export type RegionChange = {
    readonly regionUuid: string
    /** Notes to delete. Each must still match, or nothing is applied */
    readonly remove: readonly EventSnapshot[]
    readonly add: readonly EventSpec[]
}

export type ApplyNotesResult =
    | { readonly applied: true; readonly added: readonly (readonly string[])[]; readonly removed: readonly (readonly string[])[] }
    | { readonly applied: false; readonly reason: "region-missing" | "changed"; readonly uuid: string }

/** Deletes and adds notes region by region in one script, then opens the result in the studio. */
export const applyNoteChangesScript = (changes: readonly RegionChange[]): StudioScript => script`
const CHANGES = ${changes}
${EVENT}
const project = await openDAW.getProject()
const plans = []
for (const change of CHANGES) {
    const region = project.findByUuid(change.regionUuid)
    if (!region || !region.events) {return {applied: false, reason: "region-missing", uuid: change.regionUuid}}
    const doomed = []
    for (const snapshot of change.remove) {
        // a revert may find a note re-added under a new uuid: same content counts as untouched
        const event = region.events.find(e => e.uuid === snapshot.uuid) ?? region.events.find(e => !doomed.includes(e) && sameEvent(e, snapshot))
        if (!event || !sameEvent(event, snapshot)) {return {applied: false, reason: "changed", uuid: snapshot.uuid}}
        doomed.push(event)
    }
    plans.push({region, doomed, add: change.add})
}
const removed = plans.map(plan => {
    const ids = plan.doomed.map(event => event.uuid)
    for (const event of plan.doomed) {event.remove()}
    return ids
})
const added = plans.map(plan => plan.add.length === 0 ? [] : plan.region.addEvents(plan.add).map(event => event.uuid))
project.openInStudio()
return {applied: true, added, removed}`

/** Read-only. Current notes of the given regions, null for a region that is gone. */
export const readRegionEventsScript = (regionUuids: readonly string[]): StudioScript => script`
const UUIDS = ${regionUuids}
${EVENT}
const project = await openDAW.getProject()
return {regions: UUIDS.map(uuid => {
    const region = project.findByUuid(uuid)
    return region && region.events ? region.events.map(snapshotEvent) : null
})}`
