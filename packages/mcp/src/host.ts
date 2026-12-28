// Owns the WebSocket server openDAW connects to. Never throws on a busy port: it keeps retrying and reports why,
// so the MCP server stays up and its tools can explain the problem (SPEC 4.1).

import { DEFAULT_PORT, Studio, StudioServer } from "@vibemidi/studio-link"

export type HostState =
    | { readonly kind: "starting" }
    | { readonly kind: "listening"; readonly port: number }
    | { readonly kind: "port-busy"; readonly port: number; readonly since: number }
    | { readonly kind: "failed"; readonly message: string }
    | { readonly kind: "stopped" }

export type HostOptions = {
    readonly port?: number
    readonly retryMs?: number
    readonly callTimeoutMs?: number
    readonly log?: (message: string) => void
}

export class StudioHost {
    readonly server: StudioServer
    readonly studio: Studio
    readonly #port: number
    readonly #retryMs: number
    readonly #log: (message: string) => void
    #state: HostState = { kind: "starting" }
    #timer: ReturnType<typeof setTimeout> | null = null
    #stopped = false

    constructor(options: HostOptions = {}) {
        this.#port = options.port ?? DEFAULT_PORT
        this.#retryMs = options.retryMs ?? 5000
        this.#log = options.log ?? (() => undefined)
        this.server = new StudioServer({ port: this.#port, callTimeoutMs: options.callTimeoutMs ?? 30_000 })
        this.studio = new Studio(this.server)
        this.server.on("ready", info => this.#log(`openDAW connected from ${info.origin}`))
        this.server.on("disconnected", () => this.#log("openDAW disconnected"))
        this.server.on("rejected", (reason, origin) => this.#log(`refused a connection (${reason}) from ${origin ?? "no origin"}`))
    }

    get state(): HostState {
        return this.#state
    }

    /** Starts listening, or keeps retrying while the port is busy. Resolves after the first attempt. */
    async start(): Promise<void> {
        if (this.#stopped || this.#state.kind === "listening") {return}
        try {
            const address = await this.server.start()
            this.#state = { kind: "listening", port: address.port }
            this.#log(`waiting for openDAW on ws://127.0.0.1:${address.port}`)
        } catch (error) {
            const code = error instanceof Error && "code" in error ? error.code : null
            if (code === "EADDRINUSE") {
                if (this.#state.kind !== "port-busy") {
                    this.#log(`port ${this.#port} is busy, retrying every ${this.#retryMs / 1000} s`)
                    this.#state = { kind: "port-busy", port: this.#port, since: Date.now() }
                }
            } else {
                this.#state = { kind: "failed", message: error instanceof Error ? error.message : String(error) }
                this.#log(`could not listen: ${this.#state.message}`)
            }
            if (!this.#stopped) {
                this.#timer = setTimeout(() => {void this.start()}, this.#retryMs)
                this.#timer.unref?.()
            }
        }
    }

    async stop(): Promise<void> {
        this.#stopped = true
        if (this.#timer !== null) {clearTimeout(this.#timer)}
        this.#state = { kind: "stopped" }
        await this.server.stop()
    }
}

/** What the status tool and every refused call say about the connection, with what to do next. */
export const describeConnection = (host: StudioHost): { readonly ready: boolean; readonly status: string; readonly next: string | null } => {
    const state = host.state
    const studio = host.server.studio
    if (state.kind === "port-busy") {
        return {
            ready: false,
            status: `Port ${state.port} is taken by another program, so openDAW cannot reach VibeMIDI.`,
            next: "Close the other program (another VibeMIDI session, or the official openDAW relay `@opendaw/mcp-relay`). "
                + "VibeMIDI retries on its own every few seconds.",
        }
    }
    if (state.kind === "failed") {return { ready: false, status: `VibeMIDI could not listen: ${state.message}`, next: null }}
    if (state.kind !== "listening") {return { ready: false, status: "VibeMIDI is starting.", next: "Try again in a moment." }}
    if (studio === null) {
        return {
            ready: false,
            status: `Waiting for openDAW on ws://127.0.0.1:${state.port}.`,
            next: "In openDAW (https://opendaw.studio): menu > Connect Agent... > choose Local Relay (not Server) > Connect. "
                + "Do not run the command shown in that dialog; VibeMIDI replaces it.",
        }
    }
    if (!studio.toolCheck.ok) {
        return {
            ready: false,
            status: `openDAW is connected, but its tools changed (missing: ${studio.toolCheck.missing.join(", ") || "none"}, `
                + `new: ${studio.toolCheck.extra.join(", ") || "none"}). VibeMIDI stops to avoid wrong edits.`,
            next: "Update VibeMIDI.",
        }
    }
    return { ready: true, status: `openDAW is connected (${studio.origin}).`, next: null }
}
