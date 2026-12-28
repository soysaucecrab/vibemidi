import { mkdtempSync, statSync } from "node:fs"
import { createServer, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { WebSocket } from "ws"
import {
    DisconnectedError,
    NotConnectedError,
    PEER_HEADER,
    PEER_PATH,
    PeerClient,
    readOrCreatePeerToken,
    StudioServer,
    UserCancelledError,
} from "../src/index.ts"
import { FakeStudio } from "../src/testing/index.ts"

const TOKEN = "a".repeat(64)
let server: StudioServer
let port: number
const cleanup: (() => void)[] = []

beforeEach(async () => {
    server = new StudioServer({ port: 0, callTimeoutMs: 2000, peerToken: TOKEN })
    port = (await server.start()).port
})

afterEach(async () => {
    for (const fn of cleanup.splice(0)) {fn()}
    await server.stop()
})

const studio = async (options: Parameters<typeof FakeStudio.connect>[1] = {}) => {
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    const fake = await FakeStudio.connect(`ws://127.0.0.1:${port}`, options)
    cleanup.push(() => fake.socket.terminate())
    await ready
    return fake
}

const peer = async () => {
    const client = await PeerClient.connect(port, TOKEN, { callTimeoutMs: 2000 })
    cleanup.push(() => client.close())
    return client
}

describe("peer token", () => {
    it("creates one private token and reuses it", () => {
        const dir = mkdtempSync(join(tmpdir(), "vibemidi-"))
        const first = readOrCreatePeerToken(dir)
        expect(first).toMatch(/^[0-9a-f]{64}$/)
        expect(readOrCreatePeerToken(dir)).toBe(first)
        expect(statSync(join(dir, "peer-token")).mode & 0o777).toBe(0o600)
    })
})

describe("sharing the openDAW connection", () => {
    it("relays calls and the studio state to a peer", async () => {
        const fake = await studio({ context: { project: "Song", editingDevice: null, editingRegion: null, selection: [], playhead: 0, loop: { enabled: false, from: 0, to: 0 } } })
        const client = await peer()
        await client.waitForStudio({ timeoutMs: 1000 })
        expect(client.studio?.origin).toBe("https://opendaw.studio")
        const result = await client.call("get_context")
        expect(JSON.parse(result.text).project).toBe("Song")
        expect(fake.calls.map(c => c.name)).toEqual(["get_context"])
        expect(server.peerCount).toBe(1)
    })

    it("tells a peer when openDAW comes and goes", async () => {
        const client = await peer()
        expect(client.studio).toBeNull()
        const ready = client.waitForStudio({ timeoutMs: 2000 })
        const fake = await studio()
        await ready
        const gone = new Promise<void>(resolve => client.once("disconnected", () => resolve()))
        fake.socket.terminate()
        await gone
        expect(client.studio).toBeNull()
        await expect(client.call("get_context")).rejects.toBeInstanceOf(NotConnectedError)
    })

    it("passes the user's cancel through", async () => {
        const fake = await studio()
        const client = await peer()
        await client.call("begin_task", { title: "x" })
        fake.cancel()
        await expect(client.call("run_script", { code: "1" })).rejects.toBeInstanceOf(UserCancelledError)
    })

    it("queues calls from the owner and from peers one at a time", async () => {
        const log: string[] = []
        await studio({
            runScript: async code => {
                log.push(`start ${code}`)
                await new Promise(resolve => setTimeout(resolve, 30))
                log.push(`end ${code}`)
                return { text: "ok", isError: false }
            },
        })
        const client = await peer()
        await Promise.all([
            server.call("run_script", { code: "owner" }),
            client.call("run_script", { code: "peer" }),
            server.call("run_script", { code: "owner2" }),
        ])
        // never two at once: every start is followed by its own end
        expect(log).toHaveLength(6)
        for (let i = 0; i < log.length; i += 2) {
            expect(log[i]!.replace("start ", "end ")).toBe(log[i + 1])
        }
        expect(new Set(log.map(line => line.split(" ")[1]))).toEqual(new Set(["owner", "peer", "owner2"]))
    })

    it("fails a peer's pending calls when the owner goes away", async () => {
        await studio({ runScript: () => null })
        const client = await peer()
        const closed = new Promise<void>(resolve => client.once("closed", () => resolve()))
        const call = client.call("run_script", { code: "x" })
        await new Promise(resolve => setTimeout(resolve, 20))
        await server.stop()
        await expect(call).rejects.toBeInstanceOf(DisconnectedError)
        await closed
        expect(client.closed).toBe(true)
    })
})

describe("who may use the peer path", () => {
    const attempt = (headers: Record<string, string>) => new Promise<number | "open">(resolve => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}${PEER_PATH}`, { headers })
        socket.once("open", () => {
            socket.terminate()
            resolve("open")
        })
        socket.once("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0))
        socket.once("error", () => undefined)
    })

    it.each([
        ["no token", {}],
        ["a wrong token", { [PEER_HEADER]: "b".repeat(64) }],
        ["a short token", { [PEER_HEADER]: "a" }],
        ["a browser origin, even with the token", { [PEER_HEADER]: TOKEN, origin: "https://opendaw.studio" }],
    ])("refuses %s", async (_label, headers) => {
        expect(await attempt(headers)).toBe(403)
    })

    it("refuses peers when the server has no token", async () => {
        const closed = new StudioServer({ port: 0 })
        const { port: other } = await closed.start()
        cleanup.push(() => void closed.stop())
        await expect(PeerClient.connect(other, TOKEN)).rejects.toThrow(/403/)
    })

    it("gives up quickly on a program that holds the port but never answers", async () => {
        const sockets: Socket[] = []
        const silent = createServer(socket => {sockets.push(socket)})
        await new Promise<void>(resolve => silent.listen(0, "127.0.0.1", resolve))
        const started = Date.now()
        await expect(PeerClient.connect((silent.address() as { port: number }).port, TOKEN)).rejects.toThrow("No answer")
        expect(Date.now() - started).toBeLessThan(2000)
        for (const socket of sockets) {socket.destroy()}
        await new Promise(resolve => silent.close(resolve))
    })

    it("lets openDAW connect as before", async () => {
        await studio()
        expect(server.studio?.origin).toBe("https://opendaw.studio")
    })
})
