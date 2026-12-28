// A stand-in for openDAW's AgentConnection, for tests. It mirrors the behaviour read from
// packages/app/studio/src/script/AgentConnection.ts (a5a682c): implicit tasks, begin_task renaming an
// open task, cancel blocking run_script only, and silently dropping malformed calls.

import { WebSocket } from "ws"
import { CANCELLED_MESSAGE, type StudioTool, type ToolResult } from "../protocol.ts"
import type { StudioContext } from "../studio.ts"
import { runFakeScript, type FakeProject } from "./fake-project.ts"

export const FAKE_TOOLS: readonly StudioTool[] = [
    { name: "get_api", description: "Returns one part of the openDAW scripting API.", inputSchema: { type: "object", properties: { part: { type: "integer", minimum: 1 } }, required: ["part"] } },
    { name: "run_script", description: "Runs JavaScript in the connected openDAW studio.", inputSchema: { type: "object", properties: { code: { type: "string" } }, required: ["code"] } },
    { name: "begin_task", description: "Tells the studio you start working on a request.", inputSchema: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } },
    { name: "end_task", description: "Tells the studio you finished the request.", inputSchema: { type: "object", properties: {} } },
    { name: "get_context", description: "Returns what the user focuses in the studio right now.", inputSchema: { type: "object", properties: {} } },
]

export const EMPTY_CONTEXT: StudioContext = {
    project: null,
    editingDevice: null,
    editingRegion: null,
    selection: [],
    playhead: 0,
    loop: { enabled: false, from: 0, to: 0 },
}

export type FakeCall = { readonly id: unknown; readonly name: string; readonly arguments: unknown }

/** Returns the result, or null to never answer (like a hung studio). */
export type ScriptHandler = (code: string) => ToolResult | null | Promise<ToolResult | null>

export type FakeStudioOptions = {
    readonly origin?: string | null
    readonly tools?: readonly StudioTool[]
    readonly instructions?: string
    readonly context?: StudioContext
    readonly apiParts?: readonly string[]
    readonly runScript?: ScriptHandler
    /** Run scripts against this fake project model when no runScript handler is given */
    readonly project?: FakeProject
    /** Send the {type:"agent"} message on open, as openDAW does. Default true. */
    readonly announce?: boolean
}

type Task = { title: string }

export class FakeStudio {
    readonly socket: WebSocket
    readonly calls: FakeCall[] = []
    /** Titles of tasks that finished, in order. Each one is one undo step in openDAW. */
    readonly finishedTasks: string[] = []
    context: StudioContext
    task: Task | null = null
    cancelled = false
    readonly #options: FakeStudioOptions

    private constructor(socket: WebSocket, options: FakeStudioOptions) {
        this.socket = socket
        this.#options = options
        this.context = options.context ?? EMPTY_CONTEXT
    }

    /** Connects like openDAW does. Rejects if the server refuses the upgrade. */
    static connect(url: string, options: FakeStudioOptions = {}): Promise<FakeStudio> {
        const origin = options.origin === undefined ? "https://opendaw.studio" : options.origin
        const socket = new WebSocket(url, origin === null ? {} : { origin })
        const studio = new FakeStudio(socket, options)
        return new Promise((resolve, reject) => {
            socket.once("open", () => {
                socket.off("error", reject)
                if (options.announce !== false) {studio.announce()}
                resolve(studio)
            })
            socket.once("error", reject)
            socket.on("message", data => void studio.#onMessage(data.toString()))
        })
    }

    announce(): void {
        this.socket.send(JSON.stringify({
            type: "agent",
            instructions: this.#options.instructions ?? "fake instructions",
            tools: this.#options.tools ?? FAKE_TOOLS,
        }))
    }

    /** The user presses Cancel in the task dialog. */
    cancel(): void {
        this.#endTask()
        this.cancelled = true
    }

    sendRaw(text: string): void {
        this.socket.send(text)
    }

    /** Resolves with the close code. */
    closed(): Promise<number> {
        if (this.socket.readyState === WebSocket.CLOSED) {return Promise.resolve(-1)}
        return new Promise(resolve => this.socket.once("close", code => resolve(code)))
    }

    disconnect(): Promise<number> {
        const closed = this.closed()
        this.socket.close()
        return closed
    }

    async #onMessage(raw: string): Promise<void> {
        let request: unknown
        try {
            request = JSON.parse(raw)
        } catch {
            return
        }
        if (typeof request !== "object" || request === null) {return}
        const { id, kind, name } = request as Record<string, unknown>
        const args = (request as Record<string, unknown>).arguments
        if (typeof id !== "number" || kind !== "tool" || typeof name !== "string") {return}
        this.calls.push({ id, name, arguments: args })
        const result = await this.#callTool(name, args)
        if (result === null || this.socket.readyState !== WebSocket.OPEN) {return}
        this.socket.send(JSON.stringify({ type: "tool-result", id, text: result.text, isError: result.isError }))
    }

    async #callTool(name: string, args: unknown): Promise<ToolResult | null> {
        const arg = (key: string): unknown =>
            typeof args === "object" && args !== null ? (args as Record<string, unknown>)[key] : undefined
        if (name !== "begin_task" && name !== "end_task" && !this.cancelled && this.task === null) {
            this.task = { title: "The agent is reading the project." }
        }
        switch (name) {
            case "get_api": {
                const parts = this.#options.apiParts ?? ["part one"]
                const part = arg("part")
                const text = typeof part === "number" ? parts.at(part - 1) : undefined
                return text === undefined
                    ? { text: `There are ${parts.length} parts.`, isError: true }
                    : { text: `Part ${part} of ${parts.length}\n\n${text}`, isError: false }
            }
            case "run_script": {
                const code = arg("code")
                if (typeof code !== "string") {return { text: "run_script needs code", isError: true }}
                if (this.cancelled) {return { text: CANCELLED_MESSAGE, isError: true }}
                if (this.task === null) {this.task = { title: "The agent is changing the project." }}
                if (this.#options.runScript) {return this.#options.runScript(code)}
                if (this.#options.project) {return runFakeScript(this.#options.project, code)}
                return { text: "ok", isError: false }
            }
            case "get_context":
                return { text: JSON.stringify(this.context, null, 2), isError: false }
            case "begin_task": {
                const title = arg("title")
                const text = typeof title === "string" ? title : "The agent is changing the project."
                if (this.task === null) {
                    this.cancelled = false
                    this.task = { title: text }
                } else {
                    this.task.title = text
                }
                return { text: "ok", isError: false }
            }
            case "end_task":
                this.#endTask()
                return { text: "ok", isError: false }
            default:
                return { text: `Unknown tool ${name}`, isError: true }
        }
    }

    #endTask(): void {
        if (this.task === null) {return}
        this.finishedTasks.push(this.task.title)
        this.task = null
    }
}
