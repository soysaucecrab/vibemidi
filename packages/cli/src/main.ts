import { StudioServer } from "@vibemidi/studio-link"
import { EXIT_FAILED, EXIT_USAGE, parseArgs, runCommand, USAGE } from "./commands.ts"

const main = async (argv: readonly string[]): Promise<number> => {
    const out = (line: string) => process.stdout.write(`${line}\n`)
    const err = (line: string) => process.stderr.write(`${line}\n`)
    if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
        out(USAGE)
        return 0
    }
    const args = parseArgs(argv)
    if (!args.ok) {
        err(`${args.message}\n\n${USAGE}`)
        return EXIT_USAGE
    }
    const server = new StudioServer({ port: args.port })
    try {
        await server.start()
    } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
            err(`Port ${args.port} is in use. Is the official openDAW relay or another VibeMIDI running?`)
            return EXIT_FAILED
        }
        throw error
    }
    const controller = new AbortController()
    const onSignal = () => controller.abort()
    process.once("SIGINT", onSignal)
    try {
        return await runCommand(args.command, {
            server, out, err, waitMs: args.waitMs, signal: controller.signal, ...(args.muffle ? { muffle: args.muffle } : {}),
        })
    } finally {
        process.off("SIGINT", onSignal)
        await server.stop()
    }
}

process.exitCode = await main(process.argv.slice(2))
