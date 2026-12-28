import { ToolError, UnexpectedResultError } from "./errors.ts"
import type { ToolResult } from "./protocol.ts"
import type { StudioScript } from "./scripts.ts"
import type { CallOptions, ToolCaller } from "./server.ts"

export type StudioObject = { readonly type: string; readonly uuid: string }

/** What get_context returns. Positions are PPQN (quarter note = 960). */
export type StudioContext = {
    readonly project: string | null
    readonly editingDevice: StudioObject | null
    readonly editingRegion: StudioObject | null
    readonly selection: readonly StudioObject[]
    readonly playhead: number
    readonly loop: { readonly enabled: boolean; readonly from: number; readonly to: number }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const isObjectRef = (value: unknown): value is StudioObject =>
    isRecord(value) && typeof value.type === "string" && typeof value.uuid === "string"

const isNullableRef = (value: unknown): value is StudioObject | null => value === null || isObjectRef(value)

export const parseContext = (text: string): StudioContext | null => {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        return null
    }
    if (!isRecord(value)) {return null}
    const { project, editingDevice, editingRegion, selection, playhead, loop } = value
    if (project !== null && typeof project !== "string") {return null}
    if (!isNullableRef(editingDevice) || !isNullableRef(editingRegion)) {return null}
    if (!Array.isArray(selection) || !selection.every(isObjectRef)) {return null}
    if (typeof playhead !== "number") {return null}
    if (!isRecord(loop) || typeof loop.enabled !== "boolean" || typeof loop.from !== "number"
        || typeof loop.to !== "number") {return null}
    return {
        project,
        editingDevice,
        editingRegion,
        selection,
        playhead,
        loop: { enabled: loop.enabled, from: loop.from, to: loop.to },
    }
}

/**
 * run_script answers with the script's return value as JSON, or the bare text "ok" when it returned nothing.
 * Returns undefined for "ok".
 */
export const parseScriptResult = (text: string): unknown => {
    try {
        return JSON.parse(text)
    } catch {
        if (text === "ok") {return undefined}
        throw new UnexpectedResultError("run_script", text)
    }
}

/**
 * Typed access to openDAW's five tools. Calls go out one at a time: openDAW runs scripts concurrently, and a
 * script's openInStudio is dropped when another script changed the project meanwhile (docs/findings.md).
 */
export class Studio {
    readonly #caller: ToolCaller
    #queue: Promise<unknown> = Promise.resolve()

    constructor(caller: ToolCaller) {
        this.#caller = caller
    }

    async #ok(name: string, args: Readonly<Record<string, unknown>>, options?: CallOptions): Promise<string> {
        const turn = this.#queue.then(() => this.#caller.call(name, args, options))
        this.#queue = turn.catch(() => undefined)
        const result: ToolResult = await turn
        if (result.isError) {throw new ToolError(name, result.text)}
        return result.text
    }

    async getContext(options?: CallOptions): Promise<StudioContext> {
        const text = await this.#ok("get_context", {}, options)
        const context = parseContext(text)
        if (context === null) {throw new UnexpectedResultError("get_context", text)}
        return context
    }

    async getApi(part: number, options?: CallOptions): Promise<string> {
        return this.#ok("get_api", { part }, options)
    }

    async runScript(script: StudioScript, options?: CallOptions): Promise<unknown> {
        return parseScriptResult(await this.#ok("run_script", { code: script.code }, options))
    }

    async beginTask(title: string, options?: CallOptions): Promise<void> {
        await this.#ok("begin_task", { title }, options)
    }

    async endTask(options?: CallOptions): Promise<void> {
        await this.#ok("end_task", {}, options)
    }
}
