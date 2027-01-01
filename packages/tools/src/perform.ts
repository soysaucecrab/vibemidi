// perform: plays a bowed string line from plain MIDI (music-core performStrings): phrase dynamics, bowing joins,
// swells on long notes as a volume curve, small timing variation. Notes and curve are one edit with one revert.

import { performStrings, QUARTER, type Performance } from "@vibemidi/music-core"
import { readMixerScript, type MixerUnit, type Studio } from "@vibemidi/studio-link"
import { setAutomation } from "./set-automation.ts"
import { EditError, newEditId, type Edit } from "./shape-sound.ts"
import { rewriteNotes } from "./transform-notes.ts"

export type PerformRequest = { readonly track: string; readonly fromBar: number; readonly toBar: number; readonly amount?: number }

export type PerformResult = {
    readonly edit: Edit
    readonly amount: number
    readonly notes: number
    readonly changed: number
    readonly phrases: number
    readonly joined: number
    readonly swells: number
    /** Why the swells were not drawn, when they were not */
    readonly swellsSkipped?: string
}

export const DEFAULT_PERFORM_AMOUNT = 0.6

export const perform = async (studio: Studio, request: PerformRequest): Promise<PerformResult> => {
    const amount = request.amount ?? DEFAULT_PERFORM_AMOUNT
    if (!(amount > 0 && amount <= 1)) {throw new EditError("amount must be above 0 and at most 1")}
    let performance: Performance | null = null
    const notes = await rewriteNotes(studio, request, `perform at ${amount}`, "performance", (list, { meter, bpm }) => {
        performance = performStrings(list, { meter, bpm, amount })
        return performance.notes
    })
    const played = performance as Performance | null
    if (played === null) {throw new EditError("Nothing was performed")}
    let curve: Edit | null = null, swellsSkipped: string | undefined
    if (played.volume.length > 0) {
        const mixer = await studio.runScript(readMixerScript(request.track)) as MixerUnit
        await studio.endTask().catch(() => undefined)
        const rest = mixer.unit?.volume ?? 0
        const { meter, span } = notes.context
        const beat = (QUARTER * 4) / meter[1], bar = beat * meter[0]
        const points = played.volume.map(p => {
            const position = Math.min(Math.max(p.position, span.from), span.to)
            return { bar: Math.floor(position / bar) + 1, beat: (position % bar) / beat + 1, value: Math.round(Math.min(6, Math.max(-96, rest + p.db)) * 100) / 100 }
        })
        try {
            curve = (await setAutomation(studio, { track: request.track, target: "volume", fromBar: request.fromBar, toBar: request.toBar, points })).edit
        } catch (error) {
            if (!(error instanceof EditError)) {throw error}
            swellsSkipped = error.message
        }
    }
    const edit: Edit = {
        id: newEditId(),
        title: `perform ${request.track} bars ${request.fromBar}-${request.toBar}`,
        kind: "performance",
        range: notes.edit.range,
        ops: [...notes.edit.ops, ...(curve?.ops ?? [])],
        inverse: [...notes.edit.inverse, ...(curve?.inverse ?? [])],
    }
    return {
        edit, amount, notes: notes.before.notes, changed: notes.changed, phrases: played.phrases, joined: played.joined,
        swells: curve === null ? 0 : played.swells, ...(swellsSkipped === undefined ? {} : { swellsSkipped }),
    }
}
