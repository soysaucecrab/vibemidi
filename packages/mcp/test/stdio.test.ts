// Runs the real entry point as a child process and checks that stdout carries JSON-RPC only (SPEC M2), also while
// the port is busy.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { mkdtempSync } from "node:fs"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const MAIN = fileURLToPath(new URL("../src/main.ts", import.meta.url))
const TOKEN_DIR = mkdtempSync(join(tmpdir(), "vibemidi-stdio-"))

type Message = { jsonrpc: string; id?: number; result?: Record<string, unknown>; error?: unknown }

const start = (port: number) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", MAIN], {
        env: { ...process.env, VIBEMIDI_PORT: String(port), VIBEMIDI_TOKEN_DIR: TOKEN_DIR },
    })
    const lines: string[] = []
    let stderr = ""
    let buffer = ""
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf("\n")) >= 0) {
            lines.push(buffer.slice(0, index))
            buffer = buffer.slice(index + 1)
        }
    })
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {stderr += chunk})
    const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
    const response = async (id: number): Promise<Message> => {
        for (let i = 0; i < 200; i++) {
            const found = lines.map(line => JSON.parse(line) as Message).find(m => m.id === id)
            if (found) {return found}
            await new Promise(resolve => setTimeout(resolve, 25))
        }
        throw new Error(`no response ${id}; stderr: ${stderr}`)
    }
    return { child, lines, send, response, stderr: () => stderr }
}

const handshake = async (server: ReturnType<typeof start>) => {
    server.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } })
    const init = await server.response(1)
    server.send({ jsonrpc: "2.0", method: "notifications/initialized" })
    return init
}

let children: ChildProcessWithoutNullStreams[] = []
let blocker: Server | null = null

const freePort = async (): Promise<number> => {
    const probe = createServer()
    await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve))
    const { port } = probe.address() as { port: number }
    await new Promise(resolve => probe.close(resolve))
    return port
}

beforeEach(() => {children = []})

afterEach(async () => {
    for (const child of children) {child.kill()}
    if (blocker) {await new Promise(resolve => blocker!.close(resolve))}
    blocker = null
})

describe("stdio entry point", () => {
    it("speaks only JSON-RPC on stdout and logs to stderr", async () => {
        const server = start(await freePort())
        children.push(server.child)
        const init = await handshake(server)
        expect(init.result).toMatchObject({ serverInfo: { name: "vibemidi" } })
        server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" })
        expect(((await server.response(2)).result?.tools as unknown[]).length).toBe(10)
        server.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "status", arguments: {} } })
        await server.response(3)
        expect(server.lines.length).toBeGreaterThanOrEqual(3)
        for (const line of server.lines) {expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" })}
        expect(server.stderr()).toContain("[vibemidi] waiting for openDAW")
    }, 20_000)

    it("stays up on a busy port and says why", async () => {
        blocker = createServer(socket => socket.destroy())
        await new Promise<void>(resolve => blocker!.listen(0, "127.0.0.1", resolve))
        const server = start((blocker.address() as { port: number }).port)
        children.push(server.child)
        await handshake(server)
        server.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: {} } })
        const status = await server.response(2)
        const content = (status.result?.content as { text: string }[])[0]!.text
        expect(JSON.parse(content)).toMatchObject({ ready: false, status: expect.stringContaining("not VibeMIDI") })
        expect(server.child.exitCode).toBeNull()
        for (const line of server.lines) {expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" })}
        expect(server.stderr()).toContain("held by another program")
    }, 20_000)

    it("runs two processes on one port, the second sharing the first", async () => {
        const port = await freePort()
        const first = start(port)
        children.push(first.child)
        await handshake(first)
        const second = start(port)
        children.push(second.child)
        await handshake(second)
        second.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "status", arguments: {} } })
        const reply = await second.response(2)
        const content = (reply.result?.content as { text: string }[])[0]!.text
        expect(JSON.parse(content)).toMatchObject({ status: expect.stringContaining("through another VibeMIDI session") })
        expect(second.stderr()).toContain("sharing openDAW through the VibeMIDI process")
        for (const line of [...first.lines, ...second.lines]) {expect(JSON.parse(line)).toMatchObject({ jsonrpc: "2.0" })}
    }, 20_000)

    it("exits when the client closes stdin", async () => {
        const server = start(await freePort())
        children.push(server.child)
        await handshake(server)
        const exited = new Promise<number | null>(resolve => server.child.once("exit", code => resolve(code)))
        server.child.stdin.end()
        expect(await exited).toBe(0)
    }, 20_000)
})
