import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { WebSocket } from "ws"
import {
    CallTimeoutError,
    DisconnectedError,
    NotConnectedError,
    StudioServer,
    UserCancelledError,
    WaitTimeoutError,
    type RejectReason,
} from "../src/index.ts"
import { FAKE_TOOLS, FakeStudio, type FakeStudioOptions } from "../src/testing/fake-studio.ts"

let server: StudioServer
let url: string
const studios: FakeStudio[] = []

const connect = async (options: FakeStudioOptions = {}): Promise<FakeStudio> => {
    const studio = await FakeStudio.connect(url, options)
    studios.push(studio)
    return studio
}

const connectReady = async (options: FakeStudioOptions = {}): Promise<FakeStudio> => {
    const ready = server.waitForStudio({ timeoutMs: 2000 })
    const studio = await connect(options)
    await ready
    return studio
}

const nextRejection = (): Promise<[RejectReason, string | null]> =>
    new Promise(resolve => server.once("rejected", (reason, origin) => resolve([reason, origin])))

beforeEach(async () => {
    server = new StudioServer({ port: 0, callTimeoutMs: 1000 })
    const { port } = await server.start()
    url = `ws://127.0.0.1:${port}`
})

afterEach(async () => {
    for (const studio of studios.splice(0)) {studio.socket.terminate()}
    await server.stop()
})

describe("listening", () => {
    it("binds to 127.0.0.1 only", () => {
        expect(server.address?.address).toBe("127.0.0.1")
    })

    it("refuses a second start", async () => {
        await expect(server.start()).rejects.toThrow("already started")
    })

    it("answers plain HTTP with 426", async () => {
        const response = await fetch(url.replace("ws:", "http:"))
        expect(response.status).toBe(426)
    })
})

describe("connecting", () => {
    it("accepts openDAW and reports its tools", async () => {
        const ready = server.waitForStudio({ timeoutMs: 2000 })
        await connect()
        const info = await ready
        expect(info.origin).toBe("https://opendaw.studio")
        expect(info.tools.map(tool => tool.name)).toEqual(FAKE_TOOLS.map(tool => tool.name))
        expect(info.toolCheck).toEqual({ ok: true, missing: [], extra: [] })
        expect(server.studio).toBe(info)
    })

    it("is not ready before the agent message arrives", async () => {
        await connect({ announce: false })
        await expect(server.call("get_context")).rejects.toBeInstanceOf(NotConnectedError)
    })

    it("accepts the local development origins", async () => {
        for (const origin of ["https://localhost:8080", "http://localhost:8080"]) {
            const studio = await connectReady({ origin })
            expect(server.studio?.origin).toBe(origin)
            const disconnected = new Promise<void>(resolve => server.once("disconnected", () => resolve()))
            await studio.disconnect()
            await disconnected
        }
    })

    it("reports a changed tool list", async () => {
        const tools = FAKE_TOOLS.filter(tool => tool.name !== "get_context")
            .concat({ name: "delete_everything", description: "", inputSchema: {} })
        await connectReady({ tools })
        expect(server.studio?.toolCheck).toEqual({ ok: false, missing: ["get_context"], extra: ["delete_everything"] })
    })

    it("times out waiting for a studio", async () => {
        await expect(server.waitForStudio({ timeoutMs: 20 })).rejects.toBeInstanceOf(WaitTimeoutError)
    })

    it("stops waiting when aborted", async () => {
        const controller = new AbortController()
        const waiting = server.waitForStudio({ signal: controller.signal })
        controller.abort()
        await expect(waiting).rejects.toMatchObject({ name: "AbortError" })
    })
})

describe("origin check", () => {
    it.each([
        ["an unknown site", "https://evil.example"],
        ["a look-alike", "https://opendaw.studio.evil.example"],
        ["the right host on the wrong scheme", "http://opendaw.studio"],
        ["no origin", null],
    ])("rejects %s", async (_label, origin) => {
        const rejected = nextRejection()
        await expect(connect({ origin })).rejects.toThrow(/403/)
        expect(await rejected).toEqual(["origin", origin])
        expect(server.studio).toBeNull()
    })
})

