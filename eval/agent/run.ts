// Agent evaluation (SPEC 9): each case sets up a song in the connected openDAW, sends its requests to a headless
// Claude Code with VibeMIDI's skill and server, and checks the resulting song, not the wording. The project open in
// openDAW is cleared for every case.
//   node --disable-warning=ExperimentalWarning eval/agent/run.ts [case ids]
// Results: eval/agent/out/<date>.json (git-ignored).

import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { loadSongScript, PeerClient, readOrCreatePeerToken, Studio } from "../../packages/studio-link/src/index.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, "..", "..")
const CASES = join(HERE, "cases")
const MAIN = join(ROOT, "packages", "mcp", "src", "main.ts")
const BAR = 3840

type Check =
    | { check: "tool_called"; tool: string }
    | { check: "device"; track: string; label: string }
    | { check: "notes_unchanged" }
    | { check: "notes_unchanged_outside"; track: string; from_bar: number; to_bar: number }
    | { check: "notes_fewer"; track: string; from_bar: number; to_bar: number }
    | { check: "notes_in"; track: string; from_bar: number; to_bar: number; min: number }
    | { check: "bars_at_least"; bars: number }
    | { check: "loop_enabled" }
    | { check: "check_passes" }
    | { check: "no_edits" }
    | { check: "reply_korean" }
    | { check: "reply_matches"; pattern: string }

type Case = {
    id: string
    about: string
    setup: { blueprint: string; start_bar: number; sections?: unknown[] }[]
    turns: string[]
    expect: Check[]
}

type Note = { track: string; start: number; duration: number; pitch: number }

const only = new Set(process.argv.slice(2))
const cases = readdirSync(CASES).filter(f => f.endsWith(".json") && f !== "base.json")
    .map(f => JSON.parse(readFileSync(join(CASES, f), "utf8")) as Case)
    .filter(c => only.size === 0 || only.has(c.id))

// our own MCP client into VibeMIDI, for setting up and inspecting songs
const client = new Client({ name: "agent-eval", version: "0" })
await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--disable-warning=ExperimentalWarning", MAIN], stderr: "ignore" }))
await new Promise(r => setTimeout(r, 1500))
const call = async (name: string, args: Record<string, unknown> = {}): Promise<{ error: boolean; json: Record<string, unknown> }> => {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { text: string }[] }
    const text = r.content[0]?.text ?? ""
    try {return { error: r.isError === true, json: JSON.parse(text) as Record<string, unknown> }} catch {return { error: true, json: { text } }}
}

const clear = async () => {
    const peer = await PeerClient.connect(8790, readOrCreatePeerToken())
    await peer.waitForStudio({ timeoutMs: 5000 })
    const studio = new Studio(peer)
    await studio.endTask().catch(() => undefined)
    await studio.beginTask("VibeMIDI eval: clear")
    await studio.runScript(loadSongScript({ name: "Untitled", bpm: 120, meter: [4, 4], duration: 8 * BAR, tracks: [] }))
    await studio.endTask()
    peer.close()
}

const allNotes = async (): Promise<Note[]> => {
    const song = (await call("get_song")).json as { units?: { label: string; kind: string }[] }
    const notes: Note[] = []
    for (const unit of song.units ?? []) {
        if (unit.kind !== "instrument") {continue}
        const read = (await call("read_notes", { track: unit.label, limit: 2000 })).json as { shown?: { bar: number; beat: number; midi: number; beats: number }[] }
        for (const n of read.shown ?? []) {notes.push({ track: unit.label, start: Math.round(((n.bar - 1) * 4 + n.beat - 1) * 960), duration: Math.round(n.beats * 960), pitch: n.midi })}
    }
    return notes
}

const key = (n: Note) => `${n.track}:${n.start}:${n.duration}:${n.pitch}`
const inBars = (n: Note, track: string, from: number, to: number) => n.track === track && n.start >= (from - 1) * BAR && n.start < to * BAR

type Run = { tools: string[]; reply: string; cost: number; turns: number }

const runClaude = (turns: readonly string[]): Run => {
    const cwd = mkdtempSync(join(tmpdir(), "vibemidi-agent-eval-"))
    mkdirSync(join(cwd, ".claude", "skills"), { recursive: true })
    symlinkSync(join(ROOT, "skills", "vibemidi"), join(cwd, ".claude", "skills", "vibemidi"))
    writeFileSync(join(cwd, "mcp.json"), JSON.stringify({ mcpServers: { vibemidi: { command: process.execPath, args: ["--disable-warning=ExperimentalWarning", MAIN] } } }))
    const allowed = ["status", "get_song", "get_focus", "analyze", "read_notes", "check", "measure", "shape_sound", "transform_notes", "write_notes",
        "set_automation", "set_mixer", "add_track", "compose_section", "fill_bars", "compare", "revert"].map(t => `mcp__vibemidi__${t}`)
    const run: Run = { tools: [], reply: "", cost: 0, turns: 0 }
    let session: string | null = null
    for (const turn of turns) {
        const args = ["-p", turn, "--output-format", "stream-json", "--verbose", "--mcp-config", "mcp.json", "--strict-mcp-config",
            "--allowedTools", ...allowed, "Skill", "Read", "--disallowedTools", "AskUserQuestion", "Bash", "Write", "Edit",
            ...(session === null ? [] : ["--resume", session])]
        const out = spawnSync("claude", args, { cwd, encoding: "utf8", timeout: 15 * 60_000, stdio: ["ignore", "pipe", "ignore"] })
        for (const line of (out.stdout ?? "").split("\n")) {
            let m: { type?: string; session_id?: string; total_cost_usd?: number; num_turns?: number; message?: { content?: unknown } }
            try {m = JSON.parse(line)} catch {continue}
            if (m.type === "result") {
                session = m.session_id ?? session
                run.cost += m.total_cost_usd ?? 0
                run.turns += m.num_turns ?? 0
            }
            if (m.type !== "assistant" || !Array.isArray(m.message?.content)) {continue}
            for (const c of m.message.content as { type: string; name?: string; text?: string }[]) {
                if (c.type === "tool_use" && c.name !== undefined) {run.tools.push(c.name.replace("mcp__vibemidi__", ""))}
                if (c.type === "text" && c.text !== undefined) {run.reply = c.text}
            }
        }
    }
    return run
}

