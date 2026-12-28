import { describeChanges, EditError, revertEdit, shapeSound } from "@vibemidi/tools"
import { VOCAB } from "@vibemidi/music-core"
import {
    automationExperimentScript,
    demoSongScript,
    dropTestDelayedScript,
    dropTestReadScript,
    dropTestUserScript,
    probeScript,
    revampBandsScript,
    revampOrderScript,
    Studio,
    StudioError,
    UserCancelledError,
    type AutomationExperimentResult,
    type RevampOrderResult,
    type StudioInfo,
    type CallOptions,
    type ToolCaller,
} from "@vibemidi/studio-link"

export const EXIT_OK = 0
export const EXIT_FAILED = 1
export const EXIT_TOOLS_CHANGED = 2
export const EXIT_USAGE = 64

export const COMMANDS = ["context", "probe", "muffle", "shape", "recipe-check", "revamp-bands", "eval-analysis", "demo", "revamp-order", "automation-test", "drop-test"] as const
export type CommandName = (typeof COMMANDS)[number]

export const isCommand = (value: string): value is CommandName => (COMMANDS as readonly string[]).includes(value)

export const USAGE = `Usage: npm run cli -- <command> [options]

Commands:
  context          Print get_context
  probe            Run a read-only script that lists the project's units
  muffle           Muffle bars of one track: --track <name> --from <bar> --to <bar> [--amount 0..1] [--no-measure]
  shape            Like muffle with any recipe: --recipe <id> (see the list below) and the same options
  recipe-check     Apply and revert every recipe on --track/--from/--to, and report what was measured
  demo             Put "Lead" and "Stereo Lead" arpeggios on an empty or fixture-only project
  revamp-bands     Read every band of the Revamp devices on --track (read-only)
  eval-analysis    Score key and chord analysis on POP909-CL: --data <folder> [--set test|dev] [--count n] (no openDAW needed)
                   test is a fixed 20-piece spread; tune on dev only
  revamp-order     Measure the Revamp low-pass slope for order 0..3 in a throwaway project
  automation-test  Measure automation outside its region in a throwaway project
  drop-test        Check whether openDAW drops a script's change when the studio changed meanwhile (edits Lead: undo after)

Options:
  --port    Port to listen on (default 8790, the port openDAW's Local Relay uses)
  --wait    Seconds to wait for openDAW to connect (default 300)

Recipes: ${VOCAB.map(entry => entry.id).join(", ")}`

export type Output = {
    readonly out: (line: string) => void
    readonly err: (line: string) => void
}

/** Bands below this level count as silent (matches tools' default floor) */
const SILENT_DB = -80

export type MuffleOptions = {
    readonly recipe: string
    /** recipe-check: run only this recipe */
    readonly only?: string
    readonly track: string
    readonly fromBar: number
    readonly toBar: number
    readonly amount?: number
    readonly measure: boolean
}

/** The CLI's way to openDAW: its own server, or a VibeMIDI process that already holds the port (shared connection). */
export type StudioLink = ToolCaller & {
    readonly studio: StudioInfo | null
    readonly address?: { readonly port: number } | null
    waitForStudio(options?: CallOptions): Promise<StudioInfo>
}

export type CommandDeps = Output & {
    readonly server: StudioLink
    readonly waitMs: number
    readonly signal?: AbortSignal
    readonly muffle?: MuffleOptions
}

const connectHelp = (port: number): string =>
    [
        `Listening on ws://127.0.0.1:${port}`,
        "In openDAW: menu > Connect Agent... > choose Local Relay (not Server) > Connect",
    ].join("\n")

