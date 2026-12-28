// The other end of StudioServer's peer path: a VibeMIDI process that could not take the port shares the openDAW
// connection of the process that did. Calls are forwarded as-is and queued by the owner.

import { randomBytes } from "node:crypto"
import { EventEmitter } from "node:events"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { WebSocket } from "ws"
import {
    CallTimeoutError,
    DisconnectedError,
    NotConnectedError,
    StudioError,
    UserCancelledError,
    WaitTimeoutError,
} from "./errors.ts"
import { HOST, isCancelledResult, type ToolResult } from "./protocol.ts"
import { PEER_HEADER, PEER_PATH, type CallOptions, type StudioInfo, type ToolCaller } from "./server.ts"

/** Where VibeMIDI processes of one user find the shared secret. Readable by that user only. */
export const defaultTokenDir = (): string => join(homedir(), ".vibemidi")

/** Reads the shared peer token, creating it (mode 600) on first use. */
export const readOrCreatePeerToken = (dir: string = defaultTokenDir()): string => {
    const path = join(dir, "peer-token")
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    try {
        writeFileSync(path, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 })
    } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) {throw error}
    }
    return readFileSync(path, "utf8").trim()
}

export type PeerEvents = {
    ready: [info: StudioInfo]
    disconnected: []
    /** The owning process went away; this client is done */
    closed: []
}

type Pending = {
    readonly tool: string
    readonly timeoutMs: number
    readonly resolve: (result: ToolResult) => void
    readonly reject: (error: Error) => void
    readonly cleanup: () => void
}

const abortError = (signal: AbortSignal): Error =>
    signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted.", "AbortError")

const remoteError = (name: unknown, message: unknown, pending: Pending): Error => {
    switch (name) {
        case "NotConnectedError": return new NotConnectedError()
        case "DisconnectedError": return new DisconnectedError(pending.tool)
        case "CallTimeoutError": return new CallTimeoutError(pending.tool, pending.timeoutMs)
        default: return new StudioError(typeof message === "string" ? message : "The VibeMIDI process holding openDAW failed")
    }
}

export class PeerClient extends EventEmitter<PeerEvents> implements ToolCaller {
    readonly #socket: WebSocket
    readonly #pending = new Map<number, Pending>()
    readonly #callTimeoutMs: number
    #studio: StudioInfo | null = null
    #nextId = 0
    #closed = false

    private constructor(socket: WebSocket, callTimeoutMs: number) {
        super()
        this.#socket = socket
        this.#callTimeoutMs = callTimeoutMs
    }

    /** Connects to the VibeMIDI process listening on the port. Rejects if it is not VibeMIDI or the token is wrong. */
    static connect(port: number, token: string, options: { readonly callTimeoutMs?: number; readonly timeoutMs?: number } = {}): Promise<PeerClient> {
        const socket = new WebSocket(`ws://${HOST}:${port}${PEER_PATH}`, { headers: { [PEER_HEADER]: token } })
        const client = new PeerClient(socket, options.callTimeoutMs ?? 30_000)
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                socket.terminate()
                reject(new StudioError("No answer from the program holding the port"))
            }, options.timeoutMs ?? 1000)
            socket.once("open", () => {
                clearTimeout(timer)
                socket.off("error", onError)
                socket.on("error", () => socket.terminate())
                resolve(client)
            })
            const onError = (error: Error) => {
                clearTimeout(timer)
                reject(error)
            }
            socket.once("error", onError)
            socket.on("message", data => client.#onMessage(data.toString()))
            socket.on("close", () => client.#onClose())
        })
    }

    get studio(): StudioInfo | null {
        return this.#studio
    }

    get closed(): boolean {
        return this.#closed
    }

    call(name: string, args: Readonly<Record<string, unknown>> = {}, options: CallOptions = {}): Promise<ToolResult> {
        if (this.#closed) {return Promise.reject(new NotConnectedError())}
        const { signal } = options
        if (signal?.aborted) {return Promise.reject(abortError(signal))}
        const timeoutMs = options.timeoutMs ?? this.#callTimeoutMs
        const id = ++this.#nextId
        return new Promise<ToolResult>((resolve, reject) => {
            // The owner queues calls, so allow for waiting behind others on top of the call's own time
            const timer = setTimeout(() => this.#settle(id)?.reject(new CallTimeoutError(name, timeoutMs)), timeoutMs * 2)
            const onAbort = () => this.#settle(id)?.reject(abortError(signal as AbortSignal))
            signal?.addEventListener("abort", onAbort, { once: true })
            this.#pending.set(id, {
                tool: name, timeoutMs, resolve, reject,
                cleanup: () => {
                    clearTimeout(timer)
                    signal?.removeEventListener("abort", onAbort)
                },
            })
            this.#socket.send(JSON.stringify({ type: "call", id, name, arguments: args, timeoutMs }), error => {
                if (error) {this.#settle(id)?.reject(new DisconnectedError(name))}
            })
        }).then(result => {
            if (isCancelledResult(result)) {throw new UserCancelledError(result.text)}
            return result
        })
    }

    waitForStudio(options: CallOptions = {}): Promise<StudioInfo> {
        if (this.#studio !== null) {return Promise.resolve(this.#studio)}
        const { timeoutMs, signal } = options
        return new Promise((resolve, reject) => {
            const timer = timeoutMs === undefined ? null : setTimeout(() => {
                cleanup()
                reject(new WaitTimeoutError(timeoutMs))
            }, timeoutMs)
            const onReady = (info: StudioInfo) => {
                cleanup()
                resolve(info)
            }
            const onAbort = () => {
                cleanup()
                reject(abortError(signal as AbortSignal))
            }
            const cleanup = () => {
                if (timer !== null) {clearTimeout(timer)}
                this.off("ready", onReady)
                signal?.removeEventListener("abort", onAbort)
            }
            this.on("ready", onReady)
            signal?.addEventListener("abort", onAbort, { once: true })
        })
    }

    close(): void {
        this.#socket.close()
    }

    #settle(id: number): Pending | null {
        const pending = this.#pending.get(id)
        if (pending === undefined) {return null}
        this.#pending.delete(id)
        pending.cleanup()
        return pending
    }

    #onMessage(raw: string): void {
        let message: unknown
        try {
            message = JSON.parse(raw)
        } catch {
            return
        }
        if (typeof message !== "object" || message === null) {return}
        const m = message as Record<string, unknown>
        if (m.type === "studio") {
            const info = (m.info ?? null) as StudioInfo | null
            const was = this.#studio
            this.#studio = info
            if (info !== null) {this.emit("ready", info)} else if (was !== null) {this.emit("disconnected")}
            return
        }
        if (typeof m.id !== "number") {return}
        if (m.type === "result" && typeof m.text === "string" && typeof m.isError === "boolean") {
            this.#settle(m.id)?.resolve({ text: m.text, isError: m.isError })
        } else if (m.type === "error") {
            const pending = this.#settle(m.id)
            pending?.reject(remoteError(m.name, m.message, pending))
        }
    }

    #onClose(): void {
        if (this.#closed) {return}
        this.#closed = true
        const had = this.#studio !== null
        this.#studio = null
        for (const id of [...this.#pending.keys()]) {
            const pending = this.#settle(id)
            pending?.reject(new DisconnectedError(pending.tool))
        }
        if (had) {this.emit("disconnected")}
        this.emit("closed")
    }
}
