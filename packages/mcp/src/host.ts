// Owns VibeMIDI's link to openDAW. The first VibeMIDI process takes the port and becomes the owner; later ones
// (Claude Desktop starts several, so do parallel Claude Code sessions) share the owner's connection as peers.
// Never throws on a busy port: when the port belongs to something else it keeps retrying and reports why,
// so the MCP server stays up and its tools can explain the problem (SPEC 4.1).

import {
    DEFAULT_PORT,
    NotConnectedError,
    PeerClient,
    readOrCreatePeerToken,
    Studio,
    StudioServer,
    type CallOptions,
    type StudioInfo,
    type ToolCaller,
} from "@vibemidi/studio-link"

export type HostState =
    | { readonly kind: "starting" }
    | { readonly kind: "listening"; readonly port: number }
    | { readonly kind: "peer"; readonly port: number }
    | { readonly kind: "port-busy"; readonly port: number; readonly since: number }
    | { readonly kind: "failed"; readonly message: string }
    | { readonly kind: "stopped" }

export type HostOptions = {
    readonly port?: number
    readonly retryMs?: number
    readonly callTimeoutMs?: number
    /** Folder of the shared peer token. Default ~/.vibemidi */
    readonly tokenDir?: string
    readonly log?: (message: string) => void
}

export class StudioHost {
    readonly studio: Studio
    readonly #port: number
    readonly #retryMs: number
    readonly #callTimeoutMs: number
    readonly #tokenDir: string | undefined
    readonly #log: (message: string) => void
    #server: StudioServer | null = null
    #peer: PeerClient | null = null
    #state: HostState = { kind: "starting" }
    #timer: ReturnType<typeof setTimeout> | null = null
    #stopped = false

    constructor(options: HostOptions = {}) {
        this.#port = options.port ?? DEFAULT_PORT
        this.#retryMs = options.retryMs ?? 5000
        this.#callTimeoutMs = options.callTimeoutMs ?? 30_000
        this.#tokenDir = options.tokenDir
        this.#log = options.log ?? (() => undefined)
        const caller: ToolCaller = { call: (name, args, callOptions) => this.#caller().call(name, args, callOptions) }
        this.studio = new Studio(caller)
    }

    get state(): HostState {
        return this.#state
    }

    /** The openDAW studio reachable through this process, as owner or as peer. */
    get studioInfo(): StudioInfo | null {
        return this.#server?.studio ?? this.#peer?.studio ?? null
    }

    /** The port actually listened on (tests use port 0). */
    get listeningPort(): number | null {
        return this.#server?.address?.port ?? null
    }

    /** Raw tool call to openDAW through whichever link this process has. */
    call(name: string, args: Readonly<Record<string, unknown>> = {}, options: CallOptions = {}) {
        return this.#caller().call(name, args, options)
    }

    #caller(): ToolCaller {
        return this.#server ?? this.#peer ?? { call: () => this.#unreachable() }
    }

    async #unreachable(): Promise<never> {
        throw new NotConnectedError()
    }

    waitForStudio(options: CallOptions = {}): Promise<StudioInfo> {
        const source = this.#server ?? this.#peer
        if (source === null) {return Promise.reject(new Error("Not connected to openDAW"))}
        return source.waitForStudio(options)
    }

    /** Becomes the owner, or a peer of the process holding the port. Resolves after the first attempt. */
    async start(): Promise<void> {
        if (this.#stopped || this.#server !== null || this.#peer !== null) {return}
        const token = readOrCreatePeerToken(this.#tokenDir)
        const server = new StudioServer({ port: this.#port, callTimeoutMs: this.#callTimeoutMs, peerToken: token })
        try {
            const address = await server.start()
            if (this.#stopped) {
                await server.stop()
                return
            }
            this.#server = server
            server.on("ready", info => this.#log(`openDAW connected from ${info.origin}`))
            server.on("disconnected", () => this.#log("openDAW disconnected"))
            server.on("rejected", (reason, origin) => this.#log(`refused a connection (${reason}) from ${origin ?? "no origin"}`))
            this.#state = { kind: "listening", port: address.port }
            this.#log(`waiting for openDAW on ws://127.0.0.1:${address.port}`)
            return
        } catch (error) {
            const code = error instanceof Error && "code" in error ? error.code : null
            if (code !== "EADDRINUSE") {
                this.#state = { kind: "failed", message: error instanceof Error ? error.message : String(error) }
                this.#log(`could not listen: ${this.#state.message}`)
                this.#retryLater()
                return
            }
        }
        try {
            const peer = await PeerClient.connect(this.#port, token, { callTimeoutMs: this.#callTimeoutMs })
            if (this.#stopped) {
                peer.close()
                return
            }
            this.#peer = peer
            this.#state = { kind: "peer", port: this.#port }
            this.#log(`sharing openDAW through the VibeMIDI process on port ${this.#port}`)
            peer.on("ready", info => this.#log(`openDAW connected from ${info.origin} (shared)`))
            peer.once("closed", () => {
                this.#peer = null
                if (this.#stopped) {return}
                this.#log("the VibeMIDI process holding the port went away; taking over")
                this.#state = { kind: "starting" }
                void this.start()
            })
        } catch {
            if (this.#state.kind !== "port-busy") {
                this.#log(`port ${this.#port} is held by another program, retrying every ${this.#retryMs / 1000} s`)
                this.#state = { kind: "port-busy", port: this.#port, since: Date.now() }
            }
            this.#retryLater()
        }
    }

    #retryLater(): void {
        if (this.#stopped) {return}
        this.#timer = setTimeout(() => {void this.start()}, this.#retryMs)
        this.#timer.unref?.()
    }

    async stop(): Promise<void> {
        this.#stopped = true
        if (this.#timer !== null) {clearTimeout(this.#timer)}
        this.#state = { kind: "stopped" }
        this.#peer?.close()
        this.#peer = null
        const server = this.#server
        this.#server = null
        await server?.stop()
    }
}

/** What the status tool and every refused call say about the connection, with what to do next. */
export const describeConnection = (host: StudioHost): { readonly ready: boolean; readonly status: string; readonly next: string | null } => {
    const state = host.state
    const studio = host.studioInfo
    if (state.kind === "port-busy") {
        return {
            ready: false,
            status: `Port ${state.port} is taken by a program that is not VibeMIDI, so openDAW cannot reach VibeMIDI.`,
            next: "Close that program (for example the official openDAW relay `@opendaw/mcp-relay`). VibeMIDI retries on its own every few seconds.",
        }
    }
    if (state.kind === "failed") {return { ready: false, status: `VibeMIDI could not listen: ${state.message}`, next: null }}
    if (state.kind !== "listening" && state.kind !== "peer") {return { ready: false, status: "VibeMIDI is starting.", next: "Try again in a moment." }}
    const how = state.kind === "peer" ? " through another VibeMIDI session" : ""
    if (studio === null) {
        return {
            ready: false,
            status: `Waiting for openDAW on ws://127.0.0.1:${state.port}${how}.`,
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
    return { ready: true, status: `openDAW is connected (${studio.origin})${how}.`, next: null }
}