const awaitStudio = async (deps: CommandDeps): Promise<StudioInfo | null> => {
    const { server, waitMs, signal, err } = deps
    if (server.studio === null) {err(server.address === undefined ? "Waiting for openDAW through the VibeMIDI process that holds the port" : connectHelp(server.address?.port ?? 0))}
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

const run: Record<Exclude<CommandName, "eval-analysis">, (studio: Studio, deps: CommandDeps) => Promise<unknown>> = {
    context: studio => studio.getContext(),
    probe: async studio => {
        await studio.beginTask("VibeMIDI: reading the project")
        return studio.runScript(probeScript())
    },
    shape: async (studio, deps) => run.muffle(studio, deps),
    "recipe-check": async (studio, deps) => {
        const options = deps.muffle
        if (options === undefined) {throw new EditError("recipe-check needs --track, --from and --to")}
        const rows = []
        for (const entry of VOCAB.filter(e => options.only === undefined || e.id === options.only)) {
            try {
                const result = await shapeSound(studio, {
                    track: options.track, fromBar: options.fromBar, toBar: options.toBar, recipe: entry.id,
                })
                const inside = result.measurement?.find(segment => !segment.guard)
                const guards = result.measurement?.filter(segment => segment.guard) ?? []
                const diff = (a: number | null | undefined, b: number | null | undefined) =>
                    a === null || a === undefined || b === null || b === undefined ? null : Math.round(10 * (b - a)) / 10
                const worstGuard = Math.max(0, ...guards.flatMap(g => [
                    ...(g.before.bandsDb ?? []).map((level, i) => Math.abs(diff(level, g.after.bandsDb?.[i]) ?? 0)),
                    Math.abs(diff(g.before.sideDb, g.after.sideDb) ?? 0),
                ]))
                const bands = entry.recipe.devices.some(device => device.key === "Revamp")
                    ? await studio.runScript(revampBandsScript(options.track)) : null
                await revertEdit(studio, result.edit)
                const row = {
                    revamp: bands,
                    recipe: entry.id,
                    ok: result.notes.length === 0,
                    changes: describeChanges(result.changes),
                    insideBandsDb: inside?.before.bandsDb?.map((level, i) => diff(level, inside.after.bandsDb?.[i])) ?? null,
                    insideLevelDb: diff(inside?.before.rmsDb, inside?.after.rmsDb),
                    insideSideDb: diff(inside?.before.sideDb, inside?.after.sideDb),
                    insideDifferenceDb: inside?.differenceDb ?? null,
                    worstGuardDb: worstGuard,
                    guards: guards.map(g => ({
                        segment: g.name,
                        bandsDb: g.before.bandsDb?.map((level, i) => diff(level, g.after.bandsDb?.[i])) ?? null,
                        sideDb: diff(g.before.sideDb, g.after.sideDb),
                    })),
                    notes: result.notes,
                }
                rows.push(row)
                deps.err(`${row.ok ? "ok  " : "NOTE"} ${entry.id.padEnd(10)} bands ${JSON.stringify(row.insideBandsDb)} level ${row.insideLevelDb} `
                    + `side ${row.insideSideDb} diff ${row.insideDifferenceDb} guard ${row.worstGuardDb}${row.notes.length ? `  ${row.notes.join(" ")}` : ""}`)
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error)
                rows.push({ recipe: entry.id, ok: false, error: message })
                deps.err(`FAIL ${entry.id.padEnd(10)} ${message}`)
                if (error instanceof UserCancelledError) {break}
            }
        }
        return rows
    },
    muffle: async (studio, deps) => {
        const options = deps.muffle
        if (options === undefined) {throw new EditError("muffle needs --track, --from and --to")}
        const result = await shapeSound(studio, {
            track: options.track,
            fromBar: options.fromBar,
            toBar: options.toBar,
            recipe: options.recipe,
            measure: options.measure,
            ...(options.amount === undefined ? {} : { amount: options.amount }),
        })
        deps.err(`${options.recipe} on ${options.track} bars ${options.fromBar}-${options.toBar} (amount ${result.amount}): `
            + `${describeChanges(result.changes)}. One undo in openDAW removes it.`)
        for (const segment of result.measurement ?? []) {
            const { before, after } = segment
            const delta = before.bandsDb === null || after.bandsDb === null ? "no audio" : after.bandsDb.map((level, i) => {
                const was = before.bandsDb?.[i] ?? -Infinity
                return Math.max(level, was) < SILENT_DB ? "--" : (level - was).toFixed(1)
            }).join(" ")
            deps.err(`  ${segment.name.padEnd(6)} ${segment.guard ? "(must not change)" : "(requested)      "} band change dB: ${delta}`)
        }
        for (const note of result.notes) {deps.err(`  note: ${note}`)}
        return result
    },
    "drop-test": async (studio, deps) => {
        const before = await studio.runScript(dropTestReadScript("Lead"))
        const a = studio.runScript(dropTestDelayedScript("Lead", -20, 1500))
        await new Promise(resolve => setTimeout(resolve, 300))
        const b = await studio.runScript(dropTestUserScript("Lead"))
        const resultA = await a
        const after = await studio.runScript(dropTestReadScript("Lead"))
        deps.err(`before ${JSON.stringify(before)}; B (user) ${JSON.stringify(b)}; A (delayed) ${JSON.stringify(resultA)}; after ${JSON.stringify(after)}`)
        return { before, b, a: resultA, after }
    },
    "revamp-bands": async (studio, deps) => studio.runScript(revampBandsScript(deps.muffle?.track ?? "Lead")),
    demo: async studio => {
        await studio.beginTask("VibeMIDI: demo song")
        return studio.runScript(demoSongScript())
    },
    "revamp-order": async (studio, deps) => {
        await studio.beginTask("VibeMIDI: measuring Revamp")
        const result = await studio.runScript(revampOrderScript(), { timeoutMs: 120_000 }) as RevampOrderResult
        for (const line of summarizeRevampOrder(result)) {deps.err(line)}
        return result
    },
    "automation-test": async (studio, deps) => {
        await studio.beginTask("VibeMIDI: measuring automation")
        const result = await studio.runScript(automationExperimentScript(), { timeoutMs: 180_000 }) as AutomationExperimentResult
        for (const line of summarizeAutomation(result)) {deps.err(line)}
        return result
    },
}

