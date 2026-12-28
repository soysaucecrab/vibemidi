// Evaluation only, not part of VibeMIDI: the "without VibeMIDI" condition of the blind comparison (SPEC M3).
// Behaves like openDAW's official relay (scripts/mcp/relay.mjs): it hands the client openDAW's own instructions and
// tools unchanged, so the model writes JavaScript and runs it with run_script. It shares the openDAW connection the
// same way VibeMIDI's server does, so it can run while Claude Desktop holds the port.

import { Server } from "../../node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js"
import { StdioServerTransport } from "../../node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js"
import { CallToolRequestSchema, ListToolsRequestSchema } from "../../node_modules/@modelcontextprotocol/sdk/dist/esm/types.js"
import { StudioHost } from "../../packages/mcp/src/host.ts"

const log = (message: string) => {process.stderr.write(`[baseline] ${message}\n`)}
const host = new StudioHost({ log, callTimeoutMs: 120_000 })
await host.start()
const info = await host.waitForStudio({ timeoutMs: 15_000 }).catch(() => null)
const fallback = "These tools reach an openDAW studio in the browser. Call get_api with part 1 first, it starts with the rules."
const server = new Server({ name: "opendaw", version: "0.0.1" }, { capabilities: { tools: {} }, instructions: info?.instructions ?? fallback })
server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: (host.studioInfo?.tools ?? []).map(tool => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
}))
server.setRequestHandler(CallToolRequestSchema, async request => {
    try {
        const result = await host.call(request.params.name, request.params.arguments ?? {}, { timeoutMs: 120_000 })
        return { content: [{ type: "text", text: result.text }], isError: result.isError }
    } catch (error) {
        return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true }
    }
})
const transport = new StdioServerTransport()
transport.onclose = () => {void host.stop().then(() => process.exit(0))}
process.stdin.on("end", () => {void host.stop().then(() => process.exit(0))})
await server.connect(transport)
