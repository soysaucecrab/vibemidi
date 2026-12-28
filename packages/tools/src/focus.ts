// "Here": which bars and tracks the user means (SPEC 6.2), the song summary, and before/after switching.

import { barLength, type Meter } from "@vibemidi/music-core"
import {
    focusScript,
    readDeviceScript,
    setDeviceEnabledScript,
    songSummaryScript,
    type DeviceState,
    type FocusObject,
    type FocusState,
    type SongSummary,
    type Studio,
} from "@vibemidi/studio-link"
import { EditError, SilentFailureError, type Edit } from "./shape-sound.ts"

export type FocusSource = "selection" | "loop" | "editing-region" | "none"

export type Focus = {
    /** Which rule decided (SPEC 6.2 ②-④); "none" means ask the user */
    readonly source: FocusSource
    /** 1-based bars, both included. Null when source is "none" */
    readonly fromBar: number | null
    readonly toBar: number | null
    /** Tracks the focus names. Empty when it names none (a loop range alone) */
    readonly tracks: readonly string[]
    /** The track being edited, a hint when the focus names no track */
    readonly trackHint: string | null
    /** Selected things that are neither regions nor notes */
    readonly ignored: number
}

const barsOf = (from: number, to: number, meter: Meter): { fromBar: number; toBar: number } => {
    const bar = barLength(meter)
    const fromBar = Math.floor(from / bar) + 1
    return { fromBar, toBar: Math.max(fromBar, Math.ceil(to / bar)) }
}

const unique = (values: readonly (string | null)[]): string[] =>
    [...new Set(values.filter((value): value is string => value !== null))]

/** SPEC 6.2 without ①: selection, then an enabled loop, then the region open in the editor, else ask. */
export const resolveFocus = (state: FocusState): Focus => {
    const meter: Meter = [state.timeSignature.numerator, state.timeSignature.denominator]
    const trackHint = state.editingRegion?.unit ?? null
    const span = (objects: readonly FocusObject[]) => barsOf(
        Math.min(...objects.map(o => o.from)), Math.max(...objects.map(o => o.to)), meter)
    if (state.selection.length > 0) {
        return {
            source: "selection", ...span(state.selection), tracks: unique(state.selection.map(o => o.unit)),
            trackHint, ignored: state.unresolved,
        }
    }
    if (state.loop.enabled && state.loop.to > state.loop.from) {
        return { source: "loop", ...barsOf(state.loop.from, state.loop.to, meter), tracks: [], trackHint, ignored: state.unresolved }
    }
    if (state.editingRegion !== null) {
        return {
            source: "editing-region", ...span([state.editingRegion]), tracks: unique([state.editingRegion.unit]),
            trackHint, ignored: state.unresolved,
        }
    }
    return { source: "none", fromBar: null, toBar: null, tracks: [], trackHint, ignored: state.unresolved }
}

const closeRead = async (studio: Studio): Promise<void> => {
    await studio.endTask().catch(() => undefined)
}

export const getFocus = async (studio: Studio): Promise<Focus> => {
    try {
        const context = await studio.getContext()
        const state = await studio.runScript(focusScript(context)) as FocusState
        return resolveFocus(state)
    } finally {
        await closeRead(studio)
    }
}

export const getSong = async (studio: Studio): Promise<SongSummary> => {
    try {
        return await studio.runScript(songSummaryScript()) as SongSummary
    } finally {
        await closeRead(studio)
    }
}

/**
 * Before/after listening for a sound edit: switches the edit's devices off ("before") or on ("after").
 * A recipe's device holds every edit of that recipe on the track, so they switch together.
 */
export const compareEdit = async (studio: Studio, edit: Edit, state: "before" | "after"): Promise<DeviceState[]> => {
    const uuids = edit.targets?.deviceUuids ?? []
    if (uuids.length === 0) {throw new EditError("This edit has nothing to switch for comparison")}
    const enabled = state === "after"
    await studio.endTask()
    await studio.beginTask(`VibeMIDI: compare ${edit.title} (${state})`)
    try {
        const devices: DeviceState[] = []
        for (const uuid of uuids) {
            const result = await studio.runScript(setDeviceEnabledScript(uuid, enabled)) as { found: boolean }
            if (!result.found) {throw new EditError("A device of this edit is gone. Was it removed or undone?")}
            const { device } = await studio.runScript(readDeviceScript(uuid)) as { device: DeviceState }
            if (device === null || device.enabled !== enabled) {
                throw new SilentFailureError("openDAW did not switch the effect. Try again.")
            }
            devices.push(device)
        }
        return devices
    } finally {
        await studio.endTask().catch(() => undefined)
    }
}
