import { describe, expect, it } from "vitest"
import { CANCELLED_MESSAGE, checkTools, encodeToolCall, isCancelledResult, parseStudioMessage } from "../src/index.ts"
import { FAKE_TOOLS } from "../src/testing/fake-studio.ts"

describe("parseStudioMessage", () => {
    it("reads the agent message", () => {
        const raw = JSON.stringify({ type: "agent", instructions: "rules", tools: FAKE_TOOLS })
        expect(parseStudioMessage(raw)).toEqual({ type: "agent", instructions: "rules", tools: FAKE_TOOLS })
    })

    it("reads a tool result", () => {
        const raw = JSON.stringify({ type: "tool-result", id: 7, text: "ok", isError: false })
        expect(parseStudioMessage(raw)).toEqual({ type: "tool-result", id: 7, text: "ok", isError: false })
    })

    it.each([
        ["invalid JSON", "{"],
        ["an array", "[]"],
        ["an unknown type", JSON.stringify({ type: "hello" })],
        ["a string id", JSON.stringify({ type: "tool-result", id: "7", text: "ok", isError: false })],
        ["a missing isError", JSON.stringify({ type: "tool-result", id: 7, text: "ok" })],
        ["tools that are not tools", JSON.stringify({ type: "agent", instructions: "", tools: [{ name: 1 }] })],
        ["missing instructions", JSON.stringify({ type: "agent", tools: [] })],
    ])("rejects %s", (_label, raw) => {
        expect(parseStudioMessage(raw)).toBeNull()
    })
})

describe("encodeToolCall", () => {
    it("matches what openDAW's isToolCall accepts", () => {
        expect(JSON.parse(encodeToolCall(3, "get_api", { part: 2 })))
            .toEqual({ id: 3, kind: "tool", name: "get_api", arguments: { part: 2 } })
    })
})

describe("checkTools", () => {
    it("accepts the five known tools in any order", () => {
        expect(checkTools([...FAKE_TOOLS].reverse()).ok).toBe(true)
    })

    it("names missing and extra tools", () => {
        const tools = [...FAKE_TOOLS.slice(1), { name: "new_tool", description: "", inputSchema: {} }]
        expect(checkTools(tools)).toEqual({ ok: false, missing: ["get_api"], extra: ["new_tool"] })
    })
})

describe("isCancelledResult", () => {
    it("recognises openDAW's cancel answer", () => {
        expect(isCancelledResult({ text: CANCELLED_MESSAGE, isError: true })).toBe(true)
    })

    it("ignores the same text when it is not an error", () => {
        expect(isCancelledResult({ text: CANCELLED_MESSAGE, isError: false })).toBe(false)
    })
})
