#!/usr/bin/env node
// VibeMIDI MCP server over stdio. stdout carries JSON-RPC only; everything else goes to stderr.

import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { join } from "node:path"
import { FileEditStore } from "./edit-store.ts"
import { createMcpServer } from "./server.ts"
import { StudioHost } from "./host.ts"

const log = (message: string): void => {process.stderr.write(`[vibemidi] ${message}\n`)}
// Guard stdout: any stray console.log would corrupt the JSON-RPC stream.
console.log = (...parts: unknown[]) => log(parts.map(String).join(" "))
console.info = console.log

const port = process.env.VIBEMIDI_PORT === undefined ? undefined : Number(process.env.VIBEMIDI_PORT)
const tokenDir = process.env.VIBEMIDI_TOKEN_DIR
const host = new StudioHost({ ...(port === undefined ? {} : { port }), ...(tokenDir === undefined ? {} : { tokenDir }), log })
await host.start()
const edits = new FileEditStore(tokenDir === undefined ? undefined : join(tokenDir, "edits"))
const server = createMcpServer(host, { edits })
const transport = new StdioServerTransport()
let closing = false
const shutdown = async () => {
    if (closing) {return}
    closing = true
    await host.stop().catch(() => undefined)
    process.exit(0)
}
transport.onclose = () => {void shutdown()}
process.stdin.on("end", () => {void shutdown()})
process.on("SIGTERM", () => {void shutdown()})
process.on("SIGINT", () => {void shutdown()})
await server.connect(transport)
