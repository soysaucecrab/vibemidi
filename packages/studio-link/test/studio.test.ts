import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
    parseContext,
    parseScriptResult,
    probeScript,
    Studio,
    StudioServer,
    ToolError,
    UnexpectedResultError,
    UserCancelledError,
    type StudioContext,
} from "../src/index.ts"
import { EMPTY_CONTEXT, FakeStudio, type FakeStudioOptions } from "../src/testing/fake-studio.ts"

const CONTEXT: StudioContext = {
    project: "Organ Toccata",
    editingDevice: { type: "AudioUnitBox", uuid: "a" },
    editingRegion: { type: "NoteRegionBox", uuid: "b" },
    selection: [{ type: "NoteEventBox", uuid: "c" }],
    playhead: 3840,
    loop: { enabled: true, from: 15360, to: 30720 },
}

describe("parseContext", () => {
    it("reads a full context", () => {
        expect(parseContext(JSON.stringify(CONTEXT, null, 2))).toEqual(CONTEXT)
    })

    it("reads the no-project context", () => {
        expect(parseContext(JSON.stringify(EMPTY_CONTEXT))).toEqual(EMPTY_CONTEXT)
    })

    it.each([
        ["invalid JSON", "{"],
        ["a numeric project", JSON.stringify({ ...CONTEXT, project: 1 })],
        ["a bad selection", JSON.stringify({ ...CONTEXT, selection: [{ uuid: "c" }] })],
        ["a missing loop", JSON.stringify({ ...CONTEXT, loop: undefined })],
        ["a string playhead", JSON.stringify({ ...CONTEXT, playhead: "0" })],
    ])("rejects %s", (_label, text) => {
        expect(parseContext(text)).toBeNull()
    })
})

describe("parseScriptResult", () => {
    it("parses JSON", () => {
        expect(parseScriptResult("{\"a\":1}")).toEqual({ a: 1 })
    })

    it("maps the bare ok to undefined", () => {
        expect(parseScriptResult("ok")).toBeUndefined()
    })

    it("refuses other text", () => {
        expect(() => parseScriptResult("done")).toThrow(UnexpectedResultError)
    })
})

describe("Studio", () => {
    let server: StudioServer
    let fake: FakeStudio
    let studio: Studio

    const setup = async (options: FakeStudioOptions = {}) => {
        const ready = server.waitForStudio({ timeoutMs: 2000 })
        fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, options)
        await ready
        studio = new Studio(server)
    }

    beforeEach(async () => {
        server = new StudioServer({ port: 0, callTimeoutMs: 1000 })
        await server.start()
    })

    afterEach(async () => {
        fake?.socket.terminate()
        await server.stop()
    })

    it("reads the context", async () => {
        await setup({ context: CONTEXT })
        expect(await studio.getContext()).toEqual(CONTEXT)
    })

    it("opens a task implicitly on read, and end_task closes it", async () => {
        await setup()
        await studio.getContext()
        expect(fake.task?.title).toBe("The agent is reading the project.")
        await studio.endTask()
        expect(fake.task).toBeNull()
        expect(fake.finishedTasks).toEqual(["The agent is reading the project."])
    })

    it("only renames an open task on begin_task, so reads and writes share one undo step", async () => {
        await setup()
        await studio.getContext()
        await studio.beginTask("Muffle")
        await studio.runScript(probeScript())
        await studio.endTask()
        expect(fake.finishedTasks).toEqual(["Muffle"])
    })

    it("sends template code and parses the result", async () => {
        await setup({ runScript: () => ({ text: "{\"name\":\"Song\"}", isError: false }) })
        expect(await studio.runScript(probeScript())).toEqual({ name: "Song" })
        expect(fake.calls[0]?.arguments).toEqual({ code: probeScript().code })
    })

    it("throws ToolError when a script fails", async () => {
        await setup({ runScript: () => ({ text: "Error: No project open", isError: true }) })
        await expect(studio.runScript(probeScript())).rejects.toBeInstanceOf(ToolError)
    })

    it("throws UserCancelledError after the user cancels", async () => {
        await setup()
        await studio.beginTask("Muffle")
        fake.cancel()
        await expect(studio.runScript(probeScript())).rejects.toBeInstanceOf(UserCancelledError)
    })

    it("sends one call at a time, even when asked concurrently", async () => {
        const log: string[] = []
        await setup({
            runScript: async code => {
                log.push(`start ${code}`)
                await new Promise(resolve => setTimeout(resolve, 30))
                log.push(`end ${code}`)
                return { text: JSON.stringify(code), isError: false }
            },
        })
        const [a, b] = await Promise.all([
            studio.runScript({ code: "1" } as Parameters<Studio["runScript"]>[0]),
            studio.runScript({ code: "2" } as Parameters<Studio["runScript"]>[0]),
        ])
        expect([a, b]).toEqual(["1", "2"])
        expect(log).toEqual(["start 1", "end 1", "start 2", "end 2"])
    })

    it("keeps the queue going after a failed call", async () => {
        await setup({ runScript: code => ({ text: code === "bad" ? "Error" : "\"fine\"", isError: code === "bad" }) })
        const bad = studio.runScript({ code: "bad" } as Parameters<Studio["runScript"]>[0])
        const good = studio.runScript({ code: "good" } as Parameters<Studio["runScript"]>[0])
        await expect(bad).rejects.toBeInstanceOf(ToolError)
        expect(await good).toBe("fine")
    })

    it("reads an API part", async () => {
        await setup({ apiParts: ["rules", "types"] })
        expect(await studio.getApi(2)).toBe("Part 2 of 2\n\ntypes")
        await expect(studio.getApi(3)).rejects.toThrow("There are 2 parts.")
    })
})
