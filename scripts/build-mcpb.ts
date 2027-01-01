// Builds the Claude Desktop bundle build/vibemidi.mcpb: the compiled server (scripts/build.ts) with its runtime
// dependencies installed from npm's local cache (--offline: nothing is downloaded), a manifest.json, zipped.
//   node --disable-warning=ExperimentalWarning scripts/build-mcpb.ts
// Manifest format: https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md (manifest_version 0.3)

import { execFileSync } from "node:child_process"
import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..")
const STAGE = process.env.VIBEMIDI_MCPB_STAGE ?? join(ROOT, "build", "mcpb")
const OUT = process.env.VIBEMIDI_MCPB_OUT ?? join(ROOT, "build", "vibemidi.mcpb")
const SERVER = join(STAGE, "server")

rmSync(STAGE, { recursive: true, force: true })
rmSync(OUT, { force: true })
execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "scripts", "build.ts")], { env: { ...process.env, VIBEMIDI_BUILD_OUT: SERVER }, stdio: "inherit" })
execFileSync("npm", ["install", "--offline", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund", "--no-package-lock"], { cwd: SERVER, stdio: "inherit" })

const pkg = JSON.parse(readFileSync(join(SERVER, "package.json"), "utf8")) as { version: string; description: string; license: string; bin: Record<string, string> }
const entry = `server/${pkg.bin.vibemidi}`
const manifest = {
    manifest_version: "0.3",
    name: "vibemidi",
    display_name: "VibeMIDI for openDAW",
    version: pkg.version,
    description: pkg.description,
    long_description: "Talk to openDAW in your browser: analyse the song, shape sound over bars, change notes, compose new pieces and fill empty bars. "
        + "In openDAW open Connect Agent... > Local Relay > Connect. Song details (track names, notes) go to the model provider of your client.",
    author: { name: "VibeMIDI" },
    license: pkg.license,
    keywords: ["opendaw", "music", "midi", "daw", "composition"],
    server: {
        type: "node",
        entry_point: entry,
        mcp_config: { command: "node", args: [`\${__dirname}/${entry}`] },
    },
    tools: [
        "status", "get_song", "get_focus", "analyze", "read_notes", "check", "measure", "shape_sound", "transform_notes", "write_notes",
        "set_automation", "set_mixer", "add_track", "compose_section", "fill_bars", "perform", "compare", "revert",
    ].map(name => ({ name })),
}
writeFileSync(join(STAGE, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`)
execFileSync("zip", ["-qr", OUT, "manifest.json", "server"], { cwd: STAGE, stdio: "inherit" })
process.stderr.write(`built ${OUT}\n`)
