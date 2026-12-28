import { timingSafeEqual } from "node:crypto"
import { EventEmitter } from "node:events"
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import { WebSocketServer, type WebSocket } from "ws"
import {
    CallTimeoutError,
    DisconnectedError,
    NotConnectedError,
    UserCancelledError,
    WaitTimeoutError,
} from "./errors.ts"
import {
    ALLOWED_ORIGINS,
    checkTools,
    DEFAULT_PORT,
    encodeToolCall,
    HOST,
    isCancelledResult,
    parseStudioMessage,
    type StudioTool,
    type ToolCheck,
    type ToolResult,
} from "./protocol.ts"

export type StudioInfo = {
    readonly origin: string
    readonly instructions: string
    readonly tools: readonly StudioTool[]
    readonly toolCheck: ToolCheck
}

export type RejectReason = "origin" | "busy" | "peer"

/** Path and header another VibeMIDI process uses to share this server's openDAW connection. */
export const PEER_PATH = "/vibemidi-peer"
export const PEER_HEADER = "x-vibemidi-token"

export type StudioServerEvents = {
    ready: [info: StudioInfo]
    disconnected: []
    rejected: [reason: RejectReason, origin: string | null]
}

export type StudioServerOptions = {
    /** 0 picks a free port (tests). Default 8790, the port openDAW's Local Relay mode connects to. */
    readonly port?: number
    readonly allowedOrigins?: readonly string[]
    /** Default time to wait for a tool result. */
    readonly callTimeoutMs?: number
    /**
     * Lets other VibeMIDI processes share the openDAW connection through PEER_PATH when they present this token.
     * Browsers cannot set custom WebSocket headers, so web pages cannot use this path. Omit to refuse peers.
     */
    readonly peerToken?: string
}

export type CallOptions = {
    readonly timeoutMs?: number
    readonly signal?: AbortSignal
}

/** Anything that can call an openDAW tool. The server implements it; tests can fake it. */
export interface ToolCaller {
    call(name: string, args?: Readonly<Record<string, unknown>>, options?: CallOptions): Promise<ToolResult>
}

type Pending = {
    readonly tool: string
    readonly resolve: (result: ToolResult) => void
    readonly reject: (error: Error) => void
    readonly cleanup: () => void
}

type Session = {
    readonly socket: WebSocket
    readonly origin: string
    info: StudioInfo | null
}

const abortError = (signal: AbortSignal): Error =>
    signal.reason instanceof Error ? signal.reason : new DOMException("The operation was aborted.", "AbortError")

/**
 * The WebSocket server openDAW connects to in Local Relay mode.
 * Listens on 127.0.0.1 only, accepts allowed Origins only, and holds at most one studio.
 */
export class StudioServer extends EventEmitter<StudioServerEvents> implements ToolCaller {
    readonly #port: number
    readonly #allowedOrigins: ReadonlySet<string>
    readonly #callTimeoutMs: number
    readonly #wss = new WebSocketServer({ noServer: true })
    readonly #pending = new Map<number, Pending>()
    readonly #peerToken: Buffer | null
    readonly #peers = new Set<WebSocket>()
    #http: Server | null = null
    #session: Session | null = null
    #nextId = 0
    /** Every call, local or from a peer, goes out one at a time (openDAW drops concurrent scripts' changes). */
    #queue: Promise<unknown> = Promise.resolve()

