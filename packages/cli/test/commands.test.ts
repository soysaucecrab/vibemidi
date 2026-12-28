import { StudioServer } from "@vibemidi/studio-link"
import { FAKE_TOOLS, FakeProject, FakeStudio, type FakeStudioOptions } from "@vibemidi/studio-link/testing"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import {
    EXIT_FAILED,
    EXIT_OK,
    EXIT_TOOLS_CHANGED,
    parseArgs,
    runCommand,
    summarizeRevampOrder,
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

const run = async (
    command: Exclude<CommandName, "eval-analysis">, options: FakeStudioOptions | null, waitMs = 2000, extra: Partial<Parameters<typeof runCommand>[1]> = {},
): Promise<number> => {
    const running = runCommand(command, {
        server,
        waitMs,
        out: line => out.push(line),
        err: line => err.push(line),
        ...extra,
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

describe("revamp-order", () => {
    it("runs the measurement in its own task and summarises slopes", async () => {
        const band = (order: number) => ({ enabled: true, order, frequency: 1000, q: 0.7 })
        const result = {
            cutoff: 1000,
            probes: [1980, 3960],
            sampleRate: 48000,
            runs: [
                { order: null, band: { ...band(0), enabled: false }, levels: [-20, -26] },
                { order: 0, band: band(0), levels: [-26, -38] },
                { order: 3, band: band(3), levels: [-44, -74] },
            ],
        }
        expect(await run("revamp-order", { runScript: () => ({ text: JSON.stringify(result), isError: false }) }))
            .toBe(EXIT_OK)
        expect(fake?.finishedTasks).toEqual(["VibeMIDI: measuring Revamp"])
        expect(err.join("\n")).toContain("order 0 (reads back 0, q 0.7): -6.0 -12.0  -> -6.0 dB/oct")
        expect(err.join("\n")).toContain("order 3 (reads back 3, q 0.7): -24.0 -48.0  -> -24.0 dB/oct")
    })

    it("needs a reference run", () => {
        expect(summarizeRevampOrder({ cutoff: 1000, probes: [], sampleRate: 48000, runs: [] })).toEqual(["No reference run"])
    })
})

describe("muffle", () => {
    it("muffles through tools and reports what it did", async () => {
        const project = new FakeProject()
        project.addUnit("Lead")
        const muffle = { recipe: "muffle", track: "Lead", fromBar: 5, toBar: 8, measure: false }
        expect(await run("muffle", { project }, 2000, { muffle })).toBe(EXIT_OK)
        expect(err.join("\n")).toMatch(/muffle on Lead bars 5-8 \(amount 0\.7\): Revamp lowPass\.frequency 20000 Hz -> \d+ Hz/)
        expect(project.data.units[0]?.valueTracks[0]?.regions).toHaveLength(1)
        expect(JSON.parse(out.join("\n")).edit.inverse[0].op).toBe("automation.revert")
    })

    it("reports a wrong track name without a stack trace", async () => {
        const project = new FakeProject()
        project.addUnit("Lead")
        const muffle = { recipe: "muffle", track: "Bass", fromBar: 5, toBar: 8, measure: false }
        expect(await run("muffle", { project }, 2000, { muffle })).toBe(EXIT_FAILED)
        expect(err.at(-1)).toBe('No track named "Bass". Tracks: Lead')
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

    it("reads muffle options", () => {
        expect(parseArgs(["muffle", "--track", "Lead Synth", "--from", "5", "--to", "8", "--amount", "0.4", "--no-measure"]))
            .toEqual({
                ok: true, command: "muffle", port: 8790, waitMs: 300_000,
                muffle: { recipe: "muffle", track: "Lead Synth", fromBar: 5, toBar: 8, amount: 0.4, measure: false },
            })
        expect(parseArgs(["muffle", "--track", "L", "--from", "1", "--to", "1"]))
            .toMatchObject({ ok: true, muffle: { measure: true } })
        expect(parseArgs(["shape", "--recipe", "spacious", "--track", "L", "--from", "1", "--to", "2"]))
            .toMatchObject({ ok: true, command: "shape", muffle: { recipe: "spacious" } })
    })

    it.each([
        [["muffle", "--from", "5", "--to", "8"]],
        [["shape", "--track", "L", "--from", "5", "--to", "8"]],
        [["shape", "--recipe", "sparkle", "--track", "L", "--from", "5", "--to", "8"]],
        [["muffle", "--recipe", "bright", "--track", "L", "--from", "5", "--to", "8"]],
        [["muffle", "--track", "L", "--from", "0", "--to", "8"]],
        [["muffle", "--track", "L", "--from", "8", "--to", "5"]],
        [["muffle", "--track", "L", "--from", "5", "--to", "8", "--amount", "2"]],
        [["context", "--track", "L"]],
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
