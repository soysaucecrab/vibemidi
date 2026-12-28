// Runs the blind comparison against the openDAW that is connected to VibeMIDI (shared connection), and writes the
// takes and a run log to eval/blind/out. Re-running skips takes that already exist; pass task ids to limit it.
//   node --disable-warning=ExperimentalWarning eval/blind/run.ts [T1 T3 ...]

import { spawn } from "node:child_process"
import { randomInt } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { parseMidi } from "../../packages/music-core/src/index.ts"
import {
    fitWav, loadSongScript, PeerClient, readNotesScript, readOrCreatePeerToken, renderWavScript, Studio,
    type ReadNotesResult, type RenderResult, type SongSpec, type SongTrack,
} from "../../packages/studio-link/src/index.ts"
import { BARS, BPM_FALLBACK, MARKERS, SONGS, TASKS, takeSeconds, UNATTENDED, type SongDef, type TaskDef } from "./tasks.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = join(HERE, "..", "..")
// VIBEMIDI_BLIND_OUT picks another kit folder, e.g. a second round with changed recipes
const OUT = process.env.VIBEMIDI_BLIND_OUT ?? join(HERE, "out")
const AUDIO = join(OUT, "audio")
const LOGS = join(OUT, "log")
const DATA = join(ROOT, "eval", "data", "pop909-cl", "POP909_processed")
const PPQN_BAR = 3840
const RUN_TIMEOUT_MS = 15 * 60_000

for (const dir of [OUT, AUDIO, LOGS]) {mkdirSync(dir, { recursive: true })}
const log = (line: string) => {process.stderr.write(`${line}\n`)}

// ---- songs ----

const TRACKS: readonly { readonly midiTrack: number; readonly label: string; readonly patch: SongTrack["patch"] }[] = [
    { midiTrack: 1, label: "Melody", patch: "lead" },
    { midiTrack: 2, label: "Bridge", patch: "soft" },
    { midiTrack: 3, label: "Piano", patch: "keys" },
]

const buildSong = (song: SongDef): SongSpec => {
    const midi = parseMidi(new Uint8Array(readFileSync(join(DATA, `${song.id}.mid`))))
    const scale = 960 / midi.ppq
    const from = (song.startBar - 1) * PPQN_BAR, to = from + BARS * PPQN_BAR
    const bpm = Math.round(60e6 / (midi.tempos[0]?.microsecondsPerQuarter ?? 60e6 / BPM_FALLBACK))
    const tracks = TRACKS.map(t => ({
        label: t.label,
        patch: t.patch,
        notes: midi.notes.filter(n => n.track === t.midiTrack)
            .map(n => ({ start: Math.round(n.start * scale), duration: Math.round(n.duration * scale), pitch: n.pitch, velocity: n.velocity / 127 }))
            .filter(n => n.start >= from && n.start < to)
            .map(n => ({ ...n, start: n.start - from, duration: Math.max(1, Math.min(n.duration, to - n.start)) })),
    })).filter(t => t.notes.length > 0)
    return {
        name: `POP909 ${song.id}`, bpm, meter: [4, 4], duration: BARS * PPQN_BAR, tracks,
        markers: MARKERS.map(m => ({ position: (m.bar - 1) * PPQN_BAR, label: m.label })),
    }
}

// ---- studio ----

const peer = await PeerClient.connect(8790, readOrCreatePeerToken())
await peer.waitForStudio({ timeoutMs: 5000 })
const studio = new Studio(peer)

const closeTask = async () => {await studio.endTask().catch(() => {})}


const render = async (path: string, bpm: number) => {
    await closeTask()
    const result = await studio.runScript(renderWavScript(), { timeoutMs: 180_000 }) as RenderResult
    await closeTask()
    const wav = fitWav(new Uint8Array(Buffer.from(result.wav, "base64")), takeSeconds(bpm))
    writeFileSync(path, wav)
    return wav
}

type Note = { readonly start: number; readonly duration: number; readonly pitch: number; readonly velocity: number }
const readSongNotes = async (): Promise<Record<string, Note[]>> => {
    const result = await studio.runScript(readNotesScript({ units: null, from: 0, to: null, limit: 20000 })) as ReadNotesResult
    await closeTask()
    return Object.fromEntries(result.units.map(u => [u.label, u.notes.map(n => ({ start: n.start, duration: n.duration, pitch: n.pitch, velocity: Math.round(n.velocity * 1000) / 1000 }))]))
}