    constructor(options: StudioServerOptions = {}) {
        super()
        this.#port = options.port ?? DEFAULT_PORT
        this.#allowedOrigins = new Set(options.allowedOrigins ?? ALLOWED_ORIGINS)
        this.#callTimeoutMs = options.callTimeoutMs ?? 30_000
        this.#peerToken = options.peerToken === undefined ? null : Buffer.from(options.peerToken)
        this.on("ready", info => this.#broadcastStudio(info))
        this.on("disconnected", () => this.#broadcastStudio(null))
    }

    /** Other VibeMIDI processes sharing this connection. */
    get peerCount(): number {
        return this.#peers.size
    }

    /** The studio that is connected and has announced its tools, or null. */
    get studio(): StudioInfo | null {
        return this.#session?.info ?? null
    }

    get address(): AddressInfo | null {
        const address = this.#http?.address()
        return typeof address === "object" && address !== null ? address : null
    }

    start(): Promise<AddressInfo> {
        if (this.#http !== null) {return Promise.reject(new Error("StudioServer is already started"))}
        const http = createServer((_request, response) => {
            response.writeHead(426, { "Content-Type": "text/plain" }).end("WebSocket only\n")
        })
        http.on("upgrade", (request, socket, head) => this.#upgrade(request, socket, head))
        this.#http = http
        return new Promise((resolve, reject) => {
            const onError = (error: Error) => {
                this.#http = null
                reject(error)
            }
            http.once("error", onError)
            http.listen(this.#port, HOST, () => {
                http.off("error", onError)
                resolve(http.address() as AddressInfo)
            })
        })
    }

    async stop(): Promise<void> {
        const http = this.#http
        this.#http = null
        const session = this.#session
        if (session !== null) {
            session.socket.close(1001, "VibeMIDI is shutting down")
            this.#endSession(session)
        }
        for (const client of this.#wss.clients) {client.terminate()}
        if (http !== null) {
            await new Promise<void>(resolve => http.close(() => resolve()))
        }
    }

    /** Resolves when a studio is connected and has announced its tools. */
    waitForStudio(options: CallOptions = {}): Promise<StudioInfo> {
        const current = this.studio
        if (current !== null) {return Promise.resolve(current)}
        const { timeoutMs, signal } = options
        if (signal?.aborted) {return Promise.reject(abortError(signal))}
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

    /**
     * Calls one openDAW tool. Resolves with the raw result, isError included.
     * Rejects with NotConnectedError, DisconnectedError, CallTimeoutError, UserCancelledError, or the abort reason.
     */
    call(name: string, args: Readonly<Record<string, unknown>> = {}, options: CallOptions = {}): Promise<ToolResult> {
        return this.#enqueue(() => this.#rawCall(name, args, options)).then(result => {
            if (isCancelledResult(result)) {throw new UserCancelledError(result.text)}
            return result
        })
    }

    #enqueue<T>(work: () => Promise<T>): Promise<T> {
        const turn = this.#queue.then(work)
        this.#queue = turn.catch(() => undefined)
        return turn
    }

    #rawCall(name: string, args: Readonly<Record<string, unknown>>, options: CallOptions): Promise<ToolResult> {
        const session = this.#session
        if (session === null || session.info === null) {return Promise.reject(new NotConnectedError())}
        const { signal } = options
        if (signal?.aborted) {return Promise.reject(abortError(signal))}
        const timeoutMs = options.timeoutMs ?? this.#callTimeoutMs
        const id = ++this.#nextId
        return new Promise<ToolResult>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#settle(id)?.reject(new CallTimeoutError(name, timeoutMs))
            }, timeoutMs)
            const onAbort = () => {
                this.#settle(id)?.reject(abortError(signal as AbortSignal))
            }
            signal?.addEventListener("abort", onAbort, { once: true })
            this.#pending.set(id, {
                tool: name,
                resolve,
                reject,
                cleanup: () => {
                    clearTimeout(timer)
                    signal?.removeEventListener("abort", onAbort)
                },
            })
            session.socket.send(encodeToolCall(id, name, args), error => {
                if (error) {this.#settle(id)?.reject(new DisconnectedError(name))}
            })
        })
    }

    #settle(id: number): Pending | null {
        const pending = this.#pending.get(id)
        if (pending === undefined) {return null}
        this.#pending.delete(id)
        pending.cleanup()
        return pending
    }

    #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
        const origin = request.headers.origin ?? null
        if ((request.url ?? "/").split("?")[0] === PEER_PATH) {
            const token = request.headers[PEER_HEADER]
            const valid = this.#peerToken !== null && origin === null && typeof token === "string"
                && token.length === this.#peerToken.length && timingSafeEqual(Buffer.from(token), this.#peerToken)
            if (!valid) {
                socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
                this.emit("rejected", "peer", origin)
                return
            }
            this.#wss.handleUpgrade(request, socket, head, ws => this.#attachPeer(ws))
            return
        }
        if (origin === null || !this.#allowedOrigins.has(origin)) {
            socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
            this.emit("rejected", "origin", origin)
            return
        }
        this.#wss.handleUpgrade(request, socket, head, ws => {
            if (this.#session !== null) {
                ws.close(1013, "A studio is already connected")
                this.emit("rejected", "busy", origin)
                return
            }
            this.#attach(ws, origin)
        })
    }

    #broadcastStudio(info: StudioInfo | null): void {
        const frame = JSON.stringify({ type: "studio", info })
        for (const peer of this.#peers) {peer.send(frame)}
    }

    /** A peer sends {type:"call", id, name, arguments, timeoutMs?} and gets {type:"result"} or {type:"error"} back. */
    #attachPeer(socket: WebSocket): void {
        this.#peers.add(socket)
        socket.send(JSON.stringify({ type: "studio", info: this.studio }))
        socket.on("message", (data, isBinary) => {
            if (isBinary) {return}
            let message: unknown
            try {
                message = JSON.parse(data.toString())
            } catch {
                return
            }
            if (typeof message !== "object" || message === null) {return}
            const { type, id, name, arguments: args, timeoutMs } = message as Record<string, unknown>
            if (type !== "call" || typeof id !== "number" || typeof name !== "string") {return}
            const callArgs = typeof args === "object" && args !== null ? args as Record<string, unknown> : {}
            const options = typeof timeoutMs === "number" ? { timeoutMs } : {}
            this.#enqueue(() => this.#rawCall(name, callArgs, options)).then(
                result => socket.send(JSON.stringify({ type: "result", id, text: result.text, isError: result.isError })),
                (error: unknown) => socket.send(JSON.stringify({
                    type: "error", id,
                    name: error instanceof Error ? error.name : "Error",
                    message: error instanceof Error ? error.message : String(error),
                })),
            )
        })
        socket.on("close", () => this.#peers.delete(socket))
        socket.on("error", () => socket.terminate())
    }

    #attach(socket: WebSocket, origin: string): void {
        const session: Session = { socket, origin, info: null }
        this.#session = session
        socket.on("message", (data, isBinary) => {
            if (isBinary) {return}
            const message = parseStudioMessage(data.toString())
            if (message === null) {return}
            if (message.type === "agent") {
                const info: StudioInfo = {
                    origin,
                    instructions: message.instructions,
                    tools: message.tools,
                    toolCheck: checkTools(message.tools),
                }
                session.info = info
                this.emit("ready", info)
            } else {
                this.#settle(message.id)?.resolve({ text: message.text, isError: message.isError })
            }
        })
        socket.on("close", () => this.#endSession(session))
        socket.on("error", () => socket.terminate())
    }

    #endSession(session: Session): void {
        if (this.#session !== session) {return}
        this.#session = null
        for (const id of [...this.#pending.keys()]) {
            const pending = this.#settle(id)
            pending?.reject(new DisconnectedError(pending.tool))
        }
        this.emit("disconnected")
    }
}
