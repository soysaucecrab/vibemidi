export class StudioError extends Error {
    override name = "StudioError"
}

/** No openDAW studio is connected. */
export class NotConnectedError extends StudioError {
    override name = "NotConnectedError"
    constructor() {
        super("No openDAW studio is connected. In openDAW: menu > Connect Agent... > Local Relay > Connect.")
    }
}

/** The studio disconnected before it answered. Whether the call took effect is unknown. */
export class DisconnectedError extends StudioError {
    override name = "DisconnectedError"
    readonly tool: string
    constructor(tool: string) {
        super(`The studio disconnected before answering ${tool}. Whether it took effect is unknown.`)
        this.tool = tool
    }
}

/** The studio did not answer in time. openDAW drops malformed calls without a reply. */
export class CallTimeoutError extends StudioError {
    override name = "CallTimeoutError"
    readonly tool: string
    readonly timeoutMs: number
    constructor(tool: string, timeoutMs: number) {
        super(`The studio did not answer ${tool} within ${timeoutMs} ms.`)
        this.tool = tool
        this.timeoutMs = timeoutMs
    }
}

/** The user pressed Cancel in openDAW's task dialog. Stop and report what was done. */
export class UserCancelledError extends StudioError {
    override name = "UserCancelledError"
}

/** A tool answered with isError. */
export class ToolError extends StudioError {
    override name = "ToolError"
    readonly tool: string
    readonly text: string
    constructor(tool: string, text: string) {
        super(`${tool} failed: ${text}`)
        this.tool = tool
        this.text = text
    }
}

/** The studio answered, but not in the shape this version expects. */
export class UnexpectedResultError extends StudioError {
    override name = "UnexpectedResultError"
    readonly tool: string
    readonly text: string
    constructor(tool: string, text: string) {
        super(`${tool} returned an unexpected result: ${text.slice(0, 200)}`)
        this.tool = tool
        this.text = text
    }
}

/** No studio connected within the given time. */
export class WaitTimeoutError extends StudioError {
    override name = "WaitTimeoutError"
    readonly timeoutMs: number
    constructor(timeoutMs: number) {
        super(`No openDAW studio connected within ${Math.round(timeoutMs / 1000)} s.`)
        this.timeoutMs = timeoutMs
    }
}
