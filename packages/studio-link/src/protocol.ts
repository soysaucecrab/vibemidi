// Wire format between openDAW's AgentConnection and a local relay.
// Source of truth: openDAW packages/app/studio/src/script/AgentConnection.ts (a5a682c).

export const DEFAULT_PORT = 8790
export const HOST = "127.0.0.1"

export const ALLOWED_ORIGINS: readonly string[] = [
    "https://opendaw.studio",
    "https://localhost:8080",
    "http://localhost:8080",
]

export const EXPECTED_TOOLS = ["get_api", "run_script", "begin_task", "end_task", "get_context"] as const
export type StudioToolName = (typeof EXPECTED_TOOLS)[number]

/** Exact text openDAW returns from run_script after the user pressed Cancel. */
export const CANCELLED_MESSAGE = "The user cancelled. Stop and report what you did so far."

export type StudioTool = {
    readonly name: string
    readonly description: string
    readonly inputSchema: Readonly<Record<string, unknown>>
}

export type AgentMessage = {
    readonly type: "agent"
    readonly instructions: string
    readonly tools: readonly StudioTool[]
}

export type ToolResultMessage = {
    readonly type: "tool-result"
    readonly id: number
    readonly text: string
    readonly isError: boolean
}

export type StudioMessage = AgentMessage | ToolResultMessage

export type ToolCallMessage = {
    readonly id: number
    readonly kind: "tool"
    readonly name: string
    readonly arguments: Readonly<Record<string, unknown>>
}

export type ToolResult = { readonly text: string; readonly isError: boolean }

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value)

const isTool = (value: unknown): value is StudioTool =>
    isRecord(value) && typeof value.name === "string" && typeof value.description === "string"
    && isRecord(value.inputSchema)

/** Parses one frame from openDAW. Returns null for anything that is not a known, well-formed message. */
export const parseStudioMessage = (raw: string): StudioMessage | null => {
    let value: unknown
    try {
        value = JSON.parse(raw)
    } catch {
        return null
    }
    if (!isRecord(value)) {return null}
    if (value.type === "agent") {
        if (typeof value.instructions !== "string" || !Array.isArray(value.tools) || !value.tools.every(isTool)) {
            return null
        }
        return { type: "agent", instructions: value.instructions, tools: value.tools }
    }
    if (value.type === "tool-result") {
        if (typeof value.id !== "number" || typeof value.text !== "string" || typeof value.isError !== "boolean") {
            return null
        }
        return { type: "tool-result", id: value.id, text: value.text, isError: value.isError }
    }
    return null
}

export const encodeToolCall = (id: number, name: string, args: Readonly<Record<string, unknown>>): string => {
    const message: ToolCallMessage = { id, kind: "tool", name, arguments: args }
    return JSON.stringify(message)
}

export type ToolCheck = { readonly ok: boolean; readonly missing: readonly string[]; readonly extra: readonly string[] }

/** Compares the tools openDAW announced with the ones this version was built against. */
export const checkTools = (tools: readonly StudioTool[]): ToolCheck => {
    const names = new Set(tools.map(tool => tool.name))
    const expected = new Set<string>(EXPECTED_TOOLS)
    const missing = EXPECTED_TOOLS.filter(name => !names.has(name))
    const extra = [...names].filter(name => !expected.has(name))
    return { ok: missing.length === 0 && extra.length === 0, missing, extra }
}

export const isCancelledResult = (result: ToolResult): boolean =>
    result.isError && result.text.startsWith("The user cancelled")
