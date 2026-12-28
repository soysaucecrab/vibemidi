import { PeerClient, readOrCreatePeerToken, StudioServer } from "@vibemidi/studio-link"
import { EXIT_FAILED, EXIT_USAGE, parseArgs, runCommand, USAGE, type StudioLink } from "./commands.ts"
import { runEvalAnalysis } from "./eval.ts"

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
    if (args.evaluation !== undefined) {
        try {
            await runEvalAnalysis({ ...args.evaluation, out, err })
            return 0
        } catch (error) {
            err(error instanceof Error ? error.message : String(error))
            return EXIT_FAILED
        }
    }
    // our own server, or, when another VibeMIDI (e.g. Claude Desktop's) holds the port, its shared connection
    let link: StudioLink
    let stop: () => Promise<void>
    const own = new StudioServer({ port: args.port })
    try {
        await own.start()
        link = own
        stop = () => own.stop()
    } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EADDRINUSE")) {throw error}
        try {
            const peer = await PeerClient.connect(args.port, readOrCreatePeerToken())
            err(`Port ${args.port} is held by another VibeMIDI: using its connection to openDAW.`)
            link = peer
            stop = async () => {peer.close()}
        } catch {
            err(`Port ${args.port} is in use. Is the official openDAW relay running?`)
            return EXIT_FAILED
        }
    }
    const controller = new AbortController()
    const onSignal = () => controller.abort()
    process.once("SIGINT", onSignal)
    try {
        if (args.command === "eval-analysis") {return EXIT_USAGE}
        return await runCommand(args.command, {
            server: link, out, err, waitMs: args.waitMs, signal: controller.signal, ...(args.muffle ? { muffle: args.muffle } : {}),
        })
    } finally {
        process.off("SIGINT", onSignal)
        await stop()
    }
}

process.exitCode = await main(process.argv.slice(2))