describe("one studio at a time", () => {
    it("closes a second connection with 1013 and keeps the first", async () => {
        const first = await connectReady()
        const rejected = nextRejection()
        const second = await connect()
        expect(await second.closed()).toBe(1013)
        expect(await rejected).toEqual(["busy", "https://opendaw.studio"])
        expect(first.socket.readyState).toBe(WebSocket.OPEN)
        expect((await server.call("get_context")).isError).toBe(false)
    })
})

describe("calling tools", () => {
    it("sends numeric, increasing ids and matches results", async () => {
        const studio = await connectReady()
        const [a, b] = await Promise.all([server.call("get_context"), server.call("get_api", { part: 1 })])
        expect(a.isError).toBe(false)
        expect(JSON.parse(a.text).project).toBeNull()
        expect(b.text).toBe("Part 1 of 1\n\npart one")
        expect(studio.calls.map(call => call.id)).toEqual([1, 2])
        expect(studio.calls[1]).toEqual({ id: 2, name: "get_api", arguments: { part: 1 } })
    })

    it("passes isError results through", async () => {
        await connectReady()
        expect(await server.call("no_such_tool")).toEqual({ text: "Unknown tool no_such_tool", isError: true })
    })

    it("fails when nothing is connected", async () => {
        await expect(server.call("get_context")).rejects.toBeInstanceOf(NotConnectedError)
    })

    it("times out when the studio never answers, and ignores the late answer", async () => {
        const late = { answer: () => {} }
        await connectReady({
            runScript: () => new Promise(resolve => {
                late.answer = () => resolve({ text: "{\"late\":true}", isError: false })
            }),
        })
        await expect(server.call("run_script", { code: "x" }, { timeoutMs: 30 }))
            .rejects.toBeInstanceOf(CallTimeoutError)
        late.answer()
        expect((await server.call("get_context")).isError).toBe(false)
    })

    it("stops waiting when aborted", async () => {
        await connectReady({ runScript: () => null })
        const controller = new AbortController()
        const call = server.call("run_script", { code: "x" }, { signal: controller.signal })
        controller.abort()
        await expect(call).rejects.toMatchObject({ name: "AbortError" })
    })

    it("ignores malformed frames", async () => {
        const studio = await connectReady()
        studio.sendRaw("not json")
        studio.sendRaw(JSON.stringify({ type: "tool-result", id: "1", text: "x", isError: false }))
        studio.sendRaw(JSON.stringify({ type: "agent", tools: "nope" }))
        studio.sendRaw(JSON.stringify([1, 2, 3]))
        expect((await server.call("get_context")).isError).toBe(false)
        expect(server.studio?.toolCheck.ok).toBe(true)
    })
})

describe("disconnecting", () => {
    it("fails pending calls and allows a new studio", async () => {
        const studio = await connectReady({ runScript: () => null })
        const disconnected = new Promise<void>(resolve => server.once("disconnected", () => resolve()))
        const call = server.call("run_script", { code: "x" })
        await new Promise(resolve => setTimeout(resolve, 20))
        studio.socket.terminate()
        await expect(call).rejects.toBeInstanceOf(DisconnectedError)
        await disconnected
        expect(server.studio).toBeNull()

        await connectReady()
        expect((await server.call("get_context")).isError).toBe(false)
    })

    it("closes the studio and fails pending calls on stop", async () => {
        const studio = await connectReady({ runScript: () => null })
        const call = server.call("run_script", { code: "x" })
        await new Promise(resolve => setTimeout(resolve, 20))
        const closed = studio.closed()
        await server.stop()
        await expect(call).rejects.toBeInstanceOf(DisconnectedError)
        expect(await closed).toBe(1001)
    })
})

describe("user cancel", () => {
    it("turns the cancel answer into UserCancelledError, keeps reads working, and clears on begin_task", async () => {
        const studio = await connectReady()
        await server.call("begin_task", { title: "Muffle bars 5-8" })
        studio.cancel()
        await expect(server.call("run_script", { code: "x" })).rejects.toBeInstanceOf(UserCancelledError)
        expect((await server.call("get_context")).isError).toBe(false)
        await server.call("begin_task", { title: "Again" })
        expect(await server.call("run_script", { code: "x" })).toEqual({ text: "ok", isError: false })
    })
})