const load = async (spec: SongSpec) => {
    await closeTask()
    await studio.beginTask(`Blind test: load ${spec.name}`)
    await studio.runScript(loadSongScript(spec))
    await closeTask()
    // read back: openDAW can drop a change and still answer as if it worked
    const notes = await readSongNotes()
    const want = Object.fromEntries(spec.tracks.map(t => [t.label, t.notes.length]))
    const got = Object.fromEntries(Object.entries(notes).map(([label, list]) => [label, list.length]))
    if (JSON.stringify(want) !== JSON.stringify(got)) {throw new Error(`Song not loaded: want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`)}
    return notes
}

// ---- measurement for the log ----

const samples = (wav: Uint8Array) => {
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
    const channels = view.getUint16(22, true), rate = view.getUint32(24, true)
    const frames = (wav.length - 44) / 2 / channels
    return { channels, rate, frames, at: (i: number, c: number) => view.getInt16(44 + (i * channels + c) * 2, true) / 32768 }
}

/** Per bar: energy of (take - original) relative to the original, in dB. Below about -40 dB is "unchanged". */
const barDifferenceDb = (original: Uint8Array, take: Uint8Array, bpm: number): number[] => {
    const a = samples(original), b = samples(take)
    const barFrames = Math.round(4 * 60 / bpm * a.rate)
    return Array.from({ length: BARS }, (_, bar) => {
        let diff = 0, ref = 0
        for (let i = bar * barFrames; i < Math.min((bar + 1) * barFrames, a.frames); i++) {
            for (let c = 0; c < a.channels; c++) {
                const x = a.at(i, c), y = b.at(i, c)
                diff += (y - x) ** 2
                ref += x ** 2
            }
        }
        return ref === 0 ? (diff === 0 ? -120 : 0) : Math.round(10 * Math.log10(Math.max(diff, 1e-12) / ref) * 10) / 10
    })
}

const key = (n: Note) => `${n.start}:${n.duration}:${n.pitch}:${n.velocity}`
/** Notes changed (removed or added) per track, inside and outside the task's bars. */
const noteChanges = (before: Record<string, Note[]>, after: Record<string, Note[]>, task: TaskDef) => {
    const report: Record<string, { inside: number; outside: number; before: number; after: number }> = {}
    for (const label of new Set([...Object.keys(before), ...Object.keys(after)])) {
        const b = new Set((before[label] ?? []).map(key)), a = new Set((after[label] ?? []).map(key))
        const changed = [...(before[label] ?? []).filter(n => !a.has(key(n))), ...(after[label] ?? []).filter(n => !b.has(key(n)))]
        const inScope = (n: Note) => label === task.scope.track && n.start >= (task.scope.fromBar - 1) * PPQN_BAR && n.start < task.scope.toBar * PPQN_BAR
        report[label] = { inside: changed.filter(inScope).length, outside: changed.filter(n => !inScope(n)).length, before: b.size, after: a.size }
    }
    return report
}

// ---- conditions ----

type Condition = "vibemidi" | "baseline"

const node = process.execPath
const mcpConfig = (condition: Condition) => condition === "vibemidi"
    ? { mcpServers: { vibemidi: { command: node, args: ["--disable-warning=ExperimentalWarning", join(ROOT, "packages/mcp/src/main.ts")] } } }
    : { mcpServers: { opendaw: { command: node, args: ["--disable-warning=ExperimentalWarning", join(HERE, "baseline-relay.ts")] } } }

const VIBEMIDI_TOOLS = ["status", "get_song", "get_focus", "analyze", "read_notes", "shape_sound", "transform_notes", "compare", "revert"].map(t => `mcp__vibemidi__${t}`)
const OPENDAW_TOOLS = ["get_api", "run_script", "begin_task", "end_task", "get_context"].map(t => `mcp__opendaw__${t}`)

type RunLog = {
    model: string | null
    cost: number | null
    turns: number | null
    seconds: number
    ok: boolean
    tools: { name: string; input: string; error?: boolean }[]
    reply: string
}

