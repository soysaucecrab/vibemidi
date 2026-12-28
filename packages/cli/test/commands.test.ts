import { StudioServer } from "@vibemidi/studio-link"
import { FAKE_TOOLS, FakeStudio, type FakeStudioOptions } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
    EXIT_FAILED,
    EXIT_OK,
    EXIT_TOOLS_CHANGED,
    parseArgs,
    runCommand,
    type CommandName,
} from "../src/commands.ts"

let server: StudioServer
let fake: FakeStudio | null = null
let out: string[]
let err: string[]

beforeEach(async () => {
    server = new StudioServer({ port: 0, callTimeoutMs: 1000 })
    await server.start()
    out = []
    err = []
    fake = null
})

afterEach(async () => {
    fake?.socket.terminate()
    await server.stop()
})

const run = async (command: CommandName, options: FakeStudioOptions | null, waitMs = 2000): Promise<number> => {
    const running = runCommand(command, {
        server,
        waitMs,
        out: line => out.push(line),
        err: line => err.push(line),
    })
    if (options !== null) {
        fake = await FakeStudio.connect(`ws://127.0.0.1:${server.address?.port}`, options)
    }
    return running
}

describe("context", () => {
    it("tells the user how to connect, prints the context, and closes the task", async () => {
        const context = {
            project: "Song",
            editingDevice: null,
            editingRegion: null,
            selection: [],
            playhead: 960,
            loop: { enabled: false, from: 0, to: 3840 },
        }
        expect(await run("context", { context })).toBe(EXIT_OK)
        expect(err[0]).toContain(`ws://127.0.0.1:${server.address?.port}`)
        expect(err[0]).toContain("Local Relay")
        expect(err[1]).toContain("get_api, run_script, begin_task, end_task, get_context")
        expect(JSON.parse(out.join("\n"))).toEqual(context)
        expect(fake?.task).toBeNull()
        expect(fake?.calls.map(call => call.name)).toEqual(["get_context", "end_task"])
    })

    it("stops when the tool list changed", async () => {
        const tools = FAKE_TOOLS.filter(tool => tool.name !== "run_script")
        expect(await run("context", { tools })).toBe(EXIT_TOOLS_CHANGED)
        expect(err.join("\n")).toContain("missing: run_script")
        expect(fake?.calls).toEqual([])
    })

    it("gives up when openDAW never connects", async () => {
        expect(await run("context", null, 20)).toBe(EXIT_FAILED)
        expect(err.at(-1)).toContain("No openDAW studio connected")
    })
})

describe("probe", () => {
    it("runs the read-only template inside its own task", async () => {
        const result = { name: "Song", bpm: 120, units: [] }
        const code = expect.stringContaining("openDAW.getProject()")
        expect(await run("probe", { runScript: () => ({ text: JSON.stringify(result), isError: false }) })).toBe(EXIT_OK)
        expect(JSON.parse(out.join("\n"))).toEqual(result)
        expect(fake?.calls.map(call => call.name)).toEqual(["begin_task", "run_script", "end_task"])
        expect(fake?.calls[1]?.arguments).toEqual({ code })
        expect(fake?.finishedTasks).toEqual(["VibeMIDI: reading the project"])
    })

    it("reports a script error and still closes the task", async () => {
        expect(await run("probe", { runScript: () => ({ text: "Error: No project", isError: true }) })).toBe(EXIT_FAILED)
        expect(err.at(-1)).toBe("run_script failed: Error: No project")
        expect(fake?.task).toBeNull()
    })
})

describe("parseArgs", () => {
    it("reads a command with defaults", () => {
        expect(parseArgs(["context"])).toEqual({ ok: true, command: "context", port: 8790, waitMs: 300_000 })
    })

    it("reads options", () => {
        expect(parseArgs(["--port", "9000", "probe", "--wait", "5"]))
            .toEqual({ ok: true, command: "probe", port: 9000, waitMs: 5000 })
    })

    it.each([
        [[]],
        [["nope"]],
        [["context", "--port"]],
        [["context", "--port", "70000"]],
        [["context", "--wait", "-1"]],
        [["context", "context"]],
    ])("rejects %j", argv => {
        expect(parseArgs(argv).ok).toBe(false)
    })
})