const results: unknown[] = []
for (const c of cases) {
    await clear()
    for (const step of c.setup) {
        const base = JSON.parse(readFileSync(join(CASES, step.blueprint), "utf8")) as Record<string, unknown>
        const blueprint = step.sections === undefined ? base : { ...base, sections: step.sections }
        const sections = (blueprint.sections as unknown[]).length
        for (let s = 1; s <= sections; s++) {
            const written = await call("compose_section", { blueprint, section: s, start_bar: step.start_bar })
            if (written.error || written.json.written !== true) {throw new Error(`setup of ${c.id} failed: ${JSON.stringify(written.json).slice(0, 300)}`)}
        }
    }
    const before = await allNotes()
    const editsBefore = ((await call("status")).json.edits as number | undefined) ?? 0
    process.stderr.write(`${c.id}: ${c.turns.join(" / ")}\n`)
    const run = runClaude(c.turns)
    const after = await allNotes()
    const song = (await call("get_song")).json as { bars?: number; units?: { label: string; effects: { label: string }[] }[] }
    const verdicts = await Promise.all(c.expect.map(async (check): Promise<{ check: string; ok: boolean; detail?: string }> => {
        switch (check.check) {
            case "tool_called": return { check: `${check.check} ${check.tool}`, ok: run.tools.includes(check.tool), detail: run.tools.join(",") }
            case "device": {
                const labels = song.units?.find(u => u.label === check.track)?.effects.map(e => e.label) ?? []
                return { check: `device ${check.label} on ${check.track}`, ok: labels.includes(check.label), detail: labels.join(",") }
            }
            case "notes_unchanged": {
                const a = before.map(key).sort().join("|"), b = after.map(key).sort().join("|")
                return { check: "notes unchanged", ok: a === b, detail: `${before.length} -> ${after.length}` }
            }
            case "notes_unchanged_outside": {
                const outside = (list: Note[]) => list.filter(n => !inBars(n, check.track, check.from_bar, check.to_bar)).map(key).sort().join("|")
                return { check: `notes outside ${check.track} ${check.from_bar}-${check.to_bar} unchanged`, ok: outside(before) === outside(after) }
            }
            case "notes_fewer": {
                const count = (list: Note[]) => list.filter(n => inBars(n, check.track, check.from_bar, check.to_bar)).length
                return { check: `fewer notes in ${check.track} ${check.from_bar}-${check.to_bar}`, ok: count(after) < count(before), detail: `${count(before)} -> ${count(after)}` }
            }
            case "notes_in": {
                const count = after.filter(n => inBars(n, check.track, check.from_bar, check.to_bar)).length
                return { check: `notes in ${check.track} ${check.from_bar}-${check.to_bar}`, ok: count >= check.min, detail: String(count) }
            }
            case "bars_at_least": return { check: `at least ${check.bars} bars`, ok: (song.bars ?? 0) >= check.bars, detail: String(song.bars) }
            case "loop_enabled": {
                const focus = (await call("get_focus")).json
                return { check: "loop enabled", ok: focus.source === "loop", detail: `${focus.fromBar}-${focus.toBar}` }
            }
            case "check_passes": {
                const result = (await call("check", { style: "popular" })).json
                return { check: "checks pass", ok: result.passed === true, detail: `${result.errors} errors` }
            }
            case "no_edits": {
                const edits = ((await call("status")).json.edits as number | undefined) ?? 0
                return { check: "no edits", ok: edits === editsBefore, detail: `${editsBefore} -> ${edits}` }
            }
            case "reply_korean": return { check: "replies in Korean", ok: /[가-힣]/.test(run.reply) }
            case "reply_matches": return { check: `reply matches ${check.pattern}`, ok: new RegExp(check.pattern).test(run.reply), detail: run.reply.slice(0, 120) }
        }
    }))
    const passed = verdicts.every(v => v.ok)
    process.stderr.write(`  ${passed ? "PASS" : "FAIL"} $${run.cost.toFixed(2)}: ${verdicts.map(v => `${v.ok ? "ok" : "NO"} ${v.check}`).join("; ")}\n`)
    results.push({ id: c.id, passed, cost: run.cost, turns: run.turns, tools: run.tools, verdicts, reply: run.reply })
}
mkdirSync(join(HERE, "out"), { recursive: true })
const file = join(HERE, "out", `${new Date().toISOString().replace(/[:.]/g, "-")}.json`)
writeFileSync(file, JSON.stringify(results, null, 2))
process.stderr.write(`${results.filter(r => (r as { passed: boolean }).passed).length}/${results.length} passed; ${file}\n`)
await client.close()