const runClaude = async (condition: Condition, prompt: string): Promise<RunLog> => {
    const cwd = mkdtempSync(join(tmpdir(), `vibemidi-blind-${condition}-`))
    writeFileSync(join(cwd, "mcp.json"), JSON.stringify(mcpConfig(condition)))
    if (condition === "vibemidi") {
        mkdirSync(join(cwd, ".claude", "skills"), { recursive: true })
        symlinkSync(join(ROOT, "skills", "vibemidi"), join(cwd, ".claude", "skills", "vibemidi"))
    }
    const args = ["-p", prompt, "--output-format", "stream-json", "--verbose", "--mcp-config", "mcp.json", "--strict-mcp-config",
        "--allowedTools", ...(condition === "vibemidi" ? [...VIBEMIDI_TOOLS, "Skill"] : OPENDAW_TOOLS),
        "--disallowedTools", ...(condition === "vibemidi" ? ["Bash", "Write", "Edit"] : ["Skill", "Bash", "Write", "Edit"])]
    const started = Date.now()
    const child = spawn("claude", args, { cwd, stdio: ["ignore", "pipe", "pipe"] })
    let stdout = ""
    child.stdout.on("data", chunk => {stdout += chunk})
    child.stderr.on("data", () => {})
    const timer = setTimeout(() => child.kill("SIGTERM"), RUN_TIMEOUT_MS)
    await new Promise<void>(resolve => child.on("close", () => resolve()))
    clearTimeout(timer)
    const result: RunLog = { model: null, cost: null, turns: null, seconds: Math.round((Date.now() - started) / 1000), ok: false, tools: [], reply: "" }
    const pending = new Map<string, RunLog["tools"][number]>()
    for (const line of stdout.split("\n")) {
        let m: { type?: string; subtype?: string; model?: string; message?: { content?: unknown }; total_cost_usd?: number; num_turns?: number; is_error?: boolean }
        try {m = JSON.parse(line)} catch {continue}
        if (m.type === "system" && m.subtype === "init") {result.model = m.model ?? null}
        const content = Array.isArray(m.message?.content) ? m.message.content as Record<string, unknown>[] : []
        for (const c of content) {
            if (m.type === "assistant" && c.type === "tool_use") {
                const entry = { name: String(c.name), input: JSON.stringify(c.input).slice(0, 400) }
                pending.set(String(c.id), entry)
                result.tools.push(entry)
            } else if (m.type === "assistant" && c.type === "text") {
                result.reply = String(c.text)
            } else if (m.type === "user" && c.type === "tool_result" && c.is_error === true) {
                const entry = pending.get(String(c.tool_use_id))
                if (entry !== undefined) {entry.error = true}
            }
        }
        if (m.type === "result") {
            result.cost = m.total_cost_usd ?? null
            result.turns = m.num_turns ?? null
            result.ok = m.is_error !== true && m.subtype === "success"
        }
    }
    return result
}

// ---- main ----

// X/Y are assigned only after all takes exist, balanced (half the tasks each way) and never printed: see shuffle()
const keyPath = join(OUT, "answer-key.json")
const shuffle = () => {
    if (existsSync(keyPath)) {return}
    const ids = TASKS.map(t => t.id)
    const xIsVibemidi = new Set<string>()
    while (xIsVibemidi.size < Math.floor(ids.length / 2)) {xIsVibemidi.add(ids[randomInt(ids.length)] as string)}
    const key = Object.fromEntries(ids.map(id => [id, xIsVibemidi.has(id) ? { X: "vibemidi", Y: "baseline" } : { X: "baseline", Y: "vibemidi" }]))
    writeFileSync(keyPath, JSON.stringify(key, null, 2), { mode: 0o600 })
}
const only = new Set(process.argv.slice(2))
const runsPath = join(LOGS, "runs.json")
const runs: Record<string, unknown> = existsSync(runsPath) ? JSON.parse(readFileSync(runsPath, "utf8")) : {}

for (const task of TASKS.filter(t => only.size === 0 || only.has(t.id))) {
    const song = SONGS.find(s => s.id === task.song)
    if (song === undefined) {throw new Error(`No song ${task.song}`)}
    const spec = buildSong(song)
    const originalPath = join(AUDIO, `song-${song.id}-original.wav`)
    const before = await load(spec)
    const original = existsSync(originalPath) ? new Uint8Array(readFileSync(originalPath)) : await render(originalPath, spec.bpm)
    for (const condition of ["vibemidi", "baseline"] as const) {
        const takePath = join(AUDIO, `${task.id}-${condition}.wav`)
        if (existsSync(takePath)) {
            log(`${task.id} ${condition}: exists, skipped`)
            continue
        }
        await load(spec)
        log(`${task.id} ${condition}: ${task.request}`)
        const run = await runClaude(condition, task.request + UNATTENDED)
        const after = await readSongNotes()
        const take = await render(takePath, spec.bpm)
        const entry = { task: task.id, condition, ...run, notes: noteChanges(before, after, task), barDifferenceDb: barDifferenceDb(original, take, spec.bpm) }
        runs[`${task.id}-${condition}`] = entry
        writeFileSync(runsPath, JSON.stringify(runs, null, 2))
        log(`  ${run.ok ? "ok" : "FAILED"} in ${run.seconds}s, $${run.cost?.toFixed(3)}, ${run.tools.length} tool calls; notes ${JSON.stringify(entry.notes)}`)
        log(`  bar difference dB: ${entry.barDifferenceDb.join(" ")}`)
    }
}
await load(buildSong(SONGS[0] as SongDef))
peer.close()
if (TASKS.every(t => (["vibemidi", "baseline"] as const).every(c => existsSync(join(AUDIO, `${t.id}-${c}.wav`))))) {shuffle()}
log("done")
