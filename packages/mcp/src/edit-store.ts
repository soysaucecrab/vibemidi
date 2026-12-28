// Where edits live between MCP server processes. Claude resumes conversations in new processes and Claude Desktop
// runs several, so revert must find an edit made by another process. Edits are small JSON files in the user's
// VibeMIDI folder, readable by the user only. Reverting stays safe on a different or changed project: the inverse
// checks every region and note before it touches anything.

import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { defaultTokenDir } from "@vibemidi/studio-link"
import type { Edit } from "@vibemidi/tools"

export interface EditStore {
    get(id: string): Edit | undefined
    set(id: string, edit: Edit): void
    delete(id: string): void
    readonly size: number
}

const SAFE_ID = /^[A-Za-z0-9-]+$/

export class FileEditStore implements EditStore {
    readonly #dir: string
    readonly #keep: number

    constructor(dir: string = join(defaultTokenDir(), "edits"), keep = 200) {
        this.#dir = dir
        this.#keep = keep
        mkdirSync(dir, { recursive: true, mode: 0o700 })
    }

    #path(id: string): string | null {
        return SAFE_ID.test(id) ? join(this.#dir, `${id}.json`) : null
    }

    get(id: string): Edit | undefined {
        const path = this.#path(id)
        if (path === null) {return undefined}
        try {
            return JSON.parse(readFileSync(path, "utf8")) as Edit
        } catch {
            return undefined
        }
    }

    set(id: string, edit: Edit): void {
        const path = this.#path(id)
        if (path === null) {throw new Error(`Unsafe edit id ${id}`)}
        writeFileSync(path, JSON.stringify(edit), { mode: 0o600 })
        chmodSync(path, 0o600)
        this.#prune()
    }

    delete(id: string): void {
        const path = this.#path(id)
        if (path !== null) {rmSync(path, { force: true })}
    }

    get size(): number {
        return this.#files().length
    }

    #files(): string[] {
        try {
            return readdirSync(this.#dir).filter(f => f.endsWith(".json"))
        } catch {
            return []
        }
    }

    #prune(): void {
        const files = this.#files()
        if (files.length <= this.#keep) {return}
        files.map(f => ({ f, time: statSync(join(this.#dir, f)).mtimeMs }))
            .sort((a, b) => a.time - b.time)
            .slice(0, files.length - this.#keep)
            .forEach(({ f }) => rmSync(join(this.#dir, f), { force: true }))
    }
}
