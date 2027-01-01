// perform: plays a bowed string line from plain MIDI (music-core performStrings): phrase dynamics, bowing joins,
// swells on long notes as a volume curve, small timing variation. On a recorded violin, short and detached notes move
// to a spiccato track made next to it. Everything is one edit with one revert.

import { barSpan, familyOf, performStrings, QUARTER, shortNotes, type EditableNote, type Performance } from "@vibemidi/music-core"
import { readMixerScript, samplerSamplesScript, type MixerUnit, type SamplerSamples, type Studio } from "@vibemidi/studio-link"
import { addTrack, applyMixer } from "./mixer.ts"
import { setAutomation } from "./set-automation.ts"
import { EditError, newEditId, revertEdit, type Edit } from "./shape-sound.ts"
import { rewriteNotes } from "./transform-notes.ts"
import { writeNotesInBars } from "./write-notes.ts"

export type PerformRequest = {
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly amount?: number
    /** Move short notes of a recorded violin to a spiccato track (default true) */
    readonly spiccato?: boolean
}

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
    /** Short notes moved to the spiccato track, and its name */
    readonly spiccato?: { readonly track: string; readonly notes: number; readonly created: boolean }
}

export const DEFAULT_PERFORM_AMOUNT = 0.6

/** Name of the spiccato track made next to a violin track */
export const spiccatoTrackName = (track: string): string => `${track} 튕기기`

const familyOfTrack = async (studio: Studio, track: string) => {
    const read = await studio.runScript(samplerSamplesScript(track)) as SamplerSamples
    await studio.endTask().catch(() => undefined)
    return read.count === 1 ? familyOf(read.samples) : null
}

export const perform = async (studio: Studio, request: PerformRequest): Promise<PerformResult> => {
    const amount = request.amount ?? DEFAULT_PERFORM_AMOUNT
    if (!(amount > 0 && amount <= 1)) {throw new EditError("amount must be above 0 and at most 1")}
    const violin = request.spiccato !== false && await familyOfTrack(studio, request.track) === "violin"
    let performance: Performance | null = null
    let moved: EditableNote[] = []
    const notes = await rewriteNotes(studio, request, `perform at ${amount}`, "performance", (list, { meter, bpm }) => {
        const short = violin ? shortNotes(list, bpm) : new Set<string>()
        performance = performStrings(list, { meter, bpm, amount, short })
        moved = performance.notes.filter(n => short.has(n.id))
        return performance.notes.filter(n => !short.has(n.id))
    })
    const played = performance as Performance | null
    if (played === null) {throw new EditError("Nothing was performed")}
    const parts: Edit[] = [notes.edit]
    const { meter, span } = notes.context
    const beat = (QUARTER * 4) / meter[1], bar = beat * meter[0]
    let swellsSkipped: string | undefined
    let spiccato: PerformResult["spiccato"]
    const mixer = await studio.runScript(readMixerScript(request.track)) as MixerUnit
    await studio.endTask().catch(() => undefined)
    if (played.volume.length > 0) {
        const rest = mixer.unit?.volume ?? 0
        const points = played.volume.map(p => {
            const position = Math.min(Math.max(p.position, span.from), span.to)
            return { bar: Math.floor(position / bar) + 1, beat: (position % bar) / beat + 1, value: Math.round(Math.min(6, Math.max(-96, rest + p.db)) * 100) / 100 }
        })
        try {
            parts.push((await setAutomation(studio, { track: request.track, target: "volume", fromBar: request.fromBar, toBar: request.toBar, points })).edit)
        } catch (error) {
            if (!(error instanceof EditError)) {throw error}
            swellsSkipped = error.message
        }
    }
    if (moved.length > 0) {
        const name = spiccatoTrackName(request.track)
        try {
            const existing = await familyOfTrack(studio, name)
            let created = false
            if (existing === null) {
                const added = await addTrack(studio, { name, instrument: "violin-spiccato" })
                parts.push(added.edit)
                created = true
                if (mixer.unit !== null && mixer.unit.volume !== 0) {
                    await applyMixer(studio, `VibeMIDI: ${name} volume`, added.uuid, { volume: 0, panning: 0, mute: false }, { volume: mixer.unit.volume }, name)
                }
            } else if (existing !== "violin-spiccato") {
                throw new EditError(`A track named "${name}" exists and is not a recorded spiccato violin.`)
            }
            parts.push(await writeNotesInBars(studio, {
                track: name, span: barSpan(request.fromBar, request.toBar, meter), bars: `${request.fromBar}-${request.toBar}`,
                // like the notes that stay, a moved note keeps inside the bars (the timing variation can nudge a downbeat earlier)
                notes: moved.map(n => {
                    const start = Math.min(Math.max(n.start, span.from), span.to - 1)
                    return { start, duration: Math.max(1, Math.min(n.duration, span.to - start)), pitch: n.pitch, velocity: n.velocity }
                }),
                replace: false, title: `spiccato ${request.track} bars ${request.fromBar}-${request.toBar}`, regionLabel: "VibeMIDI: spiccato",
            }))
            spiccato = { track: name, notes: moved.length, created }
        } catch (error) {
            if (!(error instanceof EditError)) {throw error}
            // keep the line whole: put the short notes back on the violin track
            for (const part of [...parts].reverse()) {await revertEdit(studio, part)}
            throw new EditError(`The short notes could not go to a spiccato track, so nothing was changed: ${error.message} `
                + "Try again with spiccato off to keep every note on the violin track.")
        }
    }
    const edit: Edit = {
        id: newEditId(),
        title: `perform ${request.track} bars ${request.fromBar}-${request.toBar}`,
        kind: "performance",
        range: notes.edit.range,
        ops: parts.flatMap(p => p.ops),
        inverse: parts.flatMap(p => p.inverse),
        parts,
    }
    return {
        edit, amount, notes: notes.before.notes, changed: notes.changed, phrases: played.phrases, joined: played.joined,
        swells: parts.some(p => p.ops.some(op => op.op === "automation.apply")) ? played.swells : 0,
        ...(swellsSkipped === undefined ? {} : { swellsSkipped }),
        ...(spiccato === undefined ? {} : { spiccato }),
    }
}
