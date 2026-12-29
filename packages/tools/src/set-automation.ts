// set_automation (SPEC 6.1): draws an automation curve over bars from points the model gives, on a track's volume or
// pan or on a parameter of one of its devices. One undo step; the inverse is the recipes' automation revert.

import { barSpan, QUARTER, type Meter } from "@vibemidi/music-core"
import {
    parameterSpec, PARAMETERS, readAutomationTargetsScript, readNotesScript, readRegionsScript, toAutomation, writePointsScript,
    type AutomationTargets, type PointsResult, type ReadNotesResult, type ReadRegionsResult, type RegionSnapshot, type Studio,
} from "@vibemidi/studio-link"
import { EditError, newEditId, SilentFailureError, type Edit } from "./shape-sound.ts"

export type PointInput = { readonly bar: number; readonly beat: number; readonly value: number }

export type SetAutomationRequest = {
    readonly track: string
    /** "volume" or "panning" of the track, or a device label with `parameter` */
    readonly target: string
    readonly parameter?: string
    readonly fromBar: number
    readonly toBar: number
    readonly points: readonly PointInput[]
}

const LABEL = "VibeMIDI: automation"

const withTask = async <T>(studio: Studio, title: string, work: () => Promise<T>): Promise<T> => {
    await studio.endTask()
    await studio.beginTask(title)
    try {
        return await work()
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}

export const setAutomation = async (studio: Studio, request: SetAutomationRequest): Promise<{ edit: Edit; points: number; unit: string }> => {
    if (request.toBar < request.fromBar) {throw new EditError("to_bar must not be before from_bar")}
    if (request.points.length === 0) {throw new EditError("Give at least one point")}
    const song = await studio.runScript(readNotesScript({ units: [], from: 0, to: 0, limit: 0 })) as ReadNotesResult
    const targets = await studio.runScript(readAutomationTargetsScript(request.track)) as AutomationTargets
    await studio.endTask().catch(() => undefined)
    if (targets.count === 0) {throw new EditError(`No track named "${request.track}". Tracks: ${targets.labels.join(", ")}`)}
    if (targets.count > 1 || targets.unit === null) {throw new EditError(`${targets.count} tracks are named "${request.track}".`)}
    // what to automate, and how its values map to automation
    let deviceUuid: string | null = null, key: string, parameter: string
    if (request.target === "volume" || request.target === "panning") {
        key = "AudioUnit"
        parameter = request.target
    } else {
        const matches = targets.unit.devices.filter(d => d.label === request.target)
        if (matches.length !== 1) {
            throw new EditError(`"${request.track}" has ${matches.length === 0 ? "no" : matches.length} devices labelled "${request.target}". Devices: ${targets.unit.devices.map(d => `${d.label} (${d.key})`).join(", ") || "none"}`)
        }
        const device = matches[0] as { readonly uuid: string; readonly key: string; readonly label: string }
        deviceUuid = device.uuid
        key = device.key
        if (request.parameter === undefined) {throw new EditError(`Name the parameter of ${device.label}. Known: ${Object.keys(PARAMETERS[key] ?? {}).join(", ") || "none"}`)}
        parameter = request.parameter
    }
    const spec = parameterSpec(key, parameter)
    if (spec === null) {throw new EditError(`${key} ${parameter} cannot be automated by VibeMIDI. Known: ${Object.keys(PARAMETERS[key] ?? {}).join(", ") || "none"}`)}
    const meter: Meter = [song.timeSignature.numerator, song.timeSignature.denominator]
    let span
    try {span = barSpan(request.fromBar, request.toBar, meter)} catch (error) {throw new EditError((error as Error).message)}
    const beat = QUARTER * 4 / meter[1]
    const bar = beat * meter[0]
    const problems: string[] = []
    const events = [...request.points].map((p, i) => {
        const position = Math.round((p.bar - 1) * bar + (p.beat - 1) * beat) - span.from
        const value = toAutomation(spec.mapping, p.value)
        if (position < 0 || position > span.to - span.from) {problems.push(`point ${i + 1}: bar ${p.bar} beat ${p.beat} is outside bars ${request.fromBar}-${request.toBar}`)}
        const { min, max } = spec.mapping
        if (!(p.value >= min && p.value <= max)) {problems.push(`point ${i + 1}: ${p.value} ${spec.unit} is outside what ${parameter} can take (${min} to ${max})`)}
        return { position, value: Math.min(1, Math.max(0, value)) }
    }).sort((a, b) => a.position - b.position)
    if (problems.length > 0) {throw new EditError(`Not written:\n- ${problems.join("\n- ")}`)}
    const title = `automation ${request.track} ${request.target}${request.parameter === undefined ? "" : ` ${request.parameter}`} bars ${request.fromBar}-${request.toBar}`
    const params = { unitUuid: targets.unit.uuid, deviceUuid, parameter, from: span.from, to: span.to, label: LABEL, events }
    const result = await withTask(studio, `VibeMIDI: ${title}`, async () => {
        const written = await studio.runScript(writePointsScript(params)) as PointsResult
        if (!written.written) {
            throw new EditError(written.reason === "occupied"
                ? `${parameter} on "${request.track}" already has automation in bars ${request.fromBar}-${request.toBar}. Choose other bars or remove it in openDAW first.`
                : `"${request.track}" changed in the meantime; try again.`)
        }
        const back = await studio.runScript(readRegionsScript([written.region])) as ReadRegionsResult
        const region = back.regions[0]
        if (region === null || region === undefined || region.events.length !== events.length
            || !region.events.every((e, i) => e.position === events[i]?.position && Math.abs(e.value - (events[i]?.value ?? -1)) < 1e-6)) {
            throw new SilentFailureError("openDAW did not take the automation. Check the project and try again.", back)
        }
        return { written, region: region as RegionSnapshot }
    })
    const edit: Edit = {
        id: newEditId(), title, kind: "sound", range: { from: span.from, to: span.to, track: request.track },
        ops: [{ op: "automation.apply", params: { unitUuid: targets.unit.uuid, devices: [], lanes: [] } }],
        inverse: [{ op: "automation.revert", params: {
            lanes: [{ trackUuid: result.written.trackUuid, remove: [result.region], restore: result.written.replaced, removeTrackIfEmpty: result.written.created }],
            removeDevices: [],
        } }],
    }
    return { edit, points: events.length, unit: spec.unit }
}
