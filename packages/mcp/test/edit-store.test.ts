import { mkdtempSync, readdirSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { Edit } from "@vibemidi/tools"
import { describe, expect, it } from "vitest"
import { FileEditStore } from "../src/index.ts"

const edit = (id: string): Edit => ({ id, title: `t ${id}`, kind: "notes", range: { from: 0, to: 1, track: "Bass" }, ops: [], inverse: [] })

describe("FileEditStore", () => {
    it("keeps edits across instances, privately", () => {
        const dir = mkdtempSync(join(tmpdir(), "vibemidi-edits-"))
        new FileEditStore(dir).set("edit-a", edit("edit-a"))
        const again = new FileEditStore(dir)
        expect(again.get("edit-a")).toEqual(edit("edit-a"))
        expect(again.size).toBe(1)
        expect(statSync(join(dir, "edit-a.json")).mode & 0o777).toBe(0o600)
        again.delete("edit-a")
        expect(again.get("edit-a")).toBeUndefined()
    })

    it("keeps only the newest edits", () => {
        const dir = mkdtempSync(join(tmpdir(), "vibemidi-edits-"))
        const store = new FileEditStore(dir, 3)
        for (const id of ["e1", "e2", "e3", "e4", "e5"]) {store.set(id, edit(id))}
        expect(readdirSync(dir)).toHaveLength(3)
    })

    it("refuses ids that could escape the folder", () => {
        const store = new FileEditStore(mkdtempSync(join(tmpdir(), "vibemidi-edits-")))
        expect(store.get("../secret")).toBeUndefined()
        expect(() => store.set("../x", edit("x"))).toThrow("Unsafe")
    })
})
