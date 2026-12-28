// Starts the MCP server for the Claude Code plugin. A plugin installed from a marketplace is a copy of the repository
// without node_modules, so the first start installs the runtime dependencies (npm install --omit=dev). Everything but
// JSON-RPC goes to stderr: stdout belongs to the MCP client.

import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
if (!existsSync(join(root, "node_modules", "@modelcontextprotocol", "sdk", "package.json"))) {
    process.stderr.write("[vibemidi] first start: installing dependencies (npm install --omit=dev)\n")
    const result = spawnSync("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: root, stdio: ["ignore", 2, 2] })
    if (result.status !== 0) {
        process.stderr.write(`[vibemidi] npm install failed (${result.error?.message ?? `exit ${result.status}`}). Run "npm install --omit=dev" in ${root} and restart.\n`)
        process.exit(1)
    }
}
await import(pathToFileURL(join(root, "packages", "mcp", "src", "main.ts")).href)
