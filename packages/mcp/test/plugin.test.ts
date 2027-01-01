import { execFileSync, execSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { describe, expect, it } from "vitest"

const ROOT = join(import.meta.dirname, "..", "..", "..")

describe("Claude Code plugin", () => {
    it("starts from a fresh copy of the repository, installing its dependencies on first start", async () => {
        // the committed tree plus working changes, without node_modules: what a marketplace install gets
        const dir = mkdtempSync(join(tmpdir(), "vibemidi-plugin-"))
        const tree = execSync("git stash create || git rev-parse HEAD", { cwd: ROOT, encoding: "utf8" }).trim() || "HEAD"
        execSync(`git archive --format=tar ${tree} | tar -x -C ${JSON.stringify(dir)}`, { cwd: ROOT })
        execFileSync("cp", [join(ROOT, ".claude-plugin", "plugin.json"), join(dir, ".claude-plugin", "plugin.json")])
        execFileSync("cp", [join(ROOT, "scripts", "plugin-server.ts"), join(dir, "scripts", "plugin-server.ts")])
        const plugin = JSON.parse(readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8")) as { mcpServers: Record<string, { command: string; args: string[] }> }
        const server = plugin.mcpServers.vibemidi!
        const client = new Client({ name: "plugin-test", version: "0" })
        await client.connect(new StdioClientTransport({
            command: process.execPath, args: server.args.map(a => a.replaceAll("${CLAUDE_PLUGIN_ROOT}", dir)), cwd: dir,
            // npm only from its local cache in tests: nothing is downloaded
            env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", npm_config_offline: "true", VIBEMIDI_PORT: "0" }, stderr: "ignore",
        }))
        try {
            expect((await client.listTools()).tools).toHaveLength(18)
        } finally {
            await client.close()
        }
    }, 180_000)
})
