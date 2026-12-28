import {
    probeScript,
    revampOrderScript,
    Studio,
    StudioError,
    UserCancelledError,
    type RevampOrderResult,
    type StudioInfo,
    type StudioServer,
} from "@vibemidi/studio-link"

export const EXIT_OK = 0
export const EXIT_FAILED = 1
export const EXIT_TOOLS_CHANGED = 2
export const EXIT_USAGE = 64

export const COMMANDS = ["context", "probe", "revamp-order"] as const
export type CommandName = (typeof COMMANDS)[number]

export const isCommand = (value: string): value is CommandName => (COMMANDS as readonly string[]).includes(value)

export const USAGE = `Usage: npm run cli -- <command> [--port <n>] [--wait <seconds>]

Commands:
  context   Wait for openDAW, print get_context
  probe     Wait for openDAW, run a read-only script that lists the project's units
  revamp-order  Measure the Revamp low-pass slope for order 0..3 in a throwaway project

Options:
  --port    Port to listen on (default 8790, the port openDAW's Local Relay uses)
  --wait    Seconds to wait for openDAW to connect (default 300)`

export type Output = {
    readonly out: (line: string) => void
    readonly err: (line: string) => void
}

export type CommandDeps = Output & {
    readonly server: StudioServer
    readonly waitMs: number
    readonly signal?: AbortSignal
}

const connectHelp = (port: number): string =>
    [
        `Listening on ws://127.0.0.1:${port}`,
        "In openDAW: menu > Connect Agent... > choose Local Relay (not Server) > Connect",
    ].join("\n")

const awaitStudio = async (deps: CommandDeps): Promise<StudioInfo | null> => {
    const { server, waitMs, signal, err } = deps
    if (server.studio === null) {err(connectHelp(server.address?.port ?? 0))}
    const info = await server.waitForStudio({ timeoutMs: waitMs, ...(signal ? { signal } : {}) })
    err(`openDAW connected from ${info.origin}. Tools: ${info.tools.map(tool => tool.name).join(", ")}`)
    if (!info.toolCheck.ok) {
        err("openDAW's tool list differs from the one VibeMIDI was built for. Stopping.")
        if (info.toolCheck.missing.length > 0) {err(`  missing: ${info.toolCheck.missing.join(", ")}`)}
        if (info.toolCheck.extra.length > 0) {err(`  new: ${info.toolCheck.extra.join(", ")}`)}
        return null
    }
    return info
}

/** Closes openDAW's task dialog. Reads open one implicitly, so every command ends with this. */
const closeTask = async (studio: Studio, deps: CommandDeps): Promise<void> => {
    try {
        await studio.endTask()
    } catch (error) {
        deps.err(`Could not close the task in openDAW: ${error instanceof Error ? error.message : String(error)}`)
    }
}

const run: Record<CommandName, (studio: Studio, deps: CommandDeps) => Promise<unknown>> = {
    context: studio => studio.getContext(),
    probe: async studio => {
        await studio.beginTask("VibeMIDI: reading the project")
        return studio.runScript(probeScript())
    },
    "revamp-order": async (studio, deps) => {
        await studio.beginTask("VibeMIDI: measuring Revamp")
        const result = await studio.runScript(revampOrderScript(), { timeoutMs: 120_000 }) as RevampOrderResult
        for (const line of summarizeRevampOrder(result)) {deps.err(line)}
        return result
    },
}

/** One line per order: attenuation against the reference at each probe, and the slope over the top octave pair. */
export const summarizeRevampOrder = (result: RevampOrderResult): string[] => {
    const reference = result.runs.find(run => run.order === null)
    if (reference === undefined) {return ["No reference run"]}
    const { probes } = result
    const lines = [`Revamp low-pass at ${result.cutoff} Hz, attenuation in dB at ${probes.join(", ")} Hz`]
    for (const run of result.runs) {
        if (run.order === null) {continue}
        const attenuation = run.levels.map((level, i) => level - (reference.levels[i] ?? 0))
        const last = probes.length - 1
        const octaves = Math.log2((probes[last] ?? 1) / (probes[last - 1] ?? 1))
        const slope = ((attenuation[last] ?? 0) - (attenuation[last - 1] ?? 0)) / octaves
        lines.push(`  order ${run.order} (reads back ${run.band.order}, q ${run.band.q}): `
            + `${attenuation.map(a => a.toFixed(1)).join(" ")}  -> ${slope.toFixed(1)} dB/oct`)
    }
    return lines
}

export const runCommand = async (command: CommandName, deps: CommandDeps): Promise<number> => {
    try {
        if (await awaitStudio(deps) === null) {return EXIT_TOOLS_CHANGED}
        const studio = new Studio(deps.server)
        try {
            deps.out(JSON.stringify(await run[command](studio, deps), null, 2))
        } finally {
            await closeTask(studio, deps)
        }
        return EXIT_OK
    } catch (error) {
        if (error instanceof UserCancelledError) {
            deps.err("Cancelled in openDAW. Nothing was changed.")
        } else if (error instanceof StudioError) {
            deps.err(error.message)
        } else if (error instanceof Error && error.name === "AbortError") {
            deps.err("Stopped.")
        } else {
            throw error
        }
        return EXIT_FAILED
    }
}

export type ParsedArgs =
    | { readonly ok: true; readonly command: CommandName; readonly port: number; readonly waitMs: number }
    | { readonly ok: false; readonly message: string }

export const parseArgs = (argv: readonly string[]): ParsedArgs => {
    let command: CommandName | null = null
    let port = 8790
    let waitSeconds = 300
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i] as string
        if (arg === "--port" || arg === "--wait") {
            const value = Number(argv[++i])
            if (!Number.isInteger(value) || value < 0 || (arg === "--port" && value > 65535)) {
                return { ok: false, message: `${arg} needs a whole number` }
            }
            if (arg === "--port") {port = value} else {waitSeconds = value}
        } else if (command === null && isCommand(arg)) {
            command = arg
        } else {
            return { ok: false, message: `Unknown argument: ${arg}` }
        }
    }
    if (command === null) {return { ok: false, message: "No command given" }}
    return { ok: true, command, port, waitMs: waitSeconds * 1000 }
}
