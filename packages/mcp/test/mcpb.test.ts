import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { describe, expect, it } from "vitest"

const ROOT = join(import.meta.dirname, "..", "..", "..")

describe("Claude Desktop bundle", () => {
    it("is self-contained: unpacked outside the repository it runs as its manifest says", async () => {
        const out = join(ROOT, "build", "test-vibemidi.mcpb")
        execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "scripts", "build-mcpb.ts")], {
            env: { ...process.env, VIBEMIDI_MCPB_STAGE: join(ROOT, "build", "test-mcpb"), VIBEMIDI_MCPB_OUT: out }, stdio: "pipe",
        })
        const dir = mkdtempSync(join(tmpdir(), "vibemidi-mcpb-"))
        execFileSync("unzip", ["-q", out, "-d", dir])
        const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
            manifest_version: string; server: { type: string; mcp_config: { command: string; args: string[] } }; tools: { name: string }[]
        }
        expect(manifest).toMatchObject({ manifest_version: "0.3", server: { type: "node", mcp_config: { command: "node" } } })
        const args = manifest.server.mcp_config.args.map(a => a.replaceAll("${__dirname}", dir))
        const client = new Client({ name: "mcpb-test", version: "0" })
        await client.connect(new StdioClientTransport({ command: process.execPath, args, cwd: dir, env: { PATH: process.env.PATH ?? "", VIBEMIDI_PORT: "0" }, stderr: "ignore" }))
        try {
            const tools = (await client.listTools()).tools.map(t => t.name).sort()
            expect(tools).toEqual(manifest.tools.map(t => t.name).sort())
        } finally {
            await client.close()
        }
    }, 180_000)
})
