// Builds the npm package in build/npm: TypeScript compiled to JavaScript (Node does not strip types inside
// node_modules), workspace imports rewritten to relative paths, and one package.json with the runtime dependencies.
// No bundler: the dependencies are installed by npm next to the package.
//   node --disable-warning=ExperimentalWarning scripts/build.ts

import { execFileSync } from "node:child_process"
import { copyFileSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const OUT = process.env.VIBEMIDI_BUILD_OUT ?? join(ROOT, "build", "npm")
const PACKAGES = ["music-core", "studio-link", "tools", "mcp"]

rmSync(OUT, { recursive: true, force: true })
execFileSync(process.execPath, [join(ROOT, "node_modules", "typescript", "bin", "tsc"), "-p", join(ROOT, "tsconfig.build.json"), "--outDir", OUT], { stdio: "inherit" })

const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : [path]
})
let rewritten = 0
for (const file of files(OUT).filter(f => f.endsWith(".js"))) {
    const source = readFileSync(file, "utf8")
    const next = source.replace(/(from\s+|import\s*\(\s*)"@vibemidi\/([a-z-]+)"/g, (_, lead: string, pkg: string) => {
        if (!PACKAGES.includes(pkg)) {throw new Error(`${file} imports @vibemidi/${pkg}, which is not shipped`)}
        let target = relative(dirname(file), join(OUT, pkg, "src", "index.js"))
        if (!target.startsWith(".")) {target = `./${target}`}
        rewritten++
        return `${lead}"${target}"`
    })
    if (/["']@vibemidi\//.test(next)) {throw new Error(`${file} still imports a workspace package`)}
    writeFileSync(file, next)
}

const manifests = PACKAGES.map(p => JSON.parse(readFileSync(join(ROOT, "packages", p, "package.json"), "utf8")) as { dependencies?: Record<string, string> })
const dependencies = Object.fromEntries(manifests.flatMap(m => Object.entries(m.dependencies ?? {})).filter(([name]) => !name.startsWith("@vibemidi/")).sort())
const root = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { license: string; engines: Record<string, string> }
const version = (JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")) as { version: string }).version
writeFileSync(join(OUT, "package.json"), `${JSON.stringify({
    name: "vibemidi",
    version,
    description: "MCP server that lets an MCP client understand, edit, compose and fill music in openDAW",
    license: root.license,
    homepage: "https://github.com/soysaucecrab/vibemidi",
    repository: { type: "git", url: "git+https://github.com/soysaucecrab/vibemidi.git" },
    type: "module",
    bin: { vibemidi: "mcp/src/main.js" },
    engines: root.engines,
    dependencies,
}, null, 2)}\n`)
copyFileSync(join(ROOT, "README.md"), join(OUT, "README.md"))
copyFileSync(join(ROOT, "LICENSE"), join(OUT, "LICENSE"))
process.stderr.write(`built ${OUT}: ${files(OUT).length} files, ${rewritten} workspace imports rewritten\n`)
