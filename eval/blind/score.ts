// Tallies listeners' result files against the answer key.
//   node --disable-warning=ExperimentalWarning eval/blind/score.ts result1.json result2.json ...

import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { TASKS } from "./tasks.ts"

const HERE = dirname(fileURLToPath(import.meta.url))
type Condition = "vibemidi" | "baseline"
const answerKey = JSON.parse(readFileSync(join(process.env.VIBEMIDI_BLIND_OUT ?? join(HERE, "out"), "answer-key.json"), "utf8")) as Record<string, { X: Condition; Y: Condition }>
type Result = { who: string; background: string; answers: Record<string, string> }
const results = process.argv.slice(2).map(path => JSON.parse(readFileSync(path, "utf8")) as Result)
if (results.length === 0) {
    process.stderr.write("usage: score.ts result.json ...\n")
    process.exit(1)
}

type Tally = { follow: number[]; music: number[]; side: number[]; wins: number }
const empty = (): Tally => ({ follow: [], music: [], side: [], wins: 0 })
type Pair = Record<Condition, Tally>
const total: Pair = { vibemidi: empty(), baseline: empty() }
const perTask: Record<string, Pair & { same: number; neither: number }> = {}
const mean = (xs: number[]) => xs.length === 0 ? "-" : (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2)

for (const result of results) {
    for (const task of TASKS) {
        const key = answerKey[task.id]
        if (key === undefined) {continue}
        const row = perTask[task.id] ??= { vibemidi: empty(), baseline: empty(), same: 0, neither: 0 }
        for (const side of ["X", "Y"] as const) {
            const condition = key[side]
            for (const [field, name] of [["follow", "follow"], ["music", "music"], ["side", "side"]] as const) {
                const value = result.answers[`${task.id}.${name}${side}`]
                if (value === undefined) {continue}
                row[condition][field].push(Number(value))
                total[condition][field].push(Number(value))
            }
        }
        const prefer = result.answers[`${task.id}.prefer`]
        if (prefer === "X" || prefer === "Y") {
            row[key[prefer]].wins++
            total[key[prefer]].wins++
        } else if (prefer === "same") {row.same++} else if (prefer === "neither") {row.neither++}
    }
}

const line = (label: string, t: Pair) =>
    `${label.padEnd(8)} follow  VibeMIDI ${mean(t.vibemidi.follow)} vs baseline ${mean(t.baseline.follow)} | `
    + `music ${mean(t.vibemidi.music)} vs ${mean(t.baseline.music)} | `
    + `side effects (0 none, 2 a lot) ${mean(t.vibemidi.side)} vs ${mean(t.baseline.side)} | `
    + `preferred ${t.vibemidi.wins} vs ${t.baseline.wins}`
console.log(`${results.length} listeners: ${results.map(r => `${r.who || "?"} (${r.background || "?"})`).join(", ")}`)
for (const task of TASKS) {
    const row = perTask[task.id]
    if (row !== undefined) {console.log(`${line(task.id, row)}, same ${row.same}, neither ${row.neither}  — ${task.request}`)}
}
console.log(line("all", total))