/** Per scenario and bar: level change against the reference scenario at each probe. */
export const summarizeAutomation = (result: AutomationExperimentResult): string[] => {
    const [reference, ...rest] = result.scenarios
    if (reference === undefined) {return ["No scenarios"]}
    const lines = [`Change against "${reference.name}" in dB at ${result.probes.join(", ")} Hz`]
    for (const scenario of rest) {
        lines.push(`  ${scenario.name}${scenario.error ? `: ERROR ${scenario.error.split("\n")[0]}` : ""}`)
        scenario.bars.forEach((levels, bar) => {
            const delta = levels.map((level, i) => level - (reference.bars[bar]?.[i] ?? 0))
            lines.push(`    bar ${bar + 1}: ${delta.map(d => d.toFixed(1).padStart(6)).join(" ")}`)
        })
    }
    return lines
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

export const runCommand = async (command: Exclude<CommandName, "eval-analysis">, deps: CommandDeps): Promise<number> => {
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
        } else if (error instanceof StudioError || error instanceof EditError) {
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
    | {
        readonly ok: true
        readonly command: CommandName
        readonly port: number
        readonly waitMs: number
        readonly muffle?: MuffleOptions
        readonly evaluation?: { readonly dir: string; readonly count: number; readonly set: "test" | "dev" }
    }
    | { readonly ok: false; readonly message: string }

const VALUE_FLAGS = new Set(["--port", "--wait", "--from", "--to", "--track", "--amount", "--recipe", "--data", "--count", "--set"])
const BOOLEAN_FLAGS = new Set(["--no-measure"])

const wholeNumber = (flag: string, raw: string | undefined, min: number, max = Number.MAX_SAFE_INTEGER): number | string => {
    const value = Number(raw)
    return Number.isInteger(value) && value >= min && value <= max ? value : `${flag} needs a whole number from ${min}`
}

export const parseArgs = (argv: readonly string[]): ParsedArgs => {
    let command: CommandName | null = null
    const values = new Map<string, string>()
    const flags = new Set<string>()
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i] as string
        if (VALUE_FLAGS.has(arg)) {
            const value = argv[++i]
            if (value === undefined) {return { ok: false, message: `${arg} needs a value` }}
            values.set(arg, value)
        } else if (BOOLEAN_FLAGS.has(arg)) {
            flags.add(arg)
        } else if (command === null && isCommand(arg)) {
            command = arg
        } else {
            return { ok: false, message: `Unknown argument: ${arg}` }
        }
    }
    if (command === null) {return { ok: false, message: "No command given" }}
    const port = wholeNumber("--port", values.get("--port") ?? "8790", 0, 65535)
    const wait = wholeNumber("--wait", values.get("--wait") ?? "300", 0)
    if (typeof port === "string") {return { ok: false, message: port }}
    if (typeof wait === "string") {return { ok: false, message: wait }}
    const base = { ok: true as const, command, port, waitMs: wait * 1000 }
    if (command === "eval-analysis") {
        const dir = values.get("--data")
        const count = wholeNumber("--count", values.get("--count") ?? "20", 1)
        if (dir === undefined) {return { ok: false, message: "eval-analysis needs --data <folder of .mid files>" }}
        if (typeof count === "string") {return { ok: false, message: count }}
        const set = values.get("--set") ?? "test"
        if (set !== "test" && set !== "dev") {return { ok: false, message: "--set must be test or dev" }}
        return { ...base, evaluation: { dir, count, set } }
    }
    if (command === "revamp-bands") {
        const track = values.get("--track")
        return track === undefined ? { ok: false, message: "revamp-bands needs --track" }
            : { ...base, muffle: { recipe: "muffle", track, fromBar: 1, toBar: 1, measure: false } }
    }
    if (command !== "muffle" && command !== "shape" && command !== "recipe-check") {
        const stray = [...values.keys(), ...flags].find(flag => !["--port", "--wait"].includes(flag))
        return stray === undefined ? base : { ok: false, message: `${stray} only applies to muffle and shape` }
    }
    const recipe = command === "muffle" ? "muffle" : values.get("--recipe") ?? (command === "recipe-check" ? "muffle" : undefined)
    if (recipe === undefined) {return { ok: false, message: "shape needs --recipe <id>" }}
    if (!VOCAB.some(entry => entry.id === recipe)) {return { ok: false, message: `Unknown recipe ${recipe}. Recipes: ${VOCAB.map(e => e.id).join(", ")}` }}
    if (command === "muffle" && values.has("--recipe")) {return { ok: false, message: "--recipe only applies to shape and recipe-check" }}
    const track = values.get("--track")
    if (track === undefined || track.trim() === "") {return { ok: false, message: "muffle needs --track <name>" }}
    const fromBar = wholeNumber("--from", values.get("--from"), 1)
    const toBar = wholeNumber("--to", values.get("--to"), 1)
    if (typeof fromBar === "string") {return { ok: false, message: fromBar }}
    if (typeof toBar === "string") {return { ok: false, message: toBar }}
    if (toBar < fromBar) {return { ok: false, message: "--to must not be before --from" }}
    const rawAmount = values.get("--amount")
    const amount = rawAmount === undefined ? undefined : Number(rawAmount)
    if (amount !== undefined && !(amount >= 0 && amount <= 1)) {return { ok: false, message: "--amount must be between 0 and 1" }}
    return {
        ...base,
        muffle: {
            recipe, track, fromBar, toBar, measure: !flags.has("--no-measure"),
            ...(amount === undefined ? {} : { amount }),
            ...(command === "recipe-check" && values.has("--recipe") ? { only: recipe } : {}),
        },
    }
}
