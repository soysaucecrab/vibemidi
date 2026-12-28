import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { describe, expect, it } from "vitest"

const ROOT = join(import.meta.dirname, "..", "..", "..")
// inside the repository, so the compiled files find the repository's node_modules like an installed package would
const OUT = join(ROOT, "build", "test-npm")

describe("npm build", () => {
    it("compiles to JavaScript that runs without type stripping and lists every tool", async () => {
        execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", join(ROOT, "scripts", "build.ts")], { env: { ...process.env, VIBEMIDI_BUILD_OUT: OUT }, stdio: "pipe" })
        const manifest = JSON.parse(readFileSync(join(OUT, "package.json"), "utf8")) as { bin: Record<string, string>; dependencies: Record<string, string> }
        expect(Object.keys(manifest.dependencies)).toEqual(["@modelcontextprotocol/sdk", "ws", "zod"])
        expect(existsSync(join(OUT, "music-core", "src", "vocab", "sound.json"))).toBe(true)
        const main = join(OUT, manifest.bin.vibemidi!)
        expect(readFileSync(main, "utf8").startsWith("#!/usr/bin/env node")).toBe(true)
        const client = new Client({ name: "build-test", version: "0" })
        await client.connect(new StdioClientTransport({ command: process.execPath, args: [main], env: { ...process.env, VIBEMIDI_PORT: "0" } as Record<string, string>, stderr: "ignore" }))
        try {
            expect((await client.listTools()).tools).toHaveLength(12)
        } finally {
            await client.close()
        }
    }, 120_000)
})
