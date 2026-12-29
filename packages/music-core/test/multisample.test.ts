import { describe, expect, it } from "vitest"
import { MULTISAMPLE_FAMILIES, noteNumber, parseFamily, planZones } from "../src/index.ts"

const sample = (name: string) => ({ uuid: `u-${name}`, name, duration: 3 })

describe("multi-sample families", () => {
    it("reads note names", () => {
        expect([noteNumber("C4"), noteNumber("A#3"), noteNumber("C-1"), noteNumber("H2")]).toEqual([60, 58, 0, null])
    })

    it("lays recorded keys over the keyboard, halfway to each neighbour", () => {
        const names = ["RenOrgan_Full_Room_C2_rr1", "RenOrgan_Full_Room_E2_rr1", "RenOrgan_Full_Room_G#2_rr1", "RenOrgan_Full_Room_E2_rr2", "Other_C2"]
        const parsed = parseFamily(names.map(sample), MULTISAMPLE_FAMILIES["organ-renaissance"])
        // the stock families name middle C "C3": octaveShift 1
        expect(parsed.map(p => [p.key, p.take])).toEqual([[48, 1], [52, 1], [56, 1], [52, 2]])
        const zones = planZones(parsed, 5)
        expect(zones.map(z => [z.sampleName, z.keyLow, z.keyHigh, z.rootKey])).toEqual([
            ["RenOrgan_Full_Room_C2_rr1", 43, 50, 48],
            ["RenOrgan_Full_Room_E2_rr1", 51, 54, 52],
            ["RenOrgan_Full_Room_G#2_rr1", 55, 61, 56],
        ])
        expect(zones.every(z => z.velocityLow === 1 && z.velocityHigh === 127)).toBe(true)
    })

    it("splits velocity layers evenly", () => {
        const names = ["Upright1_Sus_C4_vl1_rr1", "Upright1_Sus_C4_vl2_rr1", "Upright1_Sus_C4_vl3_rr1"]
        const zones = planZones(parseFamily(names.map(sample), MULTISAMPLE_FAMILIES["piano-upright"]), 3)
        expect(zones.map(z => [z.velocityLow, z.velocityHigh])).toEqual([[1, 42], [43, 84], [85, 127]])
    })
})
